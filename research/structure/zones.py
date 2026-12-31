"""Forward-only 4h price bands, 4h limit orders. No indicators or trend filter."""

from dataclasses import dataclass
from statistics import median

import numpy as np
import pandas as pd

from backtest import END, ROOT, SPECS, START, SYMBOLS, funding, load
from download import PRIOR

OUT = ROOT / "report-zones"
WINDOW = "prior" if PRIOR else "recent"


@dataclass(frozen=True)
class Band:
    side: int
    outer: float
    inner: float
    born: int
    pivot: int
    count: int


def update(history, bands, ts, width):
    close = history[-1][3]
    bands = [
        b
        for b in bands
        if ts - b.born <= 30 * 86400 and b.side * (close - b.outer) >= 0
    ]
    if len(history) < 12:
        return bands
    scale = median(h - l for _, h, l, _ in history[-20:])
    o, h, l, c = history[-3]
    for s in [1, -1]:
        tip = l if s == 1 else h
        edge = min(o, c) if s == 1 else max(o, c)
        if any(
            s * ((bar[2] if s == 1 else bar[1]) - tip) <= 0
            for bar in history[-5:-3] + history[-2:]
        ):
            continue
        depth = max(0.25 * scale, min(abs(edge - tip), scale)) * width
        # Pool nearby confirmed rejections; a later confirmation cannot edit a frozen setup.
        near = [b for b in bands if b.side == s and abs(b.outer - tip) < 0.5 * scale]
        ends = [tip] + [b.outer for b in near]
        outer = min(ends) if s == 1 else max(ends)
        inner = outer + s * max(
            [depth, s * (tip - outer) + depth] + [s * (b.inner - outer) for b in near]
        )
        bands = [b for b in bands if b not in near]
        bands.append(
            Band(s, outer, inner, ts, ts - 3 * 14400, 1 + sum(b.count for b in near))
        )
    return bands


STEP = 14400
FIRST = (START + STEP - 1) // STEP * STEP
LAST = END // STEP * STEP


