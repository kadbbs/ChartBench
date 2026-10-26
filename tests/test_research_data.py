from __future__ import annotations

import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import pandas as pd
from flask import Flask

from tq_app.backtesting.application import BacktestApplication
from tq_app.backtesting.data import _cache_path, _write_cache_frame
from tq_app.backtesting.experiments import (
    _execute_experiment_process, build_experiment_spec, build_path_experiment_spec,
    validate_path_baseline,
)
from tq_app.backtesting.path_research import artifact_catalog
from tq_app.backtesting.research_data import inspect_market_cache, research_data_status
from tq_app.backtesting.runtime import BacktestMarketRequest, market_data_requirements
from tq_app.backtesting.web import create_backtest_blueprint


ROOT = Path(__file__).resolve().parents[1]


def write_candles(root: Path, request: BacktestMarketRequest, times: list[int]) -> None:
    product = f"BINANCE_{request.product_type}" if request.provider == "binance" else request.product_type
    path = _cache_path(project_root=root, cache_dir=request.cache_dir, symbol=request.symbol,
                       product_type=product, duration_seconds=request.duration_seconds, kline_type=request.kline_type)
    _write_cache_frame(path, pd.DataFrame({
        "datetime": pd.to_datetime(times, unit="ms", utc=True),
        "open": [100.0] * len(times), "high": [101.0] * len(times),
        "low": [99.0] * len(times), "close": [100.0] * len(times), "volume": [1.0] * len(times),
    }))


