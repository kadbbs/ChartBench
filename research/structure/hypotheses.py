"""Competing, prospective second-test definitions for double tops and bottoms."""

from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
from zipfile import ZipFile, ZIP_DEFLATED
import json
import numpy as np
import pandas as pd
from nextbar import Plan
from backtest import (
    WARM,
    START,
    END,
    OFFSET,
    TIMES,
    SPECS,
    SYMBOLS,
    Config,
    aggregate,
    load,
    direction_at_close,
    swings,
    simulate,
    stats,
    MINUTES,
    needed,
    CACHE,
    ROOT,
)
from minutes import fetch
from download import PRIOR

OUT = ROOT / ("report-conditions-prior" if PRIOR else "report-conditions")
RULES = {
    "A": "接近前高低",
    "B": "刺破后收回",
    "C": "长影线",
    "D": "第二段速度变慢",
    "E": "大周期支撑压力",
    "R": "收回 0.5 ATR（旧门槛）",
    "BC": "刺破收回 + 长影线",
    "CD": "长影线 + 减速",
    "DE": "减速 + 大周期位置",
}
SPLIT = np.searchsorted(
    TIMES,
    int(
        pd.Timestamp(
            "2026-04-01 00:00+08:00" if PRIOR else "2026-10-01 00:00+08:00"
        ).timestamp()
    ),
)


@lru_cache(None)
def levels(symbol, m):
    # Only use higher-timeframe bars fully closed before the first extreme.
    span = 3600 if m == 15 else 14400
    source = load(symbol)
    bars = source.groupby(source.time // span).agg(
        high=("high", "max"), low=("low", "min"), close=("close", "last")
    )
    high, low = bars.high, bars.low
    prev = bars.close.shift()
    atr = (
        pd.concat([high - low, (prev - high).abs(), (prev - low).abs()], axis=1)
        .max(axis=1)
        .ewm(alpha=1 / 14, adjust=False)
        .mean()
    )
    return span, bars.index[0], high.to_numpy(), low.to_numpy(), atr.to_numpy()


@lru_cache(None)
def pool(symbol, m):
    d, atr = aggregate(symbol, m)
    stride = m // 5
    h, l, c, o = (d[col].to_numpy() for col in ["high", "low", "close", "open"])
    trend = [direction_at_close(symbol, v) for v in ((240, 60) if m == 15 else (240,))]
    seen = {i: (s, j, b) for i, s, j, b in swings(h, l, c, atr, 1.5)}
    pivots = []
    tick = SPECS[symbol][0]

    def price(x):
        return round(round(x / tick) * tick, 4)

    higher, first, high, low, vol = levels(symbol, m)
    events = []
    for i in range(len(d)):
        if len(pivots) >= 3:
            (_, j0, v0), (s, ja, a), (_, jn, n) = pivots[-3:]
            b = l[i] if s == 1 else h[i]
            ready = (i + 1) * stride
            if (
                OFFSET <= ready < len(load(symbol))
                and j0 < ja < jn < i
                and 4 <= i - ja <= 48
                and s * (n - c[i]) > 0
                and s * (n - a) >= 1.5 * atr[i]
                and s * (n - b) >= 1.5 * atr[i]
                and abs(b - a) <= 0.6 * atr[i]
                and all(t[ready - 1] == s for t in trend)
                and (
                    b <= min(l[jn + 1 : i + 1])
                    if s == 1
                    else b >= max(h[jn + 1 : i + 1])
                )
            ):
                flags = {"A"}
                if s * (b - a) < 0 and s * (c[i] - a) > 0:
                    flags.add("B")
                wick = min(o[i], c[i]) - l[i] if s == 1 else h[i] - max(o[i], c[i])
                if h[i] > l[i] and wick >= 0.4 * (h[i] - l[i]):
                    flags.add("C")
                if abs(b - n) / (i - jn) < abs(a - v0) / (ja - j0):
                    flags.add("D")
                last = (WARM + ja * m * 60) // higher - first
                ref = low if s == 1 else high
                # A local extreme needs two fully observed neighbours on both sides.
                for k in range(max(2, last - 30), last - 2):
                    if (
                        s * ref[k] == min(s * ref[k - 2 : k + 3])
                        and abs(b - ref[k]) <= 0.3 * vol[last - 1]
                    ):
                        flags.add("E")
                        break
                if s * (c[i] - b) >= 0.5 * atr[i]:
                    flags.add("R")
                outer = min(a, b) if s == 1 else max(a, b)
                plan = Plan(
                    s,
                    "W底" if s == 1 else "M顶",
                    ja * stride,
                    jn * stride,
                    i * stride,
                    ready,
                    a,
                    n,
                    b,
                    price(outer - s * 0.25 * atr[i]),
                    price(n),
                    price(2 * n - b),
                )
                events.append((plan, flags))
        if i in seen:
            pivots.append(seen[i])
    return events


