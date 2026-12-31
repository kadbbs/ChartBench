"""Refine ambiguous bars with the corresponding five public 1m candles."""

from concurrent.futures import ThreadPoolExecutor
from download import get
from backtest import SYMBOLS, Config, simulate, load, SCENARIOS, MINUTES, needed
import numpy as np
import json
from download import CACHE


def fetch(pair):
    symbol, t = pair
    rows = get(
        "history-candles", symbol, granularity="1m", limit=5, endTime=(t + 300) * 1000
    )
    assert [int(r[0]) // 1000 for r in rows] == list(range(t, t + 300, 60))
    prices = np.array([r[1:5] for r in rows], float)
    full = load(symbol)
    bar = full.loc[full.time == t, ["open", "high", "low", "close"]].values[0]
    assert np.allclose(
        [prices[0, 0], prices[:, 1].max(), prices[:, 2].min(), prices[-1, 3]],
        bar,
        rtol=0,
        atol=0.000001,
    ), pair
    return pair, prices.tolist()


if __name__ == "__main__":
    for attempt in range(10):
        needed.clear()
        for cfg in SCENARIOS.values():
            for symbol in SYMBOLS:
                simulate(symbol, cfg)
        if not needed:
            break
        print(len(needed), "ambiguous bars", flush=True)
        with ThreadPoolExecutor(7) as pool:
            MINUTES.update(pool.map(fetch, sorted(needed)))
        (CACHE / "minutes.json").write_text(
            json.dumps([[s, t, b] for (s, t), b in MINUTES.items()])
        )
