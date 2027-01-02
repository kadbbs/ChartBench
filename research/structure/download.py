"""Public Bitget linear perpetual bars. Cache pages and reject incomplete OHLC series."""

from concurrent.futures import ThreadPoolExecutor
import csv, json, time, threading
from pathlib import Path
import requests
import os

PRIOR = os.environ.get("PULSE_PRIOR") == "1"
END = 1798693200 - (183 * 86400 if PRIOR else 0)
START = END - 183 * 86400
WARM = START - 10 * 86400
ROOT = Path(__file__).parent
CACHE = ROOT / ("cache-prior" if PRIOR else "cache")
SYMBOLS = ["BTCUSDT", "ETHUSDT"]
local = threading.local()
lock = threading.Lock()
last = 0


def get(endpoint, symbol, **args):
    global last
    file = CACHE / (symbol + endpoint + "-".join(map(str, args.values())) + ".json")
    if not file.exists():
        if not hasattr(local, "session"):
            local.session = requests.Session()
        for attempt in range(6):
            try:
                with lock:
                    time.sleep(max(0, last + 0.105 - time.monotonic()))
                    last = time.monotonic()
                response = local.session.get(
                    "https://api.bitget.com/api/v2/mix/market/" + endpoint,
                    params=dict(symbol=symbol, productType="USDT-FUTURES", **args),
                    timeout=15,
                )
                response.raise_for_status()
                result = response.json()
                if result["code"] != "00000" or not result["data"]:
                    raise ValueError(str(result)[:160])
                file.write_text(json.dumps(result["data"]))
                break
            except (requests.RequestException, ValueError) as e:
                if attempt == 5:
                    raise
                time.sleep(2**attempt)
    return json.loads(file.read_text())


def page(job):
    symbol, end = job
    return symbol, get(
        "history-candles", symbol, granularity="5m", limit=200, endTime=end * 1000
    )


def save(name, header, rows):
    with (CACHE / name).open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header.split())
        writer.writerows(rows)


if __name__ == "__main__":
    CACHE.mkdir(exist_ok=True)
    data = {s: {} for s in SYMBOLS}
    jobs = [(s, t) for t in range(END, WARM, -60000) for s in SYMBOLS]
    with ThreadPoolExecutor(8) as pool:
        for i, (s, bars) in enumerate(pool.map(page, jobs)):
            for r in bars:
                t = int(r[0]) // 1000
                if WARM <= t < END:
                    data[s][t] = r[1:6]
            if i % 50 == 0:
                print(i, len(jobs), flush=True)
    for s, rows in data.items():
        missing = set(range(WARM, END, 300)) - rows.keys()
        if missing:
            raise ValueError((s, len(missing), sorted(missing)[:10]))
        save(
            s + ".csv",
            "time open high low close volume",
            [[t, *rows[t]] for t in sorted(rows)],
        )
        if PRIOR:
            save(s + "-funding.csv", "time rate", [])
            continue
        contract = get("contracts", s)[0]
        print(
            s,
            len(rows),
            {
                k: contract[k]
                for k in [
                    "makerFeeRate",
                    "takerFeeRate",
                    "sizeMultiplier",
                    "pricePlace",
                    "minTradeNum",
                ]
            },
        )
        rates = [
            r
            for i in range(1, 4)
            for r in get("history-fund-rate", s, pageSize=100, pageNo=i)
        ]
        save(
            s + "-funding.csv",
            "time rate",
            sorted([int(r["fundingTime"]) // 1000, r["fundingRate"]] for r in rates),
        )