def bars4(symbol):
    d = load(symbol)
    grouped = d.groupby(d.time // STEP)
    frame = grouped.agg(
        open=("open", "first"),
        high=("high", "max"),
        low=("low", "min"),
        close=("close", "last"),
    )
    frame = frame[grouped.size() == 48]
    frame.index = frame.index * STEP
    assert (np.diff(frame.index) == STEP).all()
    return list(frame.itertuples(index=True, name=None))


def scan(rows, width, minimum):
    history, bands = [], []
    orders = {}
    for ts, o, h, l, c in rows:
        history.append((o, h, l, c))
        ready = ts + STEP
        bands = update(history, bands, ready, width)
        if ready < FIRST:
            continue
        below = [b for b in bands if b.count >= minimum and b.side == 1 and b.inner < c]
        above = [
            b for b in bands if b.count >= minimum and b.side == -1 and b.inner > c
        ]
        if not below or not above:
            continue
        lo = max(below, key=lambda b: b.inner)
        hi = min(above, key=lambda b: b.inner)
        scale = median(h - l for _, h, l, _ in history[-20:])
        if hi.inner - lo.inner < scale:
            continue
        # Commit to one side before the next candle starts.
        b = lo if c - lo.inner <= hi.inner - c else hi
        orders[ready] = (lo, hi, b, scale, c)
    return orders


def play(symbol, rows, orders, depth, portion, optimistic):
    tick, step = SPECS[symbol]

    def price(v):
        return round(round(v / tick) * tick, 4)

    rates = funding(symbol)
    side = qty = 0
    cash = 0.0
    trades = []
    curve = []
    t = None
    for ts, o, h, l, c in rows:
        if ts < FIRST:
            continue
        if t and ts % 28800 == 0:
            t["funding"] += side * qty * o * rates.get(ts, 0)
            if ts not in rates:
                t["unknown"] += qty * o
        if t is None and ts in orders:
            lo, hi, b, scale, previous = orders[ts]
            side = b.side
            entry = price(b.inner + (b.outer - b.inner) * depth)
            stop = price(b.outer - side * 0.15 * scale)
            mid = (hi.inner + lo.inner) / 2
            target = price(b.inner + side * portion * (hi.inner - lo.inner))
            qty = int(1000 / entry / step) * step
            if side * (previous - entry) > 0 and (
                l <= entry if side == 1 else h >= entry
            ):
                assert (
                    max(lo.born, hi.born) <= ts
                    and side * (target - entry) > 0
                    and side * (entry - stop) > 0
                )
                t = {
                    "symbol": symbol,
                    "opened": ts,
                    "side": "多" if side == 1 else "空",
                    "entry": entry,
                    "stop": stop,
                    "target": target,
                    "qty": qty,
                    "low_outer": lo.outer,
                    "low_inner": lo.inner,
                    "high_inner": hi.inner,
                    "high_outer": hi.outer,
                    "low_known": lo.born,
                    "high_known": hi.born,
                    "low_tests": lo.count,
                    "high_tests": hi.count,
                    "previous": previous,
                    "funding": 0.0,
                    "unknown": 0.0,
                    "ambiguous": False,
                    "mid_hit": False,
                }
        if t:
            first = ts == t["opened"]
            best, worst = (h, l) if side == 1 else (l, h)
            hit_stop = side * (worst - stop) <= 0
            hit_tp = side * (best - target) >= 0
            gap_stop = side * (o - stop) <= 0
            gap_tp = not first and side * (o - target) >= 0
            unclear = (
                hit_tp
                and not gap_tp
                and not gap_stop
                and (
                    hit_stop
                    or (first and side * (o - entry) > 0 and side * (c - target) < 0)
                )
            )
            t["ambiguous"] |= unclear
            if (
                side * (best - mid) >= 0
                and (not hit_stop or gap_tp)
                and (not first or side * (o - entry) <= 0 or side * (c - mid) >= 0)
            ):
                t["mid_hit"] = True
            if gap_tp or (hit_tp and not gap_stop and (not unclear or optimistic)):
                value, reason = target, "到达目标"
                t["mid_hit"] = True
            elif hit_stop:
                value, reason = (
                    price((o if gap_stop else stop) * (1 - side * 0.0001)),
                    "止损",
                )
            elif ts + STEP == LAST:
                value, reason = price(c * (1 - side * 0.0001)), "期末"
            else:
                value = None
            if value is not None:
                gross = qty * side * (value - entry)
                fees = qty * (
                    entry * 0.0002
                    + value * (0.0002 if reason == "到达目标" else 0.0006)
                )
                net = gross - fees - t["funding"]
                t.update(
                    closed=ts,
                    exit=value,
                    reason=reason,
                    gross=gross,
                    fees=fees,
                    net=net,
                )
                trades.append(t)
                cash += net
                t = None
        curve.append(
            cash
            + (
                side * qty * (c - entry) - qty * entry * 0.0002 - t["funding"]
                if t
                else 0
            )
        )
    if rows[-1][0] + STEP == LAST:
        assert t is None and len(curve) == (LAST - FIRST) // STEP
    return trades, np.array(curve)


def run():
    OUT.mkdir(exist_ok=True)
    data = {s: bars4(s) for s in SYMBOLS}
    summary, ledgers = [], []
    for s, rows in data.items():
        pd.DataFrame(rows, columns=["time", "open", "high", "low", "close"]).to_csv(
            OUT / f"{WINDOW}-{s}-4h.csv", index=False
        )
    for width, minimum in [(1, 1), (0.7, 1), (1.3, 1), (1, 2)]:
        streams = {s: scan(data[s], width, minimum) for s in SYMBOLS}
        for s, rows in data.items():
            full, mark = play(s, rows, streams[s], 0, 1, False)
            for n in range(72, len(rows), 53):
                partial, curve = play(
                    s, rows[:n], scan(rows[:n], width, minimum), 0, 1, False
                )
                assert partial == [t for t in full if t["closed"] < rows[n][0]]
                assert np.array_equal(curve, mark[: len(curve)])
                assert scan(rows[:n], width, minimum) == {
                    k: v for k, v in streams[s].items() if k <= rows[n][0]
                }
        for depth in [0, 0.5]:
            for portion in [0.5, 1.0]:
                for optimistic in [False, True]:
                    meta = {
                        "window": WINDOW,
                        "width": width,
                        "minimum": minimum,
                        "depth": depth,
                        "portion": portion,
                        "optimistic": optimistic,
                    }
                    runs = [
                        play(s, data[s], streams[s], depth, portion, optimistic)
                        for s in SYMBOLS
                    ]
                    t = pd.DataFrame(runs[0][0] + runs[1][0])
                    curve = runs[0][1] + runs[1][1]
                    eq = np.r_[10000, 10000 + curve]
                    assert np.isclose(t.net.sum(), curve[-1])
                    assert np.allclose(t.gross - t.fees - t.funding, t.net)
                    summary.append(
                        dict(
                            **meta,
                            count=len(t),
                            net=curve[-1],
                            gross=t.gross.sum(),
                            fees=t.fees.sum(),
                            fund=t.funding.sum(),
                            unknown=t.unknown.sum(),
                            dd=100 * (1 - eq / np.maximum.accumulate(eq)).max(),
                            mid=t.mid_hit.sum(),
                            hits=(t.reason == "到达目标").sum(),
                            stops=(t.reason == "止损").sum(),
                            ambiguous=t.ambiguous.sum(),
                            btc=runs[0][1][-1],
                            eth=runs[1][1][-1],
                            ex_best=t.net.sum() - t.net.max(),
                        )
                    )
                    ledgers.append(t.assign(**meta))
    df = pd.DataFrame(summary)
    trades = pd.concat(ledgers)
    for k in ["low_known", "high_known", "opened", "closed"]:
        trades[k] = (
            pd.to_datetime(trades[k], unit="s", utc=True)
            .dt.tz_convert("Asia/Shanghai")
            .dt.strftime("%Y-%m-%d %H:%M")
        )
    for frame, name in [(df, "summary"), (trades, "trades")]:
        frame.to_csv(
            OUT / f"{WINDOW}-{name}.csv",
            index=False,
            encoding="utf-8-sig",
            float_format="%.8f",
        )
    print(WINDOW, FIRST, LAST)
    print(df.iloc[:8].round(2).to_string(index=False))


if __name__ == "__main__":
    run()
