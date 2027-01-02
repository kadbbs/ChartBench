"""Event-time backtest. The four visual patterns are approximations, not annotations."""

from dataclasses import dataclass, replace
from functools import lru_cache
import math
import numpy as np
import pandas as pd
from download import ROOT, CACHE, SYMBOLS, WARM, START, END

REPORT = ROOT / "report-mtf"
CAPITAL = 10000.0
SPECS = {"BTCUSDT": (0.1, 0.0001), "ETHUSDT": (0.01, 0.01)}
TIMES = np.arange(START, END, 300)
DATES = pd.to_datetime(TIMES, unit="s", utc=True).tz_convert("Asia/Shanghai")
OFFSET = (START - WARM) // 300


@dataclass(frozen=True)
class Config:
    tf: tuple = (240, 60)
    signal_minutes: int = 15
    reversal: float = 1.5
    neck: bool = False
    pad: float = 0.25
    tp1: float = 1.0
    tp2: float = 3.0
    be: bool = True
    split: bool = True
    slip: float = 0.0001
    fee: float = 0.0006
    maker: float = 0.0002
    risk: bool = False
    pattern: str = ""
    optimistic: bool = False
    refine: bool = True


@lru_cache(None)
def load(symbol):
    d = pd.read_csv(CACHE / (symbol + ".csv"))
    assert np.array_equal(d.time, np.arange(WARM, END, 300))
    assert np.isfinite(d.values).all() and (d.low > 0).all()
    assert (d.low <= d[["open", "close"]].min(axis=1)).all()
    assert (d.high >= d[["open", "close"]].max(axis=1)).all()
    assert (d.volume >= 0).all()
    return d


