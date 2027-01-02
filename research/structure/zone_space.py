"""Exploratory ex-ante distance filter. Cutoffs selected after viewing both periods."""

import numpy as np
import pandas as pd
from zones import OUT, WINDOW, SPECS, SYMBOLS, bars4, scan, play


def ratio(symbol, order):
    lo, hi, b, scale, _ = order
    tick = SPECS[symbol][0]

    def units(price):
        return round(price / tick)

    distance = abs(units(hi.inner) - units(lo.inner))
    risk = abs(units(b.inner) - units(b.outer - b.side * 0.15 * scale))
    return distance / risk


def run():
    data = {s: bars4(s) for s in SYMBOLS}
    plans = {s: scan(data[s], 1, 1) for s in SYMBOLS}
    results = []
    for limit in [None, 2, 2.5, 3, 3.5, 4]:
        for optimistic in [False, True]:
            runs = []
            for s in SYMBOLS:
                orders = {
                    ts: v
                    for ts, v in plans[s].items()
                    if limit is None or ratio(s, v) <= limit
                }
                runs.append(play(s, data[s], orders, 0, 1, optimistic))
            trades = pd.DataFrame(runs[0][0] + runs[1][0])
            eq = np.r_[10000, 10000 + runs[0][1] + runs[1][1]]
            net = trades.net.sum()
            assert np.isclose(net, eq[-1] - 10000)
            results.append(
                dict(
                    window=WINDOW,
                    cap=limit or "all",
                    optimistic=optimistic,
                    count=len(trades),
                    hits=(trades.reason == "到达目标").sum(),
                    net=net,
                    dd=100 * (1 - eq / np.maximum.accumulate(eq)).max(),
                    btc=runs[0][1][-1],
                    eth=runs[1][1][-1],
                    ex_best=net - trades.net.max(),
                    ambiguous=trades.ambiguous.sum(),
                    unknown=trades.unknown.sum(),
                )
            )
    df = pd.DataFrame(results)
    df.to_csv(OUT / f"{WINDOW}-space.csv", encoding="utf-8-sig", index=False)
    print(df.query("not optimistic").round(2).to_string(index=False))


if __name__ == "__main__":
    run()