class ResearchDataTest(unittest.TestCase):
    def request(self) -> BacktestMarketRequest:
        start = int(pd.Timestamp("2026-01-01T00:00:00Z").timestamp() * 1000)
        return BacktestMarketRequest(provider="bitget", symbol="BTCUSDT", product_type="USDT-FUTURES",
                                     duration_seconds=300, data_length=5, start_time_ms=start,
                                     end_time_ms=start + 4 * 300000, cache_enabled=True)

    def test_middle_gap_is_not_misreported_as_complete_and_scan_invalidates_after_fill(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root, request = Path(directory), self.request()
            times = [request.start_time_ms + index * 300000 for index in range(5)]
            write_candles(root, request, [times[0], times[-1]])
            missing = inspect_market_cache(root, request)
            self.assertFalse(missing["complete"])
            self.assertEqual(missing["missing_bars"], 3)
            self.assertEqual(missing["gap_count"], 1)
            write_candles(root, request, times)
            filled = inspect_market_cache(root, request)
            self.assertTrue(filled["complete"])
            self.assertEqual(filled["available_bars"], 5)

    def test_invalid_ohlc_candle_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root, request = Path(directory), self.request()
            times = [request.start_time_ms + index * 300000 for index in range(5)]
            write_candles(root, request, times)
            path = root / "data_cache/backtest_klines/USDT-FUTURES_BTCUSDT_300s_MARKET.csv"
            frame = pd.read_csv(path)
            frame.loc[2, "close"] = float("nan")
            frame.to_csv(path, index=False)
            self.assertEqual(inspect_market_cache(root, request)["missing_bars"], 1)

    def test_timezone_daily_phase_and_rolling_window(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root, request = Path(directory), self.request()
            daily = replace(request, duration_seconds=86400, end_time_ms=request.start_time_ms + 4 * 86400000)
            times = [request.start_time_ms + index * 86400000 + 8 * 3600000 for index in range(4)]
            write_candles(root, daily, times)
            self.assertTrue(inspect_market_cache(root, daily)["complete"])
            rolling = replace(request, start_time_ms=None)
            write_candles(root, rolling, [request.start_time_ms + index * 300000 for index in range(5)])
            self.assertTrue(inspect_market_cache(root, rolling)["complete"])

    def test_inspection_includes_exact_strategy_dependencies_and_prewarm(self) -> None:
        spec = build_experiment_spec(ROOT, {
            "profile": "btc_5m_range_cached_1d_1h_reentry",
            "overrides": {"start_time": "2026-01-01", "end_time": "2026-01-02"},
        })
        resolved = BacktestApplication(ROOT).resolve(spec.base_request)
        requirements = market_data_requirements(resolved.market_request, resolved.live_config, resolved.strategy)
        self.assertEqual([item.duration_seconds for _, item in requirements], [300, 86400, 3600])
        self.assertEqual(requirements[1][1].start_time_ms, resolved.market_request.start_time_ms - 120 * 86400000)
        with tempfile.TemporaryDirectory() as directory:
            result = research_data_status(Path(directory), resolved)
            self.assertEqual(len(result["sources"]), 3)
            self.assertFalse(result["complete"])

    def test_baseline_reuse_rejects_wrong_source_strategy_and_dates(self) -> None:
        spec = build_path_experiment_spec(ROOT, {
            "workflow": "signal_path", "action": "matrix", "profile": "btc_5m_signal_path",
            "overrides": {"start_time": "2026-01-01", "end_time": "2026-01-02"},
        })
        resolved = BacktestApplication(ROOT).resolve(spec.base_request)
        source = {"provider": "bitget", "symbol": "BTCUSDT", "duration_seconds": 300,
                  "signal_strategy": resolved.strategy.signal_strategy_name,
                  "first_time": resolved.market_request.start_time_ms // 1000,
                  "last_time": resolved.market_request.end_time_ms // 1000}
        validate_path_baseline(ROOT, spec, source)
        for key, value in [("provider", "binance"), ("signal_strategy", "marker_signal"), ("first_time", 1)]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_path_baseline(ROOT, spec, {**source, key: value})

    def test_data_preparation_worker_writes_cache_without_running_strategy(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profiles = root / "config/backtests"
            profiles.mkdir(parents=True)
            (profiles / "test.yaml").write_text("provider: bitget\nsymbol: BTCUSDT\nstrategy: marker_signal\nhtf_hull_filter_enabled: false\n")
            run_dir = root / "backtest_outputs/ui/preparation"
            run_dir.mkdir(parents=True)
            (run_dir / "status.json").write_text(json.dumps({"status": "queued"}))
            (run_dir / "request.json").write_text(json.dumps({
                "workflow": "data_preparation", "profile": "test",
                "overrides": {"start_time": "2026-01-01 08:00:00", "end_time": "2026-01-01 08:20:00"},
            }))
            def prepare(resolved):
                request = resolved.market_request
                write_candles(root, request, list(range(request.start_time_ms, request.end_time_ms + 1, 300000)))
            with patch.object(BacktestApplication, "prepare_market", side_effect=prepare), patch.object(BacktestApplication, "run", side_effect=AssertionError("unexpected strategy execution")):
                _execute_experiment_process(str(root), "preparation")
            self.assertEqual(json.loads((run_dir / "status.json").read_text())["status"], "succeeded")
            result = json.loads((run_dir / "summary.json").read_text())
            self.assertEqual(result["type"], "data_preparation")
            self.assertTrue(result["data_readiness"]["complete"])

    def test_estimate_exposes_warnings_and_preflight_before_execution(self) -> None:
        app = Flask(__name__)
        app.register_blueprint(create_backtest_blueprint(object(), ROOT))
        with app.test_client() as client:
            estimate = client.post("/api/backtests/estimate", json={
                "profile": "btc_5m_signal_path", "grid": {"disaster_stop_points": [-1000, -1800]},
            }).get_json()
            self.assertTrue(estimate["warnings"])
            self.assertFalse(estimate["effective"]["risk_exits_enabled"])
            self.assertEqual(len(estimate["data_readiness"]["sources"]), 2)
            invalid = client.post("/api/backtests/estimate", json={
                "workflow": "signal_path", "profile": "btc_5m_signal_path", "action": "baseline",
                "overrides": {"duration_seconds": 3600},
            })
            self.assertEqual(invalid.status_code, 400)

    def test_standard_reports_are_available_in_artifact_catalog(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "artifacts").mkdir()
            for name in ["report.json", "report_zh.md", "trades.csv"]:
                (root / "artifacts" / name).write_text("test")
            (root / "summary.csv").write_text("test")
            self.assertEqual(len(artifact_catalog(root)), 4)