@lru_cache(None)
def direction_at_close(symbol, tf):
    d = load(symbol)
    # A decision is taken only after the current 5-minute bar and its HTF have closed.
    span = tf * 60
    closes = d.groupby(d.time // span).close.last()
    fast = closes.ewm(span=20, adjust=False).mean()
    slow = closes.ewm(span=50, adjust=False).mean()
    trend = (fast > slow) & (fast > fast.shift(3))
    down = (fast < slow) & (fast < fast.shift(3))
    direction = trend.astype(int) - down.astype(int)
    side = direction.reindex((d.time + 300) // span - 1, fill_value=0).to_numpy()
    return side


@lru_cache(None)
def aggregate(symbol, minutes):
    source = load(symbol)
    stride = minutes // 5
    assert minutes in (5, 15, 60) and WARM % (minutes * 60) == 0
    d = source.groupby(source.time // (minutes * 60)).agg(
        time=("time", "first"),
        open=("open", "first"),
        high=("high", "max"),
        low=("low", "min"),
        close=("close", "last"),
        count=("time", "size"),
    )
    assert (d["count"] == stride).all()
    prior = d.close.shift()
    tr = pd.concat(
        [d.high - d.low, (prior - d.high).abs(), (prior - d.low).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(alpha=1 / 14, adjust=False).mean().to_numpy()
    return d, atr


def swings(high, low, close, atr, k):
    # A swing is not known at its extreme. Only emit it at confirmation close.
    sign = 1
    extreme = low[0]
    idx = 0
    for i, c in enumerate(close):
        value = low[i] if sign == 1 else high[i]
        if sign * (value - extreme) < 0:
            idx, extreme = i, value
        if sign * (c - extreme) >= k * atr[i]:
            yield i, sign, idx, extreme
            sign = -sign
            # The order of intrabar extremes is unknown. Seed with this close.
            idx, extreme = i, c


@lru_cache(None)
def signals(symbol, tf, k, neck, minutes):
    d, atr = aggregate(symbol, minutes)
    stride = minutes // 5
    h, l, c = (d[col].to_numpy() for col in ["high", "low", "close"])
    trends = [direction_at_close(symbol, period) for period in tf]
    pivots = []
    out = {}
    for i, s, j, b in swings(h, l, c, atr, k):
        pivots.append((j, b))
        if len(pivots) < 3:
            continue
        (ja, a), (jn, n), _ = pivots[-3:]
        if not (ja < jn < j and 4 <= j - ja <= 48):
            continue
        if s * (n - b) < 1.5 * atr[i] or s * (n - a) < 1.5 * atr[i]:
            continue
        gap = s * (b - a) / atr[i]
        if not -0.5 <= gap <= 2:
            continue
        if gap <= 0.5:
            name = "W底" if s == 1 else "M顶"
            base = min(a, b) if s == 1 else max(a, b)
        else:
            name = "底底高" if s == 1 else "顶顶低"
            base = b
        t = i
        if neck:
            for t in range(i, min(i + 13, len(c))):
                if t > i and (l[t] <= base if s == 1 else h[t] >= base):
                    break
                if s * (c[t] - n) > 0:
                    break
            else:
                continue
            if (t > i and (l[t] <= base if s == 1 else h[t] >= base)) or s * (
                c[t] - n
            ) <= 0:
                continue
        # t is a fully closed structure candle. Convert its end to a 5m execution index.
        entry = (t + 1) * stride
        if (
            entry < OFFSET
            or t + 1 >= len(c)
            or any(trend[entry - 1] != s for trend in trends)
        ):
            continue
        out[entry - OFFSET] = (
            s,
            name,
            base,
            atr[t],
            ja * stride,
            jn * stride,
            j * stride,
            (i + 1) * stride - 1,
            a,
            n,
            b,
        )
    return out


@lru_cache(None)
def funding(symbol):
    return dict(pd.read_csv(CACHE / (symbol + "-funding.csv")).values.tolist())


import json

MINUTES = (
    {(s, t): bars for s, t, bars in json.loads((CACHE / "minutes.json").read_text())}
    if (CACHE / "minutes.json").exists()
    else {}
)
needed = set()


@lru_cache(None)
def execution_bars(symbol):
    return load(symbol)[["open", "high", "low", "close"]].to_numpy()[OFFSET:].tolist()


def simulate(symbol, cfg, plans=None, *, trend_exit=None):
    tick, step = SPECS[symbol]
    sig = (
        signals(symbol, cfg.tf, cfg.reversal, cfg.neck, cfg.signal_minutes)
        if plans is None
        else plans
    )
    rates = funding(symbol)
    bars = execution_bars(symbol)
    curve = np.zeros(len(bars))
    cash = 0.0
    trades = []
    qty = 0.0

    def round_price(x):
        return round(round(x / tick) * tick, 4)

    for i, (o, h, l, c) in enumerate(bars):
        ts = int(TIMES[i])
        if qty and ts % 28800 == 0:
            if ts in rates:
                cost = s * qty * o * rates[ts]
                cash -= cost
                trade["funding"] += cost
            else:
                trade["unpriced"] += qty * o
        if not qty and i in sig:
            if plans is None:
                s, name, base, atr, ja, jn, j, confirm, a, n, b = sig[i]
                stop = round_price(base - s * cfg.pad * atr)
            else:
                plan = sig[i]
                s, name, ja, jn, j, a, n, b = (
                    plan.side,
                    plan.name,
                    plan.ja,
                    plan.jn,
                    plan.j,
                    plan.a,
                    plan.neck,
                    plan.b,
                )
                confirm = plan.ready - 1
                stop, tp1, tp2 = plan.stop, plan.tp1, plan.tp2
                if trades and trades[-1]["closed"] >= WARM + plan.ready * 300:
                    curve[i] = cash
                    continue
            if cfg.pattern and name not in cfg.pattern:
                curve[i] = cash
                continue
            entry = round_price(o * (1 + s * cfg.slip))
            r = s * (entry - stop)
            if r <= 2 * tick or s * (o - stop) <= 0:
                curve[i] = cash
                continue
            size = min(25 / r, 5000 / entry) if cfg.risk else 1000 / entry
            qty = math.floor(size / (2 * step)) * 2 * step
            if not qty:
                curve[i] = cash
                continue
            if plans is None:
                tp1 = round_price(entry + s * r * cfg.tp1)
                tp2 = round_price(entry + s * r * cfg.tp2)
            elif s * (tp1 - entry) <= 0:
                qty = 0.0
                curve[i] = cash
                continue
            half = False
            original = qty
            start = cash
            fees = qty * entry * cfg.fee
            cash -= fees
            trade = dict(
                symbol=symbol,
                pattern=name,
                side="多" if s == 1 else "空",
                first=WARM + ja * 300,
                neck=WARM + jn * 300,
                second=WARM + j * 300,
                confirmed=WARM + (confirm + 1) * 300,
                a=a,
                neck_price=n,
                b=b,
                opened=ts,
                entry=entry,
                qty=qty,
                stop=stop,
                tp1=tp1,
                tp2=tp2,
                tp1_time=0,
                funding=0.0,
                unpriced=0.0,
                gross=0.0,
                fees=fees,
                slippage=(entry - o) * s * qty,
                ambiguous=0,
            )
        if qty:

            def exit_part(price, amount, maker):
                nonlocal cash, qty
                fill = price if maker else round_price(price * (1 - s * cfg.slip))
                gross = amount * s * (fill - entry)
                fee = amount * fill * (cfg.maker if maker else cfg.fee)
                trade["gross"] += gross
                trade["fees"] += fee
                trade["slippage"] += (price - fill) * s * amount
                cash += gross - fee
                qty -= amount
                return fill

            # Optional research control. After TP1 (or from entry for unsplit
            # trades), close at the next open if the last closed HTF no longer agrees.
            if (
                trend_exit is not None
                and (half or not cfg.split)
                and trend_exit[i] != s
            ):
                final = exit_part(o, qty, False)
                trade.update(closed=ts, exit=final, reason="趋势结束", net=cash - start)
                trades.append(trade)
                curve[i] = cash
                continue
            best, worst = (h, l) if s == 1 else (l, h)
            hit1 = not half and cfg.split and s * (best - tp1) >= 0
            conflict = (
                s * (worst - stop) <= 0
                and (hit1 or (trend_exit is None and s * (best - tp2) >= 0))
            ) or (hit1 and cfg.be and s * (worst - entry) <= 0)
            parts = [(o, h, l, c)]
            if conflict and cfg.refine:
                if (symbol, ts) in MINUTES:
                    parts = MINUTES[symbol, ts]
                else:
                    needed.add((symbol, ts))
            for sub, (o, h, l, subclose) in enumerate(parts):
                best, worst = (h, l) if s == 1 else (l, h)
                hit_stop = s * (worst - stop) <= 0
                hit1 = not half and cfg.split and s * (best - tp1) >= 0
                hit2 = trend_exit is None and s * (best - tp2) >= 0
                if (hit_stop and (hit1 or hit2)) or (
                    hit1 and cfg.be and s * (worst - entry) <= 0
                ):
                    trade["ambiguous"] += 1
                if hit_stop and (not cfg.optimistic or s * (o - stop) <= 0):
                    reason = "保本止损" if half and cfg.be else "初始止损"
                    final = exit_part(
                        min(stop, o) if s == 1 else max(stop, o), qty, False
                    )
                else:
                    if hit1:
                        exit_part(tp1, original / 2, True)
                        trade["tp1_time"] = ts + 60 * sub
                        half = True
                        if cfg.be:
                            stop = entry
                    if s * (worst - stop) <= 0 and (
                        not cfg.optimistic or not hit2 and not (hit1 and not hit_stop)
                    ):
                        reason = "保本止损" if half and cfg.be else "初始止损"
                        final = exit_part(stop, qty, False)
                    elif hit2:
                        reason = "远端止盈"
                        final = exit_part(tp2, qty, True)
                    elif i == len(bars) - 1 and sub == len(parts) - 1:
                        reason = "期末平仓"
                        final = exit_part(c, qty, False)
                if not qty:
                    break
            if not qty:
                trade.update(
                    closed=ts + 60 * sub, exit=final, reason=reason, net=cash - start
                )
                trades.append(trade)
        curve[i] = cash + (c - entry) * qty * s if qty else cash
    result = pd.DataFrame(trades)
    assert np.isclose(result.net.sum(), curve[-1])
    assert np.allclose(result.gross - result.fees - result.funding, result.net)
    return result, curve


def stats(t, p, capital=CAPITAL):
    equity = np.r_[capital, capital + p]
    peak = np.maximum.accumulate(equity)
    draw = 1 - equity / peak
    losses = t.net[t.net < 0].sum()
    return dict(
        count=len(t),
        net=p[-1],
        ret=p[-1] / capital * 100,
        dd=draw.max() * 100,
        win=(t.net > 0).mean() * 100,
        pf=t.net[t.net > 0].sum() / -losses if losses else None,
        gross=t.gross.sum(),
        fees=t.fees.sum(),
        slip=t.slippage.sum(),
        fund=t.funding.sum(),
        unknown=t.unpriced.sum(),
        tp1=(t.tp1_time > 0).mean() * 100,
        tp2=(t.reason == "远端止盈").mean() * 100,
        ambiguous=(t.ambiguous > 0).sum(),
        mean=t.net.mean(),
    )


def combined(cfg):
    results = [simulate(s, cfg) for s in SYMBOLS]
    t = pd.concat([r[0] for r in results], ignore_index=True).sort_values("closed")
    return t, sum(r[1] for r in results)


if __name__ == "__main__":
    for s in SYMBOLS:
        t, p = simulate(s, Config())
        print(s, stats(t, p))
        print(t.groupby("pattern").net.agg(["count", "sum", "mean"]))
    t, p = combined(Config())
    print(stats(t, p))

SCENARIOS = {
    "上版 1H → 5m": Config(tf=(60,), signal_minutes=5),
    "1H → 15m": Config(tf=(60,)),
    "4H → 15m": Config(tf=(240,)),
    "基准 4H + 1H → 15m": Config(),
    "4H → 1H": Config(tf=(240,), signal_minutes=60),
    "4H → 1H 等颈线": Config(tf=(240,), signal_minutes=60, neck=True),
    "突破颈线再入场": Config(neck=True),
    "2.5 ATR 才确认回转": Config(reversal=2.5),
    "止损多留 0.5 ATR": Config(pad=0.75),
    "1.5R 减半，4R 离场": Config(tp1=1.5, tp2=4),
    "减半后不移保本": Config(be=False),
    "全部持有至 3R": Config(split=False, be=False),
    "理想零手续费零滑点": Config(slip=0, fee=0, maker=0),
    "较高滑点 0.03%": Config(slip=0.0003),
    "同分钟有利顺序": Config(optimistic=True),
}
