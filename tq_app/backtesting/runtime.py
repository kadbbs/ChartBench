from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pandas as pd

from .data import fetch_market_candles


@dataclass(frozen=True, slots=True)
class BacktestMarketRequest:
    provider: str
    symbol: str
    product_type: str
    duration_seconds: int
    data_length: int
    start_time_ms: int | None
    end_time_ms: int | None
    kline_type: str = "MARKET"
    cache_enabled: bool = False
    cache_dir: Path = Path("data_cache/backtest_klines")


@dataclass(slots=True)
class PreparedBacktestMarket:
    bars: pd.DataFrame
    htf_bars: pd.DataFrame | None
    reentry_htf_bars: pd.DataFrame | None
    primary_htf_duration_seconds: int | None
    reentry_htf_duration_seconds: int | None


def prepare_backtest_market(
    *,
    project_root: Path,
    request: BacktestMarketRequest,
    live_config: Any,
    strategy: Any,
) -> PreparedBacktestMarket:
    requirements = market_data_requirements(request, live_config, strategy)
    frames = {
        name: _fetch(project_root, item, item.duration_seconds, item.data_length, item.start_time_ms)
        for name, item in requirements
    }
    durations = {name: item.duration_seconds for name, item in requirements}
    return PreparedBacktestMarket(
        bars=frames["execution"],
        htf_bars=frames.get("primary"),
        reentry_htf_bars=frames.get("reentry"),
        primary_htf_duration_seconds=durations.get("primary"),
        reentry_htf_duration_seconds=durations.get("reentry"),
    )


def market_data_requirements(
    request: BacktestMarketRequest, live_config: Any, strategy: Any,
) -> list[tuple[str, BacktestMarketRequest]]:
    """Use one dependency plan for cache inspection and actual market preparation."""
    requirements = [("execution", request)]
    if bool(live_config.htf_hull_filter_enabled):
        requirements.append(("primary", _higher_timeframe_request(request, int(strategy.primary_htf_duration_seconds))))
        if strategy.reentry_confirmation_duration_seconds is not None:
            requirements.append(("reentry", _higher_timeframe_request(request, int(strategy.reentry_confirmation_duration_seconds))))
    return requirements


def _higher_timeframe_request(request: BacktestMarketRequest, duration_seconds: int) -> BacktestMarketRequest:
    return replace(
        request,
        duration_seconds=duration_seconds,
        data_length=max(int(request.data_length * request.duration_seconds / duration_seconds) + 120, 200),
        start_time_ms=max(request.start_time_ms - 120 * duration_seconds * 1000, 0) if request.start_time_ms is not None else None,
    )


def parse_time_ms(raw: str) -> int | None:
    text = str(raw or "").strip()
    if not text:
        return None
    if text.isdigit():
        value = int(text)
        return value if value > 10_000_000_000 else value * 1000
    timestamp = pd.Timestamp(text)
    if timestamp.tzinfo is None:
        timestamp = timestamp.tz_localize("Asia/Shanghai")
    return int(timestamp.tz_convert("UTC").timestamp() * 1000)


def resolve_data_length(
    *,
    requested_length: int,
    duration_seconds: int,
    start_time_ms: int | None,
    end_time_ms: int | None,
) -> int:
    if start_time_ms is None or end_time_ms is None:
        return requested_length
    duration_ms = max(int(duration_seconds), 1) * 1000
    return max(int((end_time_ms - start_time_ms) // duration_ms) + 1, 1)


def _fetch_higher_timeframe(
    project_root: Path,
    request: BacktestMarketRequest,
    duration_seconds: int,
) -> pd.DataFrame:
    higher = _higher_timeframe_request(request, duration_seconds)
    return _fetch(project_root, higher, higher.duration_seconds, higher.data_length, higher.start_time_ms)


def _fetch(
    project_root: Path,
    request: BacktestMarketRequest,
    duration_seconds: int,
    data_length: int,
    start_time_ms: int | None,
) -> pd.DataFrame:
    return fetch_market_candles(
        provider=request.provider,
        project_root=project_root,
        symbol=request.symbol,
        product_type=request.product_type,
        duration_seconds=duration_seconds,
        data_length=data_length,
        start_time_ms=start_time_ms,
        end_time_ms=request.end_time_ms,
        kline_type=request.kline_type,
        cache_enabled=request.cache_enabled,
        cache_dir=request.cache_dir,
    )
