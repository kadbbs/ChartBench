from nextbar import combo, MINUTES, needed, CACHE, stats
from backtest import ROOT
import pandas as pd


def study():
    records = []
    for m in (15, 60):
        for seed in range(100):
            t, p = combo(m, seed)
            records.append(dict(minutes=m, seed=seed, **stats(t, p)))
        print(m, flush=True)
    if needed:
        raise ValueError(sorted(needed))
    df = pd.DataFrame(records)
    print(df.groupby("minutes").net.describe())
    df.to_csv(CACHE / "entry-seeds.csv", index=False)


if __name__ == "__main__":
    study()