@lru_cache(None)
def plans(symbol, m, rule, slot):
    bars = load(symbol)[["open", "high", "low"]].to_numpy()
    chosen = set()
    out = {}
    for plan, flags in pool(symbol, m):
        pair = plan.ja, plan.jn
        if pair in chosen or not set(rule) <= flags:
            continue
        chosen.add(pair)
        t = plan.ready + slot * (3 if m == 60 else 1)
        if t >= len(bars):
            continue
        lo, hi = sorted([plan.stop, plan.tp1])
        if not lo < bars[t, 0] < hi or any(
            l <= lo or h >= hi for _, h, l in bars[plan.ready : t]
        ):
            continue
        out[t - OFFSET] = plan
    return out


def evaluate(m, rule, slot, slip, direction):
    results = []
    for symbol in SYMBOLS:
        subset = plans(symbol, m, rule, slot)
        if direction:
            subset = {t: plan for t, plan in subset.items() if plan.side == direction}
        if not subset:
            results.append((pd.DataFrame(), np.zeros(len(TIMES))))
            continue
        t, p = simulate(symbol, Config(slip=slip), subset)
        assert (
            (t.opened - t.second) == m * 60 + slot * (900 if m == 60 else 300)
        ).all()
        assert np.allclose(t.tp1, t.neck_price) and np.allclose(
            t.tp2, 2 * t.neck_price - t.b
        )
        results.append((t, p))
    t = pd.concat([r[0] for r in results], ignore_index=True).sort_values("opened")
    p = sum(r[1] for r in results)
    a = stats(t, p)
    a.update(
        minutes=m,
        rule=rule,
        label=RULES[rule],
        direction=direction,
        delay=slot * (15 if m == 60 else 5),
        slippage=slip,
        first=p[SPLIT - 1],
        second=p[-1] - p[SPLIT - 1],
        btc=results[0][1][-1],
        eth=results[1][1][-1],
        top=t[t.side == "空"].net.sum(),
        bottom=t[t.side == "多"].net.sum(),
        n_top=(t.side == "空").sum(),
        n_bottom=(t.side == "多").sum(),
        ex_best=p[-1] - t.net.max(),
    )
    return a, t, p


def study():
    records = []
    ledgers = []
    curves = {}
    for m in [15, 60]:
        for rule in RULES:
            for slot, slip in [(i, 0.0001) for i in range(3 if m == 15 else 4)] + [
                (0, 0.0003)
            ]:
                for direction in (0, -1, 1):
                    row, t, p = evaluate(m, rule, slot, slip, direction)
                    records.append(row)
                    if slot == 0 and slip == 0.0001:
                        ledgers.append(
                            t.assign(minutes=m, rule=rule, direction=direction)
                        )
    return pd.DataFrame(records), pd.concat(ledgers, ignore_index=True), curves


def refined():
    for _ in range(6):
        needed.clear()
        result = study()
        if not needed:
            return result
        print(len(needed), "minute checks", flush=True)
        with ThreadPoolExecutor(7) as workers:
            MINUTES.update(workers.map(fetch, sorted(needed)))
        (CACHE / "minutes.json").write_text(
            json.dumps([[s, t, b] for (s, t), b in MINUTES.items()])
        )
    raise RuntimeError("unresolved candles")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    df, t, curves = refined()
    df.to_csv(
        OUT / "results.csv", index=False, encoding="utf-8-sig", float_format="%.6f"
    )
    for col in ["opened", "closed", "confirmed", "first", "neck", "second", "tp1_time"]:
        t[col] = (
            pd.to_datetime(t[col].where(t[col] != 0), unit="s", utc=True)
            .dt.tz_convert("Asia/Shanghai")
            .dt.strftime("%Y-%m-%d %H:%M")
        )
    t.to_csv(OUT / "ledger.csv", index=False, encoding="utf-8-sig", float_format="%.8f")
    print(
        df.query("delay==0 and slippage==.0001")[
            [
                "minutes",
                "rule",
                "direction",
                "count",
                "net",
                "mean",
                "win",
                "dd",
                "first",
                "second",
                "btc",
                "eth",
            ]
        ]
        .round(2)
        .to_string(index=False)
    )
