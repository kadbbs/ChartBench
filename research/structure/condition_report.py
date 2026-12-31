"""Combine the two fixed-period experiments without merging their position books."""

from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json
import pandas as pd
import numpy as np
from hypotheses import RULES

ROOT = Path(__file__).parent
folders = [ROOT / "report-conditions", ROOT / "report-conditions-prior"]
out = folders[0]
rows = []
for idx, folder in enumerate(folders):
    stats = pd.read_csv(folder / "results.csv")
    ledger = pd.read_csv(folder / "ledger.csv")
    assert len(stats) == 243
    for row in stats[(stats.delay == 0) & (stats.slippage == 0.0001)].itertuples():
        t = ledger[
            (ledger.minutes == row.minutes)
            & (ledger.rule == row.rule)
            & (ledger.direction == row.direction)
        ]
        assert len(t) == row.count and abs(t.net.sum() - row.net) < 0.00001
        assert np.isclose(row.first + row.second, row.net, atol=0.00001)
        assert np.isclose(row.top + row.bottom, row.net, atol=0.00001)
        assert np.allclose(t.tp1, t.neck_price)
        assert np.allclose(t.tp2, 2 * t.neck_price - t.b, rtol=0, atol=0.00001)
        assert (
            (pd.to_datetime(t.opened) - pd.to_datetime(t.second)).dt.total_seconds()
            == row.minutes * 60
        ).all()
        for _, g in t.groupby("symbol"):
            assert (g.closed.values[:-1] < g.opened.values[1:]).all()
    rows.append(stats.assign(window=idx))
combined = pd.concat(rows)
combined.to_csv(out / "both.csv", encoding="utf-8-sig", index=False)
d = pd.read_csv(ROOT / "cache/BTCUSDT.csv")
start = int(pd.Timestamp("2026-09-10 21:00+08:00").timestamp())
subset = d[(d.time >= start) & (d.time < start + 7 * 3600)]
bars = (
    subset.groupby(subset.time // 900)
    .agg(o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"))
    .values.tolist()
)
assert bars[7][1] == 77400 and bars[14][2] == 76775.1 and bars[18][1] == 77520
html = (
    (ROOT / "conditions.html")
    .read_text()
    .replace("/*STATS*/", combined.to_json(orient="records", force_ascii=False))
    .replace("/*BARS*/", json.dumps(bars))
)
(out / "index.html").write_text(html)
with ZipFile(ROOT / "cache/Pulse-conditions.zip", "w", ZIP_DEFLATED) as z:
    for path in [
        *ROOT.glob("*.py"),
        ROOT / "conditions.html",
        ROOT / "template.html",
        ROOT / "README.md",
        *(p for f in folders for p in f.glob("*")),
    ]:
        z.write(path, path.relative_to(ROOT))
    for f in ["cache", "cache-prior"]:
        for name in [
            "BTCUSDT.csv",
            "ETHUSDT.csv",
            "BTCUSDT-funding.csv",
            "ETHUSDT-funding.csv",
            "minutes.json",
        ]:
            path = ROOT / f / name
            if path.exists():
                z.write(path, path.relative_to(ROOT))
