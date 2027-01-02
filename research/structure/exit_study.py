from displacement import *
from nextbar import choices
from backtest import stats

MODES = [
    ("原规则", True, True, False),
    ("减半后保留原止损，固定目标", True, False, False),
    ("减半移保本，余仓跟随4H", True, True, True),
    ("减半保留原止损，余仓跟随4H", True, False, True),
    ("全仓保留原止损，跟随4H", False, False, True),
]


def run_all():
    summary = []
    ledgers = []
    for rule in ["all", "R", "A", "CD"]:
        for m in (15, 60):
            for label, split, be, follow in MODES:
                series = []
                for symbol in SYMBOLS:
                    trend = market(symbol)[4]
                    source = (
                        plans(symbol, m, rule, 0)
                        if rule != "all"
                        else {ticks[0]: p for p, ticks in choices(symbol, m) if ticks}
                    )
                    t, curve = simulate(
                        symbol,
                        Config(split=split, be=be),
                        source,
                        trend_exit=trend if follow else None,
                    )
                    assert (
                        t.opened.iloc[1:].to_numpy() > t.closed.iloc[:-1].to_numpy()
                    ).all()
                    if follow:
                        assert not (t.reason == "远端止盈").any()
                    if be and split and not follow:
                        base = (
                            run(symbol, m)[0]
                            if rule == "all"
                            else simulate(symbol, Config(), source)[0]
                        )
                        assert np.isclose(t.net.sum(), base.net.sum())
                    series.append((t, curve))
                t = pd.concat([x[0] for x in series])
                curve = series[0][1] + series[1][1]
                row = stats(t, curve)
                row.update(
                    window=WINDOW,
                    rule=rule,
                    minutes=m,
                    mode=label,
                    btc=series[0][1][-1],
                    eth=series[1][1][-1],
                    ex_best=t.net.sum() - t.net.max(),
                    initial=(t.reason == "初始止损").sum(),
                    breakeven=(t.reason == "保本止损").sum(),
                    trend_exit=(t.reason == "趋势结束").sum(),
                )
                summary.append(row)
                ledgers.append(t.assign(rule=rule, minutes=m, mode=label))
    return pd.DataFrame(summary), pd.concat(ledgers)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for _ in range(5):
        needed.clear()
        stats_out, ledger = run_all()
        if not needed:
            break
        print(len(needed), "new ambiguous bars")
        with ThreadPoolExecutor(5) as pool:
            MINUTES.update(pool.map(fetch, sorted(needed)))
        (CACHE / "minutes.json").write_text(
            json.dumps([[s, k, v] for (s, k), v in MINUTES.items()])
        )
    assert not needed
    stats_out.to_csv(
        OUT / f"{WINDOW}-exits.csv",
        index=False,
        float_format="%.8f",
        encoding="utf-8-sig",
    )
    for col in ["first", "neck", "second", "confirmed", "opened", "tp1_time", "closed"]:
        ledger[col] = ledger[col].map(lambda v: clock(v) if v else "")
    ledger.to_csv(
        OUT / f"{WINDOW}-exit-trades.csv",
        index=False,
        float_format="%.8f",
        encoding="utf-8-sig",
    )
    print(
        stats_out.query("rule=='all'")[
            ["minutes", "mode", "count", "net", "dd", "ex_best", "btc", "eth"]
        ]
        .round(2)
        .to_string(index=False)
    )
