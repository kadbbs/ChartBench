"""Optional browser regression tests: CHARTBENCH_BROWSER_TESTS=1 python -m unittest discover -s tests -p test_workbench_browser.py."""
from __future__ import annotations

import math
import os
import threading
import tempfile
import unittest
from pathlib import Path

from werkzeug.serving import make_server

from tq_app.backtesting.experiments import BacktestExperimentManager
from tq_app.service import MarketDataService
from tq_app.web import create_app


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.environ.get("CHARTBENCH_BROWSER_TESTS") == "1", "opt-in browser checks require Playwright and Chromium")
class WorkbenchBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        from playwright.sync_api import sync_playwright

        service = MarketDataService(
            provider="bitget", symbol="BTCUSDT", duration_seconds=300,
            data_length=200, refresh_ms=1000, project_root=ROOT,
        )
        service._load_contracts = lambda provider: [
            {"symbol": symbol, "name": symbol, "label": symbol}
            for symbol in ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
        ]
        service._contract_detail = lambda provider, symbol: {}
        service._provider_hint = lambda provider: "Deterministic browser fixture"
        service._provider_account = lambda provider: {}
        config = service.get_config()
        config["default_indicator_ids"] = []
        service.get_config = lambda **kwargs: dict(config)

        def snapshot(**kwargs):
            duration = kwargs.get("duration_seconds") or 300
            symbol = kwargs.get("symbol") or "BTCUSDT"
            candles = []
            for index in range(200):
                price = 60000 + 200 * math.sin(index / 12)
                candles.append({"time": 1800000000 + index * duration, "open": price,
                                "high": price + 20, "low": price - 20, "close": price + 10})
            return dict(config, symbol=symbol, symbol_label=symbol, duration_seconds=duration,
                        candles=candles, volume=[], indicators=[], time_labels={},
                        last_close=candles[-1]["close"], last_color="#61dfb1", last_time="fixture")

        service.get_snapshot = snapshot
        cls.manager_directory = tempfile.TemporaryDirectory()
        cls.manager = BacktestExperimentManager(Path(cls.manager_directory.name))
        cls.app = create_app(service, ROOT, backtest_manager=cls.manager)
        cls.server = make_server("127.0.0.1", 0, cls.app, threaded=True)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(headless=True)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.manager.shutdown()
        cls.manager_directory.cleanup()

    def setUp(self) -> None:
        self.page = self.browser.new_page(viewport={"width": 1440, "height": 1000})
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        # Exercise the real snapshot endpoint while avoiding an endless fixture SSE loop.
        self.page.route("**/api/stream?*", lambda route: route.abort())

    def tearDown(self) -> None:
        self.page.close()
        self.assertEqual(self.errors, [])

    def open_chart(self) -> None:
        self.page.goto(self.url)
        self.page.wait_for_function("state.config !== null && typeof setupWorkbench === 'function' && document.querySelector('#symbol-list').children.length > 0")
        self.page.evaluate("refreshSnapshot()")

    def test_chart_search_timeframe_focus_and_mobile(self) -> None:
        self.open_chart()
        self.assertIn("200", self.page.locator("#chart-data-count").inner_text())
        self.page.locator("#symbol-search").fill("ETH")
        self.assertEqual(self.page.locator(".symbol-row").count(), 1)
        self.page.locator(".symbol-row").click()
        self.page.wait_for_function("state.activeSymbol === 'ETHUSDT'")
        self.page.locator('[data-duration="3600"]').click()
        self.page.wait_for_function("state.activeDurationSeconds === 3600")
        self.page.locator("#chart-focus").click()
        self.assertTrue(self.page.locator(".sidebar").is_hidden())
        self.page.keyboard.press("Escape")
        self.assertTrue(self.page.locator(".sidebar").is_visible())
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        self.assertGreater(self.page.locator("#chart-stack").bounding_box()["height"], 200)

    def test_research_draft_restores_workflow_and_preview_is_disposed(self) -> None:
        self.page.goto(f"{self.url}/backtests")
        self.page.wait_for_function("document.querySelector('#research-total').textContent !== '--'")
        self.page.locator("#path-action-select").select_option("percent_trailing")
        self.page.locator("#experiment-name").fill("Persistent research draft")
        self.page.wait_for_function("document.querySelector('#draft-status').textContent.includes('已保存')")
        self.page.reload()
        self.page.wait_for_function("document.querySelector('#experiment-name').value === 'Persistent research draft'")
        self.assertEqual(self.page.locator("#path-action-select").input_value(), "percent_trailing")
        self.assertTrue(self.page.locator("#path-hard-stop-pct-input").is_visible())
        self.assertTrue(self.page.locator("#path-stop-values-input").is_hidden())
        self.page.locator("#run-search").fill("unknown experiment")
        self.assertIn("没有匹配", self.page.locator("#run-list").inner_text())
        self.assertTrue(self.page.evaluate("""() => {
          document.querySelector('#result-section').classList.remove('is-hidden');
          const payload = {candles: [{time: 1800000000, open: 1, high: 3, low: 1, close: 2}], markers: []};
          renderChart(payload);
          const firstObserver = state.chartObserver;
          let disconnected = false;
          const disconnect = firstObserver.disconnect.bind(firstObserver);
          firstObserver.disconnect = () => { disconnected = true; disconnect(); };
          renderChart(payload);
          const replaced = disconnected && state.chartObserver !== firstObserver;
          clearSelectedRun();
          return replaced && state.chart === null && state.chartObserver === null;
        }"""))
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_replacing_price_overlay_removes_stale_series(self) -> None:
        self.open_chart()
        self.assertTrue(self.page.evaluate("""async () => {
          const snapshot = await fetchSnapshotPayload();
          snapshot.indicators = [{id: 'browser-overlay', name: 'Overlay', pane: 'price', series: [
            {id: 'line', series_type: 'line', data: snapshot.candles.map((bar) => ({time: bar.time, value: bar.close}))}
          ]}];
          applySnapshot(snapshot);
          const key = 'indicator:browser-overlay:line';
          const added = state.seriesByKey.has(key);
          snapshot.indicators = [];
          applySnapshot(snapshot);
          return added && !state.seriesByKey.has(key);
        }"""))

    def test_slow_previous_result_cannot_replace_current_selection(self) -> None:
        self.page.goto(f"{self.url}/backtests")
        self.page.wait_for_function("document.querySelector('#research-total').textContent !== '--'")
        self.assertEqual(self.page.evaluate("""async () => {
          const originalFetch = window.fetch;
          const pending = new Map();
          window.fetch = (url, options) => url.includes('/result')
            ? new Promise((resolve) => pending.set(url, resolve)) : originalFetch(url, options);
          try {
            state.activeRunId = 'older';
            const older = loadResult('older');
            state.activeRunId = 'newer';
            const newer = loadResult('newer');
            const response = (name) => ({ok: true, json: async () => ({type: 'matrix', name, rows: [], best: {}})});
            pending.get('/api/backtests/runs/newer/result')(response('Newer result'));
            await newer;
            pending.get('/api/backtests/runs/older/result')(response('Older result'));
            await older;
            return document.querySelector('#result-title').textContent;
          } finally { window.fetch = originalFetch; }
        }"""), "Newer result")

    def test_research_preflight_risk_switch_and_preparation_request(self) -> None:
        self.page.goto(f"{self.url}/backtests")
        self.page.wait_for_function("state.estimateValid === true")
        self.assertIn("主趋势行情", self.page.locator("#data-readiness").inner_text())
        self.page.locator("#workflow-select").select_option("standard")
        self.page.wait_for_function("state.estimateValid === true")
        self.assertIn("风控总开关已关闭", self.page.locator("#research-warnings").inner_text())
        self.page.locator(".common-execution-panel").evaluate("(element) => { element.open = true; }")
        self.page.locator("#risk-exits-input").check()
        self.page.wait_for_function("state.estimateValid === true && !document.querySelector('#research-warnings').textContent.includes('总开关')")
        requests = []
        def prepare(route):
            requests.append(route.request.post_data_json)
            route.fulfill(status=202, json={"run_id": "prepared", "status": "queued"})
        self.page.route("**/api/backtests/prepare-data", prepare)
        self.page.locator("#prepare-data-button").click()
        self.page.wait_for_function("state.activeRunId === 'prepared'")
        self.assertTrue(requests[0]["overrides"]["risk_exits_enabled"])
        self.assertEqual(requests[0]["overrides"]["warmup_bars"], 80)
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"))

    def test_reusing_baseline_locks_scope_and_unlocking_restores_inputs(self) -> None:
        import json
        import tempfile
        with tempfile.TemporaryDirectory(prefix="test_browser_", dir=self.manager.root) as directory:
            run_dir = Path(directory)
            run_id = run_dir.name
            dataset = run_dir / "dataset"
            dataset.mkdir()
            source = {
                "dataset_id": "browser-source", "provider": "bitget", "symbol": "BTCUSDT",
                "duration_seconds": 300, "signal_strategy": "stc_extreme_contrarian",
                "first_time": 1767225600, "last_time": 1767312000,
                "first_time_label": "2026-01-01 08:00:00", "last_time_label": "2026-01-02 08:00:00",
            }
            (dataset / "manifest.json").write_text(json.dumps(source))
            (dataset / "internal.json.gz").write_bytes(b"fixture metadata only")
            (run_dir / "request.json").write_text(json.dumps({"profile": "btc_5m_signal_path"}))
            self.page.route("**/api/backtests/runs?*", lambda route: route.fulfill(json={"runs": [{
                "run_id": run_id, "name": "Browser baseline", "workflow": "signal_path", "action": "baseline", "status": "succeeded",
            }]}))
            self.page.goto(f"{self.url}/backtests")
            self.page.wait_for_function("document.querySelector('#research-total').textContent === '1'")
            self.page.locator("#symbol-input").fill("SOLUSDT")
            self.page.locator("#path-action-select").select_option("matrix")
            self.page.locator("#path-baseline-run-select").select_option(run_id)
            self.page.wait_for_function("state.baselineManifest?.dataset_id === 'browser-source' && state.estimateValid")
            self.assertEqual(self.page.locator("#symbol-input").input_value(), "BTCUSDT")
            self.assertTrue(self.page.locator("#symbol-input").is_disabled())
            self.assertTrue(self.page.locator("#strategy-select").is_disabled())
            self.assertTrue(self.page.locator("#prepare-data-button").is_disabled())
            self.assertIn("browser-source", self.page.locator("#baseline-source-note").inner_text())
            self.page.locator("#path-baseline-run-select").select_option("")
            self.assertTrue(self.page.locator("#symbol-input").is_enabled())
            self.assertEqual(self.page.locator("#symbol-input").input_value(), "SOLUSDT")
