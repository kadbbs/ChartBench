from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import time
from typing import Any

import numpy as np
import pandas as pd

from .application import ResolvedBacktestRun
from .data import _cache_path, _datetime_ms, _read_cache_frame
from .runtime import BacktestMarketRequest, market_data_requirements


@lru_cache(maxsize=8)
def _cache_timestamps(path: str, modified_ns: int, size: int) -> np.ndarray:
    # Match the execution loader's validation, sorting and deduplication. File
    # identity invalidates this bounded cache after an incremental download.
    frame = _read_cache_frame(Path(path))
    return _datetime_ms(frame["datetime"]).to_numpy(dtype="int64") if not frame.empty else np.array([], dtype="int64")


def inspect_market_cache(project_root: Path, request: BacktestMarketRequest) -> dict[str, Any]:
    product = f"BINANCE_{request.product_type}" if request.provider == "binance" else request.product_type
    path = _cache_path(project_root=project_root, cache_dir=request.cache_dir, symbol=request.symbol,
                       product_type=product, duration_seconds=request.duration_seconds, kline_type=request.kline_type)
    step = request.duration_seconds * 1000
    end = request.end_time_ms or int(time.time() * 1000) // step * step
    start = request.start_time_ms if request.start_time_ms is not None else end - (request.data_length - 1) * step
    stat = path.stat() if path.is_file() else None
    error = None
    try:
        timestamps = _cache_timestamps(str(path.resolve()), stat.st_mtime_ns, stat.st_size) if stat else np.array([], dtype="int64")
    except (OSError, ValueError, KeyError, pd.errors.ParserError) as exc:
        timestamps = np.array([], dtype="int64")
        error = f"缓存无法读取：{exc}"
    # Daily contracts may use an exchange-specific open time. Follow that phase
    # when checking every expected candle rather than just the two endpoints.
    phase = int(timestamps[0] % step) if timestamps.size else 0
    first_expected = ((start - phase + step - 1) // step) * step + phase
    last_expected = ((end - phase) // step) * step + phase
    expected = max((last_expected - first_expected) // step + 1, 0)
    selected = timestamps[np.searchsorted(timestamps, start):np.searchsorted(timestamps, end, side="right")]
    if request.start_time_ms is None:
        selected = selected[-request.data_length:]
        expected = request.data_length
    differences = np.diff(selected)
    gap_count = int(np.count_nonzero(differences > step))
    irregular_count = int(np.count_nonzero(differences % step))
    valid_count = int(np.count_nonzero((selected - phase) % step == 0))
    missing = max(expected - valid_count, 0)
    complete = bool(expected and missing == 0 and gap_count == 0 and irregular_count == 0 and not error)
    return {
        "path": str(path.relative_to(project_root)), "exists": stat is not None,
        "size_bytes": stat.st_size if stat else 0,
        "duration_seconds": request.duration_seconds,
        "requested_start": _label(start), "requested_end": _label(end),
        "first_time": _label(int(timestamps[0])) if timestamps.size else None,
        "last_time": _label(int(timestamps[-1])) if timestamps.size else None,
        "expected_bars": expected, "available_bars": int(selected.size),
        "missing_bars": missing, "gap_count": gap_count, "irregular_count": irregular_count,
        "coverage_pct": round(min(valid_count / max(expected, 1) * 100, 100), 2),
        "complete": complete, "error": error,
    }


def research_data_status(project_root: Path, resolved: ResolvedBacktestRun) -> dict[str, Any]:
    labels = {"execution": "执行行情", "primary": "主趋势行情（含预热）", "reentry": "再入场确认行情（含预热）"}
    sources = [dict(inspect_market_cache(project_root, request), role=role, label=labels[role])
               for role, request in market_data_requirements(resolved.market_request, resolved.live_config, resolved.strategy)]
    return {
        "sources": sources, "complete": all(item["complete"] for item in sources),
        "missing_bars": sum(item["missing_bars"] for item in sources),
        "cache_enabled": resolved.request.cache_enabled,
        "effective": {
            "provider": resolved.request.provider, "symbol": resolved.config.symbol,
            "strategy": resolved.strategy.signal_strategy_name,
            "duration_seconds": resolved.config.duration_seconds,
            "primary_htf_duration_seconds": resolved.strategy.primary_htf_duration_seconds if resolved.live_config.htf_hull_filter_enabled else None,
            "reentry_confirmation_duration_seconds": resolved.strategy.reentry_confirmation_duration_seconds if resolved.live_config.htf_hull_filter_enabled else None,
            "warmup_bars": resolved.config.warmup_bars,
            "risk_exits_enabled": resolved.config.risk_exits_enabled,
            "margin_amount": resolved.config.margin_amount, "leverage": resolved.config.leverage,
            "margin_ratio_per_trade": resolved.config.margin_ratio_per_trade,
            "signal_config": {"signal_mode": resolved.live_config.signal_mode, "use_closed_bar": resolved.live_config.use_closed_bar},
        },
    }


def _label(timestamp_ms: int) -> str:
    return pd.Timestamp(timestamp_ms, unit="ms", tz="UTC").tz_convert("Asia/Shanghai").strftime("%Y-%m-%d %H:%M:%S")
