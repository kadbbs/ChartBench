import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import pandas as pd

base = Path(__file__).resolve().parent
out = base / "report-zones"
data = {}
for w in ["recent", "prior"]:
    block = data[w] = {}
    for s in ["BTCUSDT", "ETHUSDT"]:
        block[s] = pd.read_csv(out / f"{w}-{s}-4h.csv").values.tolist()
    for k in ["summary", "trades"]:
        d = pd.read_csv(out / f"{w}-{k}.csv")
        if k == "trades":
            d = d.query(
                "depth==0 and portion==1 and minimum==1 and width==1 and not optimistic"
            ).sort_values("opened")
        block[k] = json.loads(d.to_json(orient="records"))
(out / "index.html").write_text(
    (base / "zones.html")
    .read_text()
    .replace("__DATA__", json.dumps(data, ensure_ascii=False))
)
with ZipFile(base / "cache/Pulse-4H-zones.zip", "w", ZIP_DEFLATED) as z:
    for pattern in [
        "zones.py",
        "zone_audit.py", "zone_space.py",
        "zone_report.py",
        "zones.html",
        "download.py",
        "backtest.py",
        "ZONES.md",
        "cache*/BTCUSDT*.csv",
        "cache*/ETHUSDT*.csv",
        "report-zones/*",
    ]:
        for path in base.glob(pattern):
            z.write(path, path.relative_to(base))
