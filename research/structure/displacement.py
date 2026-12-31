"""Path attribution for the existing simulated entries. Future observations are diagnostic only."""

import json
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import numpy as np
import pandas as pd
from backtest import (
    ROOT,
    CACHE,
    OFFSET,
    TIMES,
    START,
    END,
    SYMBOLS,
    load,
    Config,
    direction_at_close,
    simulate,
    MINUTES,
    needed,
    funding,
)
from download import PRIOR
from nextbar import run
from hypotheses import RULES, plans
from minutes import fetch

OUT = ROOT / "report-path"
WINDOW = "prior" if PRIOR else "recent"


def clock(ts):
    return (
        pd.Timestamp(int(ts), unit="s", tz="UTC")
        .tz_convert("Asia/Shanghai")
        .strftime("%Y-%m-%d %H:%M")
    )


@lru_cache(None)
def market(symbol):
    d = load(symbol).iloc[OFFSET:]
    o, h, l, c = (d[k].to_numpy() for k in ["open", "high", "low", "close"])
    # What was observable at each 5m open, not its close.
    trend = direction_at_close(symbol, 240)[OFFSET - 1 : -1]
    h1 = direction_at_close(symbol, 60)[OFFSET - 1 : -1]
    bounds = np.r_[0, np.flatnonzero(np.diff(trend)) + 1, len(trend)]
    periods = []
    for start, end in zip(bounds, bounds[1:]):
        if not trend[start]:
            continue
        side = int(trend[start])
        entry = o[start]
        exit = o[end] if end < len(o) else c[-1]
        delta = 100 * side * (exit / entry - 1)
        periods.append((start, end, side, entry, exit, delta))
    return o, h, l, c, trend, h1, periods


def episodes(symbol, t, curve, meta):
    o, h, l, c, trend, h1, periods = market(symbol)
    eq = np.r_[0.0, curve]
    rows = []
    for start, end, side, entry, exit, move in periods:
        lo = START + start * 300
        hi = START + end * 300
        matches = t[
            (t.side == ("多" if side == 1 else "空"))
            & (t.opened < hi)
            & (t.closed >= lo)
        ]
        entries = matches[matches.opened >= lo]
        unit = 100 * side / entry
        # Held and unheld legs telescope exactly, using the original simulated fills.
        none = before = between = after = held = released = 0.0
        last = entry
        for num, r in enumerate(matches.itertuples()):
            x = entry if r.opened < lo else r.entry
            y = exit if r.closed >= hi else r.exit
            if num == 0:
                before = unit * (x - last)
            else:
                between += unit * (x - last)
            cut = 0.0
            if r.tp1_time and r.tp1_time < hi:
                cut = 0.5 * unit * (y - (x if r.tp1_time < lo else r.tp1))
            held += unit * (y - x) - cut
            released += cut
            last = y
        if matches.empty:
            none = move
        else:
            after = unit * (exit - last)
        assert np.isclose(none + before + between + after + held + released, move)
        fav = h[start:end].max() if side == 1 else l[start:end].min()
        peak = unit * (fav - entry)
        rows.append(
            dict(
                **meta,
                start=clock(lo),
                end=clock(hi),
                hours=(end - start) / 12,
                side="多" if side == 1 else "空",
                open=entry,
                close=exit,
                move=move,
                peak=peak,
                same_trend_hours=(h1[start:end] == side).sum() / 12,
                entries=len(entries),
                positions=len(matches),
                none=none,
                before=before,
                between=between,
                after=after,
                held=held,
                released=released,
                pnl=eq[end] - eq[start],
                first_open=clock(matches.iloc[0].opened) if len(matches) else "",
                last_exit=clock(matches.iloc[-1].closed) if len(matches) else "",
            )
        )
    return rows


