"""Plan stops and targets at B close. Do not select confirmed pivots retrospectively."""

from dataclasses import dataclass
from functools import lru_cache
import random
import pandas as pd
from backtest import (
    WARM,
    START,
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
)


@dataclass(frozen=True)
class Plan:
    side: int
    name: str
    ja: int
    jn: int
    j: int
    ready: int
    a: float
    neck: float
    b: float
    stop: float
    tp1: float
    tp2: float


@lru_cache(None)
def candidates(symbol, minutes):
    d, atr = aggregate(symbol, minutes)
    stride = minutes // 5
    h, l, c = (d[col].to_numpy() for col in ["high", "low", "close"])
    trend = [
        direction_at_close(symbol, m) for m in ((240, 60) if minutes == 15 else (240,))
    ]
    # A and the neckline must already have been confirmed before B.
    seen = {i: (s, j, b) for i, s, j, b in swings(h, l, c, atr, 1.5)}
    pivots = []
    used = False
    tick = SPECS[symbol][0]

    def price(x):
        return round(round(x / tick) * tick, 4)

    for_b = []
    for i in range(len(d)):
        if len(pivots) >= 2 and not used:
            (s, ja, a), (_, jn, n) = pivots[-2:]
            b = l[i] if s == 1 else h[i]
            gap = s * (b - a) / atr[i]
            ready = (i + 1) * stride
            if (
                ready >= OFFSET
                and 4 <= i - ja <= 48
                and jn < i
                and s * (c[i] - b) >= 0.5 * atr[i]
                and s * (n - c[i]) > 0
                and s * (n - a) >= 1.5 * atr[i]
                and s * (n - b) >= 1.5 * atr[i]
                and -0.6 <= gap <= 2
                and all(t[ready - 1] == s for t in trend)
                and (
                    b <= min(l[jn + 1 : i + 1])
                    if s == 1
                    else b >= max(h[jn + 1 : i + 1])
                )
            ):
                double = gap <= 0.6
                name = (
                    ("W底" if s == 1 else "M顶")
                    if double
                    else ("底底高" if s == 1 else "顶顶低")
                )
                outer = (min(a, b) if s == 1 else max(a, b)) if double else b
                stop = price(outer - s * 0.25 * atr[i])
                for_b.append(
                    Plan(
                        s,
                        name,
                        ja * stride,
                        jn * stride,
                        i * stride,
                        ready,
                        a,
                        n,
                        b,
                        stop,
                        price(n),
                        price(2 * n - b),
                    )
                )
                used = True
        if i in seen:
            pivots.append(seen[i])
            used = False
    return for_b


@lru_cache(None)
def choices(symbol, minutes):
    # Cancel an unfilled setup once its stop or first target has already traded.
    bars = load(symbol)[["open", "high", "low"]].to_numpy()
    step = 3 if minutes == 60 else 1
    choices = []
    for plan in candidates(symbol, minutes):
        times = []
        for k in range(minutes // 5):
            i = plan.ready + k
            if i >= len(bars):
                break
            o, h, l = bars[i]
            low, high = sorted([plan.stop, plan.tp1])
            if not low < o < high:
                break
            if k % step == 0:
                times.append(i - OFFSET)
            if h >= high or l <= low:
                break
        choices.append((plan, times))
    return choices


def run(symbol, minutes, seed=None, slip=0.0001):
    r = random.Random(str(seed) + symbol)
    plans = {}
    for plan, times in choices(symbol, minutes):
        slot = (
            0
            if seed is None
            else -seed
            if seed < 0
            else r.randrange(4 if minutes == 60 else 3)
        )
        if slot < len(times):
            plans[times[slot]] = plan
    t, p = simulate(symbol, Config(slip=slip), plans)
    assert (t.opened >= t.confirmed).all() and (
        t.opened < t.confirmed + minutes * 60
    ).all()
    assert ((t.confirmed - t.second) == minutes * 60).all()
    return t, p


def combo(minutes, seed=None, slip=0.0001):
    results = [run(s, minutes, seed, slip) for s in SYMBOLS]
    trades = pd.concat([x[0] for x in results]).sort_values("opened")
    return trades, sum(x[1] for x in results)


if __name__ == "__main__":
    from minutes import fetch
    from concurrent.futures import ThreadPoolExecutor
    import json

    # Cover all ambiguous exits including alternate slots, prior to the seed study.
    for attempt in range(6):
        needed.clear()
        for m in (15, 60):
            for seed in [None, -1, -2, *([-3] if m == 60 else []), *range(12)]:
                t, p = combo(m, seed)
                if seed is None:
                    print(m, len(t), p[-1])
            combo(m, slip=0.0003)
        if not needed:
            break
        print(len(needed), "minute checks", flush=True)
        with ThreadPoolExecutor(7) as pool:
            MINUTES.update(pool.map(fetch, sorted(needed)))
        (CACHE / "minutes.json").write_text(
            json.dumps([[s, t, b] for (s, t), b in MINUTES.items()])
        )
