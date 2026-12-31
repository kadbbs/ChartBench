"""Generate offline HTML review, trade ledger and machine-readable scenario results."""

from backtest import *
from datetime import datetime, timezone, timedelta
from zipfile import ZipFile, ZIP_DEFLATED


def stamp(t):
    return (
        datetime.fromtimestamp(t, timezone(timedelta(hours=8))).strftime(
            "%Y-%m-%d %H:%M"
        )
        if t
        else ""
    )


def export(period=None):
    if period:
        from nextbar import combo, run
    destination = ROOT / f"report-b{period}" if period else REPORT

    def symbol_results(symbol):
        return run(symbol, period) if period else simulate(symbol, Config())

    destination.mkdir(exist_ok=True)
    t, p = combo(period) if period else combined(Config())
    t = t.sort_values(["opened", "symbol"]).reset_index(drop=True)
    assert (t.confirmed == t.opened).all() and (t.opened > t.second).all()
    assert (t.closed >= t.opened).all()
    assert (t.opened % 900 == 0).all() and (t.second % 900 == 0).all()
    # Independently recompute trend only from bars available by each entry.
    if period:
        assert (t.opened - t.second == period * 60).all()
        assert np.allclose(t.tp1, t.neck_price)
        assert np.allclose(t.tp2, 2 * t.neck_price - t.b, rtol=0, atol=0.00001)
    for sym in SYMBOLS:
        frame = load(sym)
        for minutes in (240,) if period == 60 else (60, 240):
            span = minutes * 60
            closed = frame[(frame.time + 300) % span == 0]
            series = closed.close
            ema = series.ewm(span=20, adjust=False).mean()
            slow = series.ewm(span=50, adjust=False).mean()
            sign = np.sign(ema - slow).where(
                np.sign(ema - slow) == np.sign(ema.diff(3)), 0
            )
            lookup = dict(zip(closed.time + 300, sign))
            for row in t[t.symbol == sym].itertuples():
                assert lookup[row.opened // span * span] == (
                    1 if row.side == "多" else -1
                )
    rows = {}
    symbols = {}
    quotes = {}
    for s in SYMBOLS:
        d = load(s)
        a, b = symbol_results(s)
        assert (a.opened.iloc[1:].to_numpy() > a.closed.iloc[:-1].to_numpy()).all()
        assert np.allclose(
            a.qty / (SPECS[s][1] * 2), np.round(a.qty / (SPECS[s][1] * 2))
        )
        assert np.all(a.side.eq("多") == (a.entry > a.stop))
        assert np.array_equal(sorted(funding(s)), np.arange(1790928000, END, 28800))
        symbols[s] = stats(a, b)
        quotes[s] = d[["open", "high", "low", "close"]].values.tolist()
    experiment = None
    if period:
        trials = pd.read_csv(CACHE / "entry-seeds.csv")
        trials = trials[trials.minutes == period]
        assert len(trials) == 100
        trials.to_csv(destination / "seeds.csv", index=False)
        experiment = dict(
            period=period,
            mean=trials.net.mean(),
            median=trials.net.median(),
            wins=int((trials.net > 0).sum()),
        )
        for slot in range(3 if period == 15 else 4):
            trades, curve = combo(period, -slot if slot else None)
            rows["B 收盘后 " + str(slot * (5 if period == 15 else 15)) + " 分钟"] = (
                stats(trades, curve)
            )
        if period == 15:
            case = t[(t.symbol == "BTCUSDT") & (t.second == 1789061400)]
            assert len(case) == 1 and case.iloc[0].pattern == "M顶"
            experiment["case"] = int(case.index[0]) + 1
    for name, cfg in ({} if period else SCENARIOS).items():
        trades, curve = combined(cfg)
        rows[name] = stats(trades, curve)
        if name.startswith("上版"):
            assert len(trades) == 1233 and abs(curve[-1] + 1641.164015) < 0.00001
    if needed:
        raise ValueError("Run minutes.py first")
    by_month = []
    prev = 0
    for m in range(7, 13):
        mask = DATES.month == m
        last = p[mask][-1]
        closed = t[
            pd.to_datetime(t.closed, unit="s", utc=True)
            .dt.tz_convert("Asia/Shanghai")
            .dt.month
            == m
        ]
        by_month.append(
            [
                m,
                len(closed),
                last - prev,
                (last - prev) / (CAPITAL + prev) * 100,
                last + CAPITAL,
            ]
        )
        prev = last

    def groups(key):
        return [
            [n, len(g), float((g.net > 0).mean() * 100), g.net.sum(), g.net.mean()]
            for n, g in t.groupby(key)
        ]

    out = t.copy()
    for col in ["first", "neck", "second", "confirmed", "opened", "tp1_time", "closed"]:
        out[col] = out[col].map(stamp)
    out.columns = [
        "合约",
        "形态",
        "方向",
        "第一次极值所在K线",
        "颈线所在K线",
        "第二次极值所在K线",
        "回转确认",
        "第一次极值",
        "颈线价格",
        "第二次极值",
        "入场时间",
        "入场价",
        "数量",
        "初始止损",
        "第一止盈",
        "第二止盈",
        "减半所在K线",
        "已知资金费支出",
        "缺资金费时点累计名义价值",
        "毛盈亏含滑点",
        "手续费",
        "滑点成本已计入",
        "同分钟歧义次数",
        "末次平仓所在K线",
        "末次平仓价",
        "离场原因",
        "估算净盈亏",
    ]
    out.to_csv(
        destination / "trades.csv",
        encoding="utf-8-sig",
        index=False,
        float_format="%.8f",
    )
    pd.DataFrame.from_dict(rows, orient="index").to_csv(
        destination / "scenarios.csv", encoding="utf-8-sig", float_format="%.6f"
    )
    eq = pd.DataFrame(
        {
            "BTCUSDT": symbol_results(SYMBOLS[0])[1],
            "ETHUSDT": symbol_results(SYMBOLS[1])[1],
            "equity": CAPITAL + p,
        },
        index=DATES + pd.Timedelta(minutes=5),
    )
    eq["drawdown_pct"] = 100 * (1 - eq.equity / eq.equity.cummax().clip(lower=CAPITAL))
    eq.to_csv(destination / "equity.csv", float_format="%.6f")
    equity = eq.equity.resample("1h").last().round(2).tolist()
    data = dict(
        experiment=experiment,
        summary=stats(t, p),
        rows=rows,
        symbols=symbols,
        months=by_month,
        patterns=groups("pattern"),
        exits=groups("reason"),
        equity=equity,
        trades=json.loads(t.to_json(orient="records")),
        candles=quotes,
        warm=WARM,
        start=START,
        end=END,
        unpriced=int((t.unpriced > 0).sum()),
        peakdd=str(eq.drawdown_pct.idxmax()),
    )
    (destination / "index.html").write_text(
        (ROOT / "template.html")
        .read_text()
        .replace(
            "/*DATA*/",
            json.dumps(data, ensure_ascii=False, separators=(",", ":"), default=int),
        )
    )
    for k in ["summary", "symbols", "months", "patterns", "peakdd"]:
        print(k, data[k])
    if period == 15:
        return
    folders = [ROOT / "report-b15", destination] if period else [destination]
    with ZipFile(
        CACHE / ("Pulse-nextbar.zip" if period else "Pulse-mtf.zip"), "w", ZIP_DEFLATED
    ) as z:
        for path in [
            *ROOT.glob("*.py"),
            ROOT / "template.html",
            ROOT / "README.md",
            *[file for folder in folders for file in folder.glob("*")],
            *CACHE.glob("*.csv"),
            CACHE / "minutes.json",
        ]:
            z.write(path, path.relative_to(ROOT))


if __name__ == "__main__":
    import sys

    if "next" in sys.argv:
        export(15)
        export(60)
    else:
        export()