def paths(symbol, t, meta):
    o, h, l, c, trend, h1, periods = market(symbol)
    rows = []
    for r in t.itertuples():
        i = (r.opened - START) // 300
        s = 1 if r.side == "多" else -1
        assert trend[i] == s and (meta["minutes"] == 60 or h1[i] == s)
        entry = r.entry
        risk = abs(r.stop - entry)
        closed = (r.closed - START) // 300
        period = next(ep for ep in periods if ep[0] <= i < ep[1])
        start, end, _, base, exit, move = period
        row = dict(
            **meta,
            opened=clock(r.opened),
            side=r.side,
            pattern=r.pattern,
            entry=entry,
            stop=r.stop,
            tp1=r.tp1,
            tp2=r.tp2,
            closed=clock(r.closed),
            reason=r.reason,
            net=r.net,
            hold_mins=(r.closed - r.opened) // 60,
            trend_started=clock(START + start * 300),
            trend_ends=clock(START + end * 300),
            age_h=(i - start) / 12,
            remaining_h=(end - i) / 12,
            whole_pct=move,
            before_pct=s * 100 * (entry / base - 1),
            remaining_pct=s * 100 * (exit / entry - 1),
            risk_pct=100 * risk / entry,
            ambiguity=r.ambiguous,
        )
        for hours in (1, 4, 12, 24, 48, 0):
            finish = i + 12 * hours if hours else end
            if finish > len(c):
                continue
            fav = h[i:finish] if s == 1 else l[i:finish]
            adv = l[i:finish] if s == 1 else h[i:finish]
            gain = s * (fav - entry)
            loss = -s * (adv - entry)
            post = gain[max(0, closed + 1 - i) :]
            suffix = str(hours) if hours else "trend"
            metrics = {
                "mfe": 100 * max(0, gain.max()) / entry,
                "mae": 100 * max(0, loss.max()) / entry,
                "direction": 100 * s * (c[finish - 1] / entry - 1),
                "mfe_r": max(0, gain.max()) / risk,
                "mae_r": max(0, loss.max()) / risk,
                "hit1": int(np.any(s * (fav - r.tp1) >= 0)),
                "hit2": int(np.any(s * (fav - r.tp2) >= 0)),
                "later1": int(np.any(post >= s * (r.tp1 - entry) - 1e-8)),
                "later2": int(np.any(post >= s * (r.tp2 - entry) - 1e-8)),
                "later1r": int(np.any(post >= risk - 1e-8)),
            }
            row.update({k + "_" + suffix: v for k, v in metrics.items()})
        rows.append(row)
    return rows


def evaluate():
    trades = []
    regimes = []
    for symbol in SYMBOLS:
        for m in (15, 60):
            for rule in ["all", *RULES]:
                meta = dict(window=WINDOW, symbol=symbol, minutes=m, rule=rule)
                if rule == "all":
                    t, curve = run(symbol, m)
                else:
                    t, curve = simulate(symbol, Config(), plans(symbol, m, rule, 0))
                trades.extend(paths(symbol, t, meta))
                regimes.extend(episodes(symbol, t, curve, meta))
    return pd.DataFrame(trades), pd.DataFrame(regimes)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for _ in range(5):
        needed.clear()
        t, g = evaluate()
        if not needed:
            break
        print(len(needed), "missing minute checks")
        with ThreadPoolExecutor(5) as pool:
            MINUTES.update(pool.map(fetch, sorted(needed)))
        (CACHE / "minutes.json").write_text(
            json.dumps([[s, k, v] for (s, k), v in MINUTES.items()])
        )
    assert not needed
    for df, key in [(t, "trades"), (g, "regimes")]:
        df.to_csv(
            OUT / f"{WINDOW}-{key}.csv",
            index=False,
            float_format="%.8f",
            encoding="utf-8-sig",
        )
    print(
        t.query("rule in ['all','R']")
        .groupby(["minutes", "rule"])
        .agg(
            {
                "net": ["sum", "size"],
                "direction_24": ["mean", "median"],
                "remaining_pct": "mean",
            }
        )
    )
