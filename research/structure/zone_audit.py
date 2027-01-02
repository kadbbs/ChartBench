"""Diagnostic paths only. No path variable is available to the 4H strategy."""

from pathlib import Path
import pandas as pd

ROOT = Path(__file__).parent / "report-zones"


def epoch(s):
    return int(pd.Timestamp(s, tz="Asia/Shanghai").timestamp())


def audit(w):
    base = pd.read_csv(ROOT / f"{w}-trades.csv").query(
        "width==1 and minimum==1 and depth==0 and portion==1 and not optimistic"
    )
    out = []
    for symbol, d in base.groupby("symbol"):
        bars = pd.read_csv(ROOT / f"{w}-{symbol}-4h.csv").set_index("time")
        for r in d.itertuples():
            a, b = epoch(r.opened), epoch(r.closed)
            side = 1 if r.side == "多" else -1
            width = abs(r.target - r.entry)
            stop = r.reason == "止损"
            best = "high" if side == 1 else "low"
            # Only include moves certainly after the fill and before the stop.
            sure = possible = 0.0
            for ts, k in bars.loc[a:b].iterrows():
                start = ts == a and side * (k.open - r.entry) > 0
                end = ts == b and stop
                high = side * (k[best] - r.entry)
                if end and side * (k.open - r.stop) <= 0:
                    continue
                possible = max(possible, high)
                if not end:
                    sure = max(sure, side * (k.close - r.entry) if start else high)
                elif not start:
                    sure = max(sure, side * (k.open - r.entry))
            if r.reason == "到达目标":
                sure = possible = width
            row = dict(
                symbol=symbol,
                opened=r.opened,
                closed=r.closed,
                side=r.side,
                entry=r.entry,
                target=r.target,
                stop=r.stop,
                reason=r.reason,
                net=r.net,
                space_pct=100 * width / r.entry,
                risk_pct=100 * abs(r.entry - r.stop) / r.entry,
                planned_R=width / abs(r.entry - r.stop),
                same_bar=a == b,
                min_pct=min(100, 100 * sure / width),
                max_pct=min(100, 100 * possible / width),
                cash_if_target=r.qty * width,
            )
            for hours in [24, 48, 72]:
                post = bars.loc[b + 14400 : b + hours * 3600]
                if stop and len(post) == hours // 4:
                    row[f"after_{hours}h"] = int(
                        (side * (post[best] - r.target) >= 0).any()
                    )
            out.append(row)
    data = pd.DataFrame(out)
    data.to_csv(
        ROOT / f"{w}-displacement.csv",
        index=False,
        encoding="utf-8-sig",
        float_format="%.6f",
    )
    print(w)
    print(
        data.groupby(["reason", "same_bar"]).net.agg(["size", "sum", "mean"]).round(2)
    )
    stops = data.query('reason=="止损"')
    print(stops[["after_24h", "after_48h", "after_72h"]].agg(["sum", "count"]))
    for threshold in [0.00001, 25, 50, 75, 100]:
        print(
            threshold,
            (stops.min_pct >= threshold).sum(),
            (stops.max_pct >= threshold).sum(),
        )
    print(
        data.groupby("reason")[["risk_pct", "space_pct", "planned_R", "net"]]
        .median()
        .round(2)
    )
    print(
        data.groupby(pd.cut(data.planned_R, [0, 1, 2, 3, 1000]), observed=True)
        .net.agg(["size", "sum"])
        .round(2)
    )
    print(data.groupby("reason").cash_if_target.sum())
    print(
        data.loc[data.reason == "到达目标"].nlargest(4, "net")[
            ["symbol", "opened", "entry", "target", "net"]
        ]
    )


if __name__ == "__main__":
    for window in ("recent", "prior"):
        audit(window)
