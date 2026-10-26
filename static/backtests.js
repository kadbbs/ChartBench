const HIDDEN_RUNS_STORAGE_KEY = "chartbench.hiddenBacktestRunIds.v1";

const state = {
  catalog: null,
  profiles: new Map(),
  runs: [],
  activeRunId: null,
  loadedResultRunId: null,
  pollTimer: null,
  estimateTimer: null,
  chart: null,
  activeResult: null,
  workflow: "signal_path",
  strategyDetailsReturnFocus: null,
  hiddenRunIds: loadHiddenRunIds(),
  showHiddenRuns: false,
  pendingRunDeletion: null,
  autoExperimentName: "",
  runsInFlight: false,
  runsSignature: "",
  chartObserver: null,
  resultRequestId: 0,
  estimateRequestId: 0,
  estimateAbort: null,
  estimateValid: false,
  baselineManifest: null,
  baselineRequestId: 0,
  baselineOriginalFields: null,
  baselineLoading: false,
};

const $ = (id) => document.getElementById(id);
const gridInputs = () => [...document.querySelectorAll("[data-grid-key]")];

function loadHiddenRunIds() {
  try {
    const values = JSON.parse(localStorage.getItem(HIDDEN_RUNS_STORAGE_KEY) || "[]");
    return new Set(Array.isArray(values) ? values.map(String) : []);
  } catch (_) {
    return new Set();
  }
}

function saveHiddenRunIds() {
  try {
    localStorage.setItem(
      HIDDEN_RUNS_STORAGE_KEY,
      JSON.stringify([...state.hiddenRunIds]),
    );
  } catch (_) {
    // Hiding still works for this page session if browser storage is unavailable.
  }
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `请求失败: ${response.status}`);
  return payload;
}

function profileValue(profile, key, fallback = "") {
  return profile?.values?.[key] ?? fallback;
}

function localInputValue(value) {
  if (!value) return "";
  return String(value).replace(" ", "T").slice(0, 16);
}

function populateProfile(name) {
  const profile = state.profiles.get(name);
  if (!profile) return;
  syncAutomaticExperimentName(profile);
  $("provider-select").value = profileValue(profile, "provider", "bitget");
  $("symbol-input").value = profileValue(profile, "symbol", "BTCUSDT");
  $("duration-select").value = profileValue(profile, "duration", 300);
  $("start-time-input").value = localInputValue(profileValue(profile, "start_time"));
  $("end-time-input").value = localInputValue(profileValue(profile, "end_time"));
  $("strategy-select").value = profileValue(profile, "strategy", "live_decision");
  updateStrategyHint();
  $("initial-equity-input").value = profileValue(profile, "initial_equity", 20000);
  $("margin-amount-input").value = profileValue(profile, "margin_amount", 1000);
  $("leverage-input").value = profileValue(profile, "leverage", 10);
  $("warmup-bars-input").value = profileValue(profile, "warmup_bars", 80);
  $("data-length-input").value = profileValue(profile, "length", 800);
  $("risk-exits-input").checked = ["true", "1", "yes", "on"].includes(String(profileValue(profile, "risk_exits_enabled", true)).toLowerCase());
  $("fee-rate-input").value = profileValue(profile, "fee_rate", 0.00023);
  $("slippage-rate-input").value = profileValue(profile, "slippage_rate", 0);
  $("cache-enabled-input").checked = String(profileValue(profile, "cache_enabled", "true")).toLowerCase() !== "false";
  const defaults = {
    "indicator.merged_dkx_hull_ut.hull_length": 55,
    "indicator.merged_dkx_hull_ut.hull_length_mult": 1,
    "indicator.merged_dkx_hull_ut.hull_variation": "Hma",
    "indicator.merged_dkx_hull_ut.ut_atr_period": 6,
    "indicator.merged_dkx_hull_ut.ut_sensitivity": 2,
    "indicator.merged_dkx_hull_ut.ut_use_heikin_ashi": "false",
    "indicator.stc.length": 80,
    "indicator.stc.fast_length": 27,
    "indicator.stc.slow_length": 50,
    "indicator.stc.factor": 0.5,
  };
  gridInputs().forEach((input) => {
    const key = input.dataset.gridKey;
    input.value = profileValue(profile, key, defaults[key] ?? "");
  });
  scheduleEstimate();
}

function parseGridValue(input) {
  const values = [];
  input.value.split(",").map((item) => item.trim()).filter(Boolean).forEach((token) => {
    const range = expandNumericRange(token);
    if (range) values.push(...range);
    else values.push(token);
  });
  return [...new Set(values)];
}

function expandNumericRange(token) {
  const match = token.match(/^(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const precision = Math.max(...match.slice(1).map((item) => (item.split(".")[1] || "").length));
  const scale = 10 ** precision;
  const start = Math.round(Number(match[1]) * scale);
  const end = Math.round(Number(match[2]) * scale);
  const step = Math.round(Number(match[3]) * scale);
  if (!step || (end - start) * step < 0) return null;
  const values = [];
  const within = step > 0 ? (value) => value <= end : (value) => value >= end;
  for (let value = start; within(value) && values.length <= 256; value += step) {
    values.push(String(value / scale));
  }
  return values;
}

function buildPayload() {
  const overrides = {
    provider: $("provider-select").value,
    symbol: $("symbol-input").value.trim().toUpperCase(),
    duration_seconds: Number($("duration-select").value),
    strategy: $("strategy-select").value,
    start_time: $("start-time-input").value.replace("T", " "),
    end_time: $("end-time-input").value.replace("T", " "),
    initial_equity: Number($("initial-equity-input").value),
    margin_amount: Number($("margin-amount-input").value),
    leverage: Number($("leverage-input").value),
    warmup_bars: Number($("warmup-bars-input").value),
    data_length: Number($("data-length-input").value),
    risk_exits_enabled: $("risk-exits-input").checked,
    fee_rate: Number($("fee-rate-input").value),
    slippage_rate: Number($("slippage-rate-input").value),
    cache_enabled: $("cache-enabled-input").checked,
  };
  if (state.workflow === "signal_path") {
    return {
      workflow: "signal_path",
      action: $("path-action-select").value,
      name: $("experiment-name").value.trim(),
      profile: $("profile-select").value,
      overrides,
      context_bars: Number($("path-context-bars-input").value),
      baseline_run_id: $("path-action-select").value !== "baseline" ? $("path-baseline-run-select").value || null : null,
      stop_unit: $("path-stop-unit-select").value,
      stop_values: $("path-stop-values-input").value.trim(),
      take_values: $("path-take-values-input").value.trim(),
      hard_stop_pct: Number($("path-hard-stop-pct-input").value),
      trailing_activation_pct: Number($("path-trailing-activation-pct-input").value),
      trailing_drawdown_pct: Number($("path-trailing-drawdown-pct-input").value),
      max_reentries: Number($("path-max-reentries-input").value),
      reentry_cooldown_bars: Number($("path-reentry-cooldown-input").value),
      intrabar_policy: $("path-intrabar-policy-select").value,
      reveal_test: $("path-reveal-test-input").checked,
    };
  }
  const grid = {};
  gridInputs().forEach((input) => {
    const values = parseGridValue(input);
    if (values.length) grid[input.dataset.gridKey] = values;
  });
  return {
    name: $("experiment-name").value.trim(),
    profile: $("profile-select").value,
    overrides,
    grid,
  };
}

function combinationCount() {
  if (state.workflow === "signal_path") {
    if ($("path-action-select").value !== "matrix") return 1;
    return Math.max(parseAxisInput($("path-stop-values-input").value).length, 1)
      * Math.max(parseAxisInput($("path-take-values-input").value).length, 1);
  }
  return gridInputs().reduce((count, input) => count * Math.max(parseGridValue(input).length, 1), 1);
}

function parseAxisInput(value) {
  const values = [];
  String(value || "").split(",").map((item) => item.trim()).filter(Boolean).forEach((token) => {
    const range = expandNumericRange(token);
    if (range) values.push(...range);
    else if (Number.isFinite(Number(token))) values.push(String(Number(token)));
  });
  return [...new Set(values)];
}

function scheduleEstimate() {
  state.estimateValid = false;
  $("run-button").disabled = true;
  $("prepare-data-button").disabled = true;
  state.estimateRequestId += 1;
  state.estimateAbort?.abort();
  clearTimeout(state.estimateTimer);
  const count = combinationCount();
  const action = state.workflow === "signal_path" ? $("path-action-select").value : "standard";
  const baseline = action === "baseline";
  const percentTrailing = action === "percent_trailing";
  updatePercentTrailingSummary();
  if (percentTrailing) {
    syncAutomaticExperimentName(state.profiles.get($("profile-select").value));
  }
  $("combination-estimate").innerHTML = `
    <span>本次实验</span>
    <strong>${baseline ? "无风控基准样本" : percentTrailing ? "1 个固定移动风控候选" : `${formatNumber(count, 0)} 个组合`}</strong>
    <small>${baseline ? "导出 K 线、节点和大模型 JSONL" : percentTrailing ? "与同一无风控路径逐项比较" : count === 1 ? "生成完整报告和图表" : "同一份信号路径快速重放"}</small>
  `;
  $("run-button").querySelector("span").textContent = baseline
    ? "生成基准样本"
    : percentTrailing
      ? "回测百分比移动风控"
      : state.workflow === "signal_path"
        ? "开始路径矩阵"
        : "开始回测实验";
  state.estimateTimer = setTimeout(refreshEstimate, 350);
}

function applyWorkflow() {
  state.workflow = $("workflow-select").value;
  const pathMode = state.workflow === "signal_path";
  const pathAction = pathMode ? $("path-action-select").value : "";
  $("path-action-field").classList.toggle("is-hidden", !pathMode);
  $("path-parameters-section").classList.toggle("is-hidden", !pathMode);
  $("standard-parameters-section").classList.toggle("is-hidden", pathMode);
  const matrixMode = pathMode && pathAction === "matrix";
  const replayMode = pathMode && pathAction !== "baseline";
  const percentTrailingMode = pathMode && pathAction === "percent_trailing";
  document.querySelectorAll(".matrix-only-field").forEach((item) => item.classList.toggle("is-disabled", !matrixMode));
  document.querySelectorAll(".matrix-only-field input, .matrix-only-field select").forEach((item) => { item.disabled = !matrixMode; });
  document.querySelectorAll(".replay-only-field").forEach((item) => item.classList.toggle("is-disabled", !replayMode));
  document.querySelectorAll(".replay-only-field input, .replay-only-field select").forEach((item) => { item.disabled = !replayMode; });
  document.querySelectorAll(".percent-trailing-only-field").forEach((item) => item.classList.toggle("is-disabled", !percentTrailingMode));
  document.querySelectorAll(".percent-trailing-only-field input").forEach((item) => { item.disabled = !percentTrailingMode; });
  $("percent-trailing-rule-card").classList.toggle("is-hidden", !percentTrailingMode);
  updatePathSemantics(pathAction);
  document.querySelectorAll(".standard-risk-field").forEach((item) => item.classList.toggle("is-hidden", pathMode));
  if (pathMode) $("duration-select").value = "300";
  syncBaselineSelection();
  syncAutomaticExperimentName(state.profiles.get($("profile-select").value));
  refreshBaselineOptions();
  scheduleEstimate();
}

function syncAutomaticExperimentName(profile) {
  if (!profile) return;
  const symbol = profileValue(profile, "symbol", "策略");
  const action = state.workflow === "signal_path" ? $("path-action-select").value : "standard";
  const nextName = action === "baseline"
    ? `${symbol} 无风控信号路径`
    : action === "matrix"
      ? `${symbol} 止损止盈矩阵`
      : action === "percent_trailing"
        ? `${symbol} ${formatNumber(Number($("path-hard-stop-pct-input").value))}%硬止损 + ${formatNumber(Number($("path-trailing-activation-pct-input").value))}%启动 / ${formatNumber(Number($("path-trailing-drawdown-pct-input").value))}%回撤`
        : `${symbol} 三年参数研究`;
  const input = $("experiment-name");
  if (!input.value.trim() || input.value === state.autoExperimentName) {
    input.value = nextName;
  }
  state.autoExperimentName = nextName;
}

function updatePercentTrailingSummary() {
  const values = [
    ["percent-hard-stop-summary", "path-hard-stop-pct-input"],
    ["percent-activation-summary", "path-trailing-activation-pct-input"],
    ["percent-drawdown-summary", "path-trailing-drawdown-pct-input"],
  ];
  values.forEach(([summaryId, inputId]) => {
    const value = Number($(inputId).value);
    $(summaryId).textContent = Number.isFinite(value) ? `${formatNumber(value)}%` : "--";
  });
}

function updatePathSemantics(action) {
  const note = $("path-semantics-note");
  if (action === "percent_trailing") {
    note.innerHTML = `
      <strong>百分比移动风控</strong>
      <span>开仓信号不变；硬止损和启动门槛相对实际开仓成交价，移动回撤相对持仓最佳价。保护线只向盈利方向移动。百分比作用于 BTC 标的价格，不乘杠杆；未触发风控时仍在有效反向信号处平仓反手。</span>
    `;
    return;
  }
  if (action === "matrix") {
    note.innerHTML = `
      <strong>矩阵重放口径</strong>
      <span>闭合 1D Hull 与 STC 同向过滤；5m 收线确认、下一根开盘执行；每格使用固定止损和固定止盈，日线不匹配的反向信号忽略。</span>
    `;
    return;
  }
  note.innerHTML = `
    <strong>无风控基准口径</strong>
    <span>闭合 1D Hull 与 STC 同向过滤；5m 收线确认、下一根开盘执行；日线不匹配的反向信号忽略；只在有效反向信号处平仓并反手。</span>
  `;
}

function updateStrategyHint() {
  const selectedName = $("strategy-select").value;
  const strategy = strategyCatalogItem(effectiveStrategyName(selectedName));
  const hint = $("strategy-hint");
  const isReentry = Boolean(strategy?.details?.reentry_confirmation_duration_seconds);
  hint.classList.toggle("is-reentry", isReentry);
  hint.textContent = strategy?.details?.summary || "该策略尚未提供摘要，可打开策略说明查看可用信息。";
}

function strategyCatalogItem(name) {
  return state.catalog?.strategies?.find((item) => item.name === name || (item.aliases || []).includes(name)) || null;
}

function effectiveStrategyName(selectedName) {
  if (selectedName !== "live_decision") return selectedName;
  const profile = state.profiles.get($("profile-select").value);
  return profileValue(profile, "signal_strategy", "marker_signal");
}

function strategyDurationLabel(seconds) {
  const value = Number(seconds || 0);
  if (!value) return "未启用";
  if (value % 86400 === 0) return `${value / 86400}D`;
  if (value % 3600 === 0) return `${value / 3600}H`;
  if (value % 60 === 0) return `${value / 60}m`;
  return `${value}s`;
}

function renderStrategyDetails() {
  const selectedName = $("strategy-select").value;
  const effectiveName = effectiveStrategyName(selectedName);
  const strategy = strategyCatalogItem(effectiveName) || strategyCatalogItem(selectedName);
  if (!strategy) {
    $("strategy-details-title").textContent = "策略说明不可用";
    $("strategy-details-name").textContent = selectedName || "--";
    $("strategy-details-content").innerHTML = '<p class="strategy-summary">目录中没有找到该策略的说明。</p>';
    return;
  }
  const details = strategy.details || {};
  const profile = state.profiles.get($("profile-select").value);
  const htfEnabled = String(profileValue(profile, "htf_hull_filter_enabled", "true")).toLowerCase() !== "false";
  const primarySeconds = details.primary_htf_duration_seconds
    || (htfEnabled ? Number(profileValue(profile, "htf_hull_duration_seconds", 0)) : 0);
  const reentrySeconds = details.reentry_confirmation_duration_seconds;
  const refreshStartupOnSameSide = Boolean(details.refresh_startup_on_same_side_signal);
  const aliasNote = selectedName === "live_decision"
    ? `Profile 委托：live_decision → ${effectiveName}`
    : selectedName !== strategy.name ? `当前使用别名：${selectedName} → ${strategy.name}` : `主策略：${strategy.name}`;
  const tags = (details.tags || []).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("");
  const sections = (details.sections || []).map((section) => `
    <section class="strategy-rule-section">
      <h3>${escapeHtml(section.title || "规则")}</h3>
      <ul>${(section.items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    </section>
  `).join("");

  $("strategy-details-title").textContent = details.title || strategy.name;
  $("strategy-details-name").textContent = aliasNote;
  $("strategy-details-content").innerHTML = `
    <p class="strategy-summary">${escapeHtml(details.summary || "暂无策略摘要。")}</p>
    <div class="strategy-tags">${tags}</div>
    <div class="strategy-context-grid">
      <div><span>执行周期</span><strong>${escapeHtml(strategyDurationLabel($("duration-select").value))}</strong></div>
      <div><span>主趋势过滤</span><strong>${escapeHtml(htfEnabled ? strategyDurationLabel(primarySeconds) : "已关闭")}</strong></div>
      <div><span>重复开仓确认</span><strong>${escapeHtml(reentrySeconds ? strategyDurationLabel(reentrySeconds) : "不允许")}</strong></div>
      <div><span>持仓内有效信号</span><strong>${refreshStartupOnSameSide ? "重置启动计时，不加仓" : "跳过，不刷新"}</strong></div>
      <div><span>信号 K 线</span><strong>${String(profileValue(profile, "use_closed_bar", "true")).toLowerCase() === "false" ? "最新 K 线" : "已收完 K 线"}</strong></div>
    </div>
    <div class="strategy-rule-list">${sections}</div>
    <p class="strategy-footnote">这里解释的是信号与重复开仓逻辑；实际盈亏还会受到左侧风控参数、手续费、滑点和行情数据质量影响。</p>
  `;
}

function openStrategyDetails() {
  renderStrategyDetails();
  state.strategyDetailsReturnFocus = document.activeElement;
  $("strategy-details-modal").classList.remove("is-hidden");
  document.body.classList.add("modal-open");
  $("strategy-details-close").focus();
}

function closeStrategyDetails() {
  $("strategy-details-modal").classList.add("is-hidden");
  document.body.classList.remove("modal-open");
  state.strategyDetailsReturnFocus?.focus?.();
}

async function refreshEstimate() {
  const requestId = ++state.estimateRequestId;
  state.estimateAbort?.abort();
  const controller = new AbortController();
  state.estimateAbort = controller;
  try {
    const payload = await fetchJson("/api/backtests/estimate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildPayload()), signal: controller.signal,
    });
    if (requestId !== state.estimateRequestId) return;
    state.estimateValid = true;
    $("run-button").disabled = state.baselineLoading;
    $("prepare-data-button").disabled = Boolean(payload.baseline) || state.baselineLoading;
    renderDataReadiness(payload);
    const cache = payload.cache;
    const barsLabel = payload.estimated_bars == null ? "滚动数据窗口" : `${formatNumber(payload.estimated_bars, 0)} 根 K 线`;
    const cacheStatus = payload.baseline ? '<span class="ok">复用固定信号数据集，无需行情缓存</span>' : cache.complete ? '<span class="ok">缓存完整</span>' : cache.exists ? '<span class="warn">缓存不完整，将自动补齐</span>' : '<span class="warn">没有本地缓存，首次运行需要下载</span>';
    $("data-estimate").innerHTML = `
      <div class="estimate-item"><span>目标数据</span><strong>${escapeHtml(barsLabel)}</strong></div>
      <div class="estimate-item"><span>参数规模</span><strong>${formatNumber(payload.combinations, 0)} 个组合</strong></div>
      <div class="estimate-item"><span>本地缓存 · ${formatBytes(cache.size_bytes)}</span><strong>${cacheStatus}</strong><small>${escapeHtml(cache.first_time || "--")} 至 ${escapeHtml(cache.last_time || "--")}</small></div>
      <div class="estimate-item"><span>执行方式</span><strong>${escapeHtml(payload.execution_class)}</strong></div>
    `;
    $("form-error").textContent = "";
  } catch (error) {
    if (error.name === "AbortError" || requestId !== state.estimateRequestId) return;
    state.estimateValid = false;
    $("run-button").disabled = true;
    $("prepare-data-button").disabled = true;
    $("data-readiness").textContent = "请先修正配置，再检查或准备数据。";
    $("effective-config").replaceChildren();
    $("research-warnings").textContent = error.message;
    $("data-estimate").innerHTML = `<div class="estimate-item"><span>配置检查未通过</span><strong class="warn">${escapeHtml(error.message)}</strong></div>`;
  }
}

async function submitRun() {
  if (!state.estimateValid || state.baselineLoading) return;
  const button = $("run-button");
  button.disabled = true;
  const previousLabel = button.innerHTML;
  button.innerHTML = '<span>正在创建任务…</span><b>···</b>';
  $("form-error").textContent = "";
  try {
    const status = await fetchJson("/api/backtests/runs", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildPayload()),
    });
    state.activeRunId = status.run_id;
    state.loadedResultRunId = null;
    await refreshRuns();
  } catch (error) {
    $("form-error").textContent = error.message;
  } finally {
    button.disabled = !state.estimateValid;
    button.innerHTML = previousLabel;
  }
}

async function refreshRuns() {
  if (state.runsInFlight) return;
  clearTimeout(state.pollTimer);
  state.runsInFlight = true;
  try {
    const payload = await fetchJson("/api/backtests/runs?limit=100");
    const signature = JSON.stringify(payload.runs);
    state.runs = payload.runs;
    if (signature !== state.runsSignature) {
      state.runsSignature = signature;
      refreshBaselineOptions();
      renderRuns();
      updateResearchStats();
    }
    const active = state.activeRunId && state.runs.find((item) => item.run_id === state.activeRunId);
    if (active?.status === "succeeded" && state.loadedResultRunId !== active.run_id) await loadResult(active.run_id);
  } catch (error) {
    setHistoryMessage(`刷新失败：${error.message}，稍后自动重试。`, "error");
  } finally {
    state.runsInFlight = false;
    scheduleRunsRefresh();
  }
}

function scheduleRunsRefresh() {
  clearTimeout(state.pollTimer);
  if (document.hidden) return;
  const busy = state.runs.some((run) => ["queued", "running"].includes(run.status));
  state.pollTimer = setTimeout(refreshRuns, busy ? 2500 : 15000);
}

function updateResearchStats() {
  $("research-total").textContent = state.runs.length;
  $("research-running").textContent = state.runs.filter((run) => ["queued", "running"].includes(run.status)).length;
  $("research-completed").textContent = state.runs.filter((run) => run.status === "succeeded").length;
}

function refreshBaselineOptions() {
  const select = $("path-baseline-run-select");
  const current = select.value;
  const baselines = state.runs.filter((run) => (
    run.workflow === "signal_path"
    && run.action === "baseline"
    && run.status === "succeeded"
    && !state.hiddenRunIds.has(run.run_id)
  ));
  select.innerHTML = '<option value="">重新生成（不复用）</option>' + baselines.map((run) => `<option value="${escapeHtml(run.run_id)}">${escapeHtml(run.name || run.run_id)} · ${escapeHtml(String(run.created_at || "").slice(0,19))}</option>`).join("");
  if (baselines.some((run) => run.run_id === current)) select.value = current;

}

function renderRuns() {
  const hiddenCount = state.runs.filter((run) => state.hiddenRunIds.has(run.run_id)).length;
  const hiddenToggle = $("toggle-hidden-runs-button");
  hiddenToggle.classList.toggle("is-hidden", hiddenCount === 0);
  hiddenToggle.innerHTML = state.showHiddenRuns
    ? `<span>◉</span> 收起已隐藏 ${hiddenCount}`
    : `<span>◌</span> 已隐藏 ${hiddenCount}`;
  const query = $("run-search").value.trim().toLowerCase();
  const status = $("run-status-filter").value;
  const displayedRuns = state.runs.filter((run) => (
    (state.showHiddenRuns || !state.hiddenRunIds.has(run.run_id)) &&
    (!query || `${run.name || ""} ${run.run_id}`.toLowerCase().includes(query)) &&
    (status === "all" || (status === "active" ? ["queued", "running"].includes(run.status) : status === "failed" ? ["failed", "interrupted"].includes(run.status) : run.status === status))
  ));
  $("run-filter-count").textContent = `${displayedRuns.length} / ${state.runs.length} 个实验`;
  if (!displayedRuns.length && (query || status !== "all")) {
    $("run-list").innerHTML = '<div class="empty-state"><strong>没有匹配的实验</strong><small>试试其他关键词或任务状态。</small></div>';
    return;
  }
  if (!displayedRuns.length) {
    const hiddenHint = hiddenCount
      ? `<small>${hiddenCount} 个任务已在本浏览器隐藏，可点击右上角恢复。</small>`
      : '<small>完成上方配置后，点击“开始回测实验”。</small>';
    $("run-list").innerHTML = `<div class="empty-state"><span>↗</span><strong>${hiddenCount ? "当前列表已清空" : "还没有实验任务"}</strong>${hiddenHint}</div>`;
    return;
  }
  $("run-list").innerHTML = displayedRuns.map((run) => {
    const hidden = state.hiddenRunIds.has(run.run_id);
    const deleteBlocked = ["queued", "running"].includes(run.status);
    const runKind = run.workflow === "signal_path"
      ? run.action === "matrix"
        ? "PATH · HEATMAP"
        : run.action === "percent_trailing"
          ? "PATH · PERCENT TRAILING"
          : "PATH · DATASET"
      : run.workflow === "data_preparation" ? "DATA · CACHE PREPARATION" : "STANDARD BACKTEST";
    return `
      <article class="run-item ${run.run_id === state.activeRunId ? "is-active" : ""} ${hidden ? "is-history-hidden" : ""}" data-run-id="${escapeHtml(run.run_id)}">
        <button class="run-open-button" type="button" data-run-open="${escapeHtml(run.run_id)}">
          <div class="run-title"><span>${escapeHtml(run.name || run.run_id)}</span><span class="status-dot status-${run.status}">${statusLabel(run.status)}</span></div>
          <div class="run-kind">${runKind}</div>
          <div class="run-meta"><span>${escapeHtml(run.phase || "--")}</span><span>${run.completed_combinations || 0}/${run.total_combinations || 1} 组 · ${escapeHtml(run.created_at || "")}</span></div>
          <div class="progress-track"><i style="width:${Number(run.progress || 0)}%"></i></div>
        </button>
        <div class="run-item-actions">
          <button type="button" data-run-visibility="${escapeHtml(run.run_id)}">${hidden ? "恢复显示" : "从列表隐藏"}</button>
          <button class="run-delete-files-button" type="button" data-run-delete="${escapeHtml(run.run_id)}" ${deleteBlocked ? 'disabled title="任务结束后才能彻底删除"' : 'title="删除该任务目录及全部结果文件"'}>彻底删除文件</button>
        </div>
      </article>`;
  }).join("");
  document.querySelectorAll("[data-run-open]").forEach((item) => item.addEventListener("click", () => selectRun(item.dataset.runOpen)));
  document.querySelectorAll("[data-run-visibility]").forEach((item) => item.addEventListener("click", () => toggleRunVisibility(item.dataset.runVisibility)));
  document.querySelectorAll("[data-run-delete]").forEach((item) => item.addEventListener("click", () => openRunDeleteDialog(item.dataset.runDelete)));
}

function toggleRunVisibility(runId) {
  const wasHidden = state.hiddenRunIds.has(runId);
  if (wasHidden) state.hiddenRunIds.delete(runId);
  else state.hiddenRunIds.add(runId);
  saveHiddenRunIds();
  if (!wasHidden && state.activeRunId === runId) clearSelectedRun();
  setHistoryMessage(
    wasHidden
      ? "任务已恢复到实验历史列表。"
      : "任务已从本浏览器列表隐藏，磁盘文件没有删除。",
    "success",
  );
  refreshBaselineOptions();
  renderRuns();
}

function clearSelectedRun() {
  state.resultRequestId += 1;
  disposePreviewChart();
  state.activeRunId = null;
  state.activeResult = null;
  state.loadedResultRunId = null;
  $("result-section").classList.add("is-hidden");
  $("chart-section").classList.add("is-hidden");
}

function setHistoryMessage(message, kind = "") {
  const element = $("run-history-message");
  element.textContent = message || "";
  element.className = `history-message ${kind}`.trim();
}

async function selectRun(runId) {
  if (runId !== state.activeRunId) clearSelectedRun();
  state.activeRunId = runId;
  renderRuns();
  const run = state.runs.find((item) => item.run_id === runId);
  try {
    if (run?.status === "succeeded") await loadResult(runId);
    else if (run?.error) setHistoryMessage(run.error, "error");
  } catch (error) {
    if (state.activeRunId === runId) setHistoryMessage(`读取结果失败：${error.message}`, "error");
  }
}

async function loadResult(runId) {
  const requestId = ++state.resultRequestId;
  const result = await fetchJson(`/api/backtests/runs/${encodeURIComponent(runId)}/result`);
  if (requestId !== state.resultRequestId || runId !== state.activeRunId) return;
  if (!result.artifacts) {
    try {
      const files = await fetchJson(`/api/backtests/runs/${encodeURIComponent(runId)}/artifacts`);
      result.artifacts = files.artifacts || [];
    } catch { /* Summary remains available if artifact listing fails. */ }
  }
  if (requestId !== state.resultRequestId || runId !== state.activeRunId) return;
  state.activeResult = result;
  renderResult(result);
  state.loadedResultRunId = runId;
  $("result-section").classList.remove("is-hidden");
  if (result.type === "single") {
    try {
      const chart = await fetchJson(`/api/backtests/runs/${encodeURIComponent(runId)}/chart`);
      if (requestId !== state.resultRequestId || runId !== state.activeRunId) return;
      renderChart(chart);
    } catch (_) { if (requestId === state.resultRequestId) $("chart-section").classList.add("is-hidden"); }
  } else {
    disposePreviewChart();
    $("chart-section").classList.add("is-hidden");
  }
  if (requestId !== state.resultRequestId) return;
  $("result-section").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function openRunDeleteDialog(runId) {
  const run = state.runs.find((item) => item.run_id === runId);
  if (!run || ["queued", "running"].includes(run.status)) return;
  const modal = $("run-delete-modal");
  const input = $("run-delete-confirm-input");
  state.pendingRunDeletion = {
    runId,
    info: null,
    returnFocus: document.activeElement,
  };
  $("run-delete-name").textContent = run.name || runId;
  $("run-delete-details").innerHTML = '<span>正在检查任务目录…</span>';
  $("run-delete-dependencies").classList.add("is-hidden");
  $("run-delete-dependencies").textContent = "";
  $("run-delete-error").textContent = "";
  input.value = "";
  input.disabled = true;
  $("run-delete-confirm").disabled = true;
  modal.classList.remove("is-hidden");
  modal.focus();
  try {
    const info = await fetchJson(`/api/backtests/runs/${encodeURIComponent(runId)}/deletion`);
    if (state.pendingRunDeletion?.runId !== runId) return;
    state.pendingRunDeletion.info = info;
    $("run-delete-details").innerHTML = `
      <span>任务编号<strong>${escapeHtml(runId)}</strong></span>
      <span>文件数量<strong>${formatNumber(info.file_count, 0)} 个</strong></span>
      <span>占用空间<strong>${formatBytes(info.size_bytes)}</strong></span>
    `;
    if (Number(info.dependent_run_count || 0) > 0) {
      const dependencies = (info.dependent_run_ids || []).map(escapeHtml).join("、");
      $("run-delete-dependencies").innerHTML = `注意：另有 <strong>${formatNumber(info.dependent_run_count, 0)}</strong> 个矩阵引用这个基准（${dependencies}）。删除后已有矩阵结果仍保留，但不能再复用该基准数据。`;
      $("run-delete-dependencies").classList.remove("is-hidden");
    }
    if (!info.can_delete) {
      $("run-delete-error").textContent = info.blocked_reason || "当前任务不能删除。";
      return;
    }
    input.disabled = false;
    input.focus();
  } catch (error) {
    $("run-delete-error").textContent = error.message;
  }
}

function closeRunDeleteDialog() {
  const pending = state.pendingRunDeletion;
  state.pendingRunDeletion = null;
  $("run-delete-modal").classList.add("is-hidden");
  $("run-delete-confirm-input").value = "";
  $("run-delete-error").textContent = "";
  pending?.returnFocus?.focus?.();
}

async function confirmRunDeletion() {
  const pending = state.pendingRunDeletion;
  const input = $("run-delete-confirm-input");
  if (!pending?.info || input.value.trim() !== "彻底删除") return;
  const button = $("run-delete-confirm");
  button.disabled = true;
  button.textContent = "正在删除…";
  $("run-delete-error").textContent = "";
  try {
    const deleted = await fetchJson(
      `/api/backtests/runs/${encodeURIComponent(pending.runId)}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirm_run_id: pending.runId,
          confirm_permanent: true,
          confirm_dependencies: Number(pending.info.dependent_run_count || 0) > 0,
        }),
      },
    );
    const deletedRunId = pending.runId;
    if (state.activeRunId === deletedRunId) clearSelectedRun();
    state.hiddenRunIds.delete(deletedRunId);
    saveHiddenRunIds();
    closeRunDeleteDialog();
    await refreshRuns();
    setHistoryMessage(
      `已彻底删除任务 ${deletedRunId}，释放 ${formatBytes(deleted.freed_bytes)}；此操作无法恢复。`,
      "success",
    );
  } catch (error) {
    $("run-delete-error").textContent = error.message;
  } finally {
    button.textContent = "永久删除文件";
    button.disabled = $("run-delete-confirm-input").value.trim() !== "彻底删除";
  }
}

function renderResult(result) {
  renderArtifacts(result);
  if (result.type === "data_preparation") {
    renderDataPreparationResult(result);
    return;
  }
  $("path-comparison-section").classList.add("is-hidden");
  if (["signal_path_baseline", "signal_path_matrix", "signal_path_percent_trailing"].includes(result.type)) {
    renderPathResult(result);
    return;
  }
  $("result-table-section").classList.remove("is-hidden");
  document.querySelector(".heatmap-metric").classList.add("is-hidden");
  const best = result.best || {};
  $("result-title").textContent = result.name || "实验结果";
  const badge = $("result-verdict");
  badge.textContent = best.verdict || "--";
  badge.className = `verdict-badge ${best.verdict === "谨慎" ? "caution" : best.verdict === "不通过" ? "fail" : ""}`;
  $("score-explanation").textContent = result.score_explanation || "";
  const metrics = [
    ["稳健分", formatNumber(best.robust_score)], ["总收益", formatPct(best.return_pct)],
    ["最大回撤", formatPct(best.max_drawdown_pct)], ["盈利因子", formatNumber(best.profit_factor)],
    ["净利润", formatNumber(best.net_profit)], ["胜率", formatPct(best.win_rate_pct)],
    ["交易数", formatNumber(best.trade_count, 0)], ["手续费", formatNumber(best.total_fees)],
    ["最差年度", formatPct(best.worst_year_return_pct)], ["正收益年度", formatPct(Number(best.positive_year_ratio || 0) * 100)],
  ];
  $("metric-grid").innerHTML = metrics.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const splits = [
    ["研究段 60%", best.research_return_pct], ["验证段 20%", best.validation_return_pct], ["测试段 20%", best.test_return_pct],
    ...Object.entries(best.yearly_returns_pct || {}).map(([year, value]) => [`${year} 年`, value]),
  ];
  $("split-grid").innerHTML = splits.map(([label, value]) => `<div class="split-item">${label}<strong>${formatPct(value)}</strong></div>`).join("");
  renderPerformanceDiagnostics(result, best);
  renderTable(result.rows || []);
  renderHeatmap(result);
}

function renderPathResult(result) {
  const isMatrix = result.type === "signal_path_matrix";
  const isPercentTrailing = result.type === "signal_path_percent_trailing";
  document.querySelector(".heatmap-metric").classList.toggle("is-hidden", !isMatrix);
  const best = result.best || {};
  $("result-title").textContent = result.name || "信号路径研究";
  const badge = $("result-verdict");
  badge.textContent = best.verdict || (result.type === "signal_path_baseline" ? "基准完成" : "--");
  badge.className = `verdict-badge ${String(best.verdict || "").includes("不通过") ? "fail" : String(best.verdict || "").includes("孤点") || String(best.verdict || "").includes("待验证") ? "caution" : ""}`;
  $("score-explanation").textContent = result.score_explanation || "";

  if (result.type === "signal_path_baseline") {
    const metrics = [
      ["初始权益", formatMoney(best.initial_equity)],
      ["最终权益", formatMoney(best.final_equity)],
      ["净利润", formatMoney(best.net_profit)],
      ["总盈利", formatMoney(best.gross_profit)],
      ["总亏损", formatMoney(best.gross_loss)],
      ["研究+验证收益", formatPct(best.return_pct)],
      ["最大回撤", formatPct(best.max_drawdown_pct)],
      ["盈利因子", formatNumber(best.profit_factor)],
      ["胜率", formatPct(best.win_rate_pct)],
      ["盈利 / 亏损", `${formatNumber(best.winning_trade_count, 0)} / ${formatNumber(best.losing_trade_count, 0)}`],
      ["当前可见交易", formatNumber(best.trade_count, 0)],
      ["手续费", formatMoney(best.total_fees)],
      ["全样本闭合路径", formatNumber(best.closed_episode_count, 0)],
      ["全样本有效信号", formatNumber(best.qualified_signal_count, 0)],
      ["全样本同向信号", formatNumber(best.same_side_signal_count, 0)],
      ["研究段模型样本", formatNumber(best.llm_research_episode_count, 0)],
      ["可见中位持仓", `${formatNumber(best.median_holding_bars, 0)} 根`],
      ["可见中位 MFE", best.median_mfe_atr == null ? "--" : `${formatNumber(best.median_mfe_atr)} ATR`],
      ["可见中位 MAE", best.median_mae_atr == null ? "--" : `${formatNumber(best.median_mae_atr)} ATR`],
      ["边界估值持仓", formatNumber(best.window_mark_count, 0)],
      ["全样本未闭合", formatNumber(best.open_episode_count, 0)],
    ];
    $("metric-grid").innerHTML = metrics.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
    $("split-grid").innerHTML = pathSplitItems(best, result.dataset, false);
    renderPerformanceDiagnostics(result, best);
    $("path-comparison-section").classList.add("is-hidden");
    $("heatmap-section").classList.add("is-hidden");
    $("result-table-section").classList.add("is-hidden");
    return;
  }

  if (isPercentTrailing) {
    const parameters = best.parameters || result.strategy || {};
    const testRevealed = Boolean(result.visibility?.test_revealed);
    const metrics = [
      ["硬止损", `${formatNumber(parameters.hard_stop_pct)}% 开仓价`],
      ["启动门槛", `${formatNumber(parameters.trailing_activation_pct)}% 开仓价`],
      ["移动回撤", `${formatNumber(parameters.trailing_drawdown_pct)}% 最佳价`],
      [testRevealed ? "总收益" : "研究+验证收益", formatPct(best.return_pct)],
      ["最终权益", formatMoney(best.final_equity)],
      ["净利润", formatMoney(best.net_profit)],
      ["总盈利", formatMoney(best.gross_profit)],
      ["总亏损", formatMoney(best.gross_loss)],
      ["最大回撤", formatPct(best.max_drawdown_pct)],
      ["盈利因子", formatNumber(best.profit_factor)],
      ["胜率", formatPct(best.win_rate_pct)],
      ["盈利 / 亏损", `${formatNumber(best.winning_trade_count, 0)} / ${formatNumber(best.losing_trade_count, 0)}`],
      ["交易数", formatNumber(best.trade_count, 0)],
      ["硬止损退出", formatNumber(best.hard_stop_count, 0)],
      ["移动止盈启动", formatNumber(best.trailing_activation_count, 0)],
      ["移动回撤退出", formatNumber(best.trailing_stop_count, 0)],
      ["反向信号退出", formatNumber(best.reverse_exit_count, 0)],
      ["再入场交易", formatNumber(best.reentry_trade_count, 0)],
      ["K 线内顺序不确定", formatNumber(best.ambiguous_bar_count, 0)],
      ["手续费", formatMoney(best.total_fees)],
    ];
    $("metric-grid").innerHTML = metrics.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
    $("split-grid").innerHTML = pathSplitItems(best, result.dataset, testRevealed);
    renderPerformanceDiagnostics(result, best);
    renderPathComparison(result);
    $("heatmap-section").classList.add("is-hidden");
    $("result-table-section").classList.add("is-hidden");
    return;
  }

  const metrics = [
    ["稳定区评分", formatNumber(best.plateau_score)],
    ["验证段收益", formatPct(best.validation_return_pct)],
    ["研究段收益", formatPct(best.research_return_pct)],
    [result.heatmap?.test_revealed ? "总收益" : "研究+验证收益", formatPct(best.return_pct)],
    ["净利润", formatMoney(best.net_profit)],
    ["总盈利", formatMoney(best.gross_profit)],
    ["总亏损", formatMoney(best.gross_loss)],
    ["最大回撤", formatPct(best.max_drawdown_pct)],
    ["盈利因子", formatNumber(best.profit_factor)],
    ["胜率", formatPct(best.win_rate_pct)],
    ["盈利 / 亏损", `${formatNumber(best.winning_trade_count, 0)} / ${formatNumber(best.losing_trade_count, 0)}`],
    ["手续费", formatMoney(best.total_fees)],
    ["邻域盈利", formatPct(Number(best.positive_neighbor_ratio || 0) * 100)],
    ["稳定区大小", formatNumber(best.region_size, 0)],
    ["交易数", formatNumber(best.trade_count, 0)],
    ["再入场交易", formatNumber(best.reentry_trade_count, 0)],
    ["边界估值持仓", formatNumber(best.window_mark_count, 0)],
    ["双触发 K 线", formatNumber(best.ambiguous_bar_count, 0)],
  ];
  $("metric-grid").innerHTML = metrics.map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");
  const testLabel = result.heatmap?.test_revealed ? formatPct(best.test_return_pct) : "未揭盲";
  $("split-grid").innerHTML = [
    ["研究段 60%", formatPct(best.research_return_pct)],
    ["验证段 20%", formatPct(best.validation_return_pct)],
    ["最终测试 20%", testLabel],
    ["邻域最差验证收益", formatPct(best.neighbor_min_validation_return_pct)],
    ...Object.entries(best.yearly_returns_pct || {}).map(([year, value]) => [`${year} 年`, formatPct(value)]),
  ].map(([label, value]) => `<div class="split-item">${label}<strong>${value}</strong></div>`).join("");
  renderPerformanceDiagnostics(result, best);
  renderPathComparison(result);
  $("result-table-section").classList.remove("is-hidden");
  renderPathTable(result.rows || [], Boolean(result.heatmap?.test_revealed));
  renderPathHeatmap(result);
}

function pathSplitItems(best = {}, dataset = {}, testRevealed = false) {
  const splits = dataset.splits || {};
  return [
    ["研究段 60%", formatMetricWithProfit(best.research_return_pct, best.research_net_profit)],
    ["验证段 20%", formatMetricWithProfit(best.validation_return_pct, best.validation_net_profit)],
    ["最终测试 20%", testRevealed ? formatMetricWithProfit(best.test_return_pct, best.test_net_profit) : "未揭盲"],
    ...Object.entries(best.yearly_returns_pct || {}).map(([year, value]) => [`${year} 年`, formatPct(value)]),
    ["数据集编号", escapeHtml(dataset.dataset_id || "--")],
    ["指标记录", Number(dataset.schema_version || 0) >= 2 ? "完整 5m + 已闭合 1D" : "旧版基础字段"],
    ["K 线数量", formatNumber(dataset.bar_count, 0)],
    ["研究段结束", formatTimestamp(splits.research_end)],
    ["验证段结束", formatTimestamp(splits.validation_end)],
  ].map(([label, value]) => `<div class="split-item">${label}<strong>${value}</strong></div>`).join("");
}

function renderPerformanceDiagnostics(result, best = {}) {
  const section = $("performance-diagnostics-section");
  if (best.sharpe_ratio == null && best.daily_expected_shortfall_95_pct == null) {
    section.classList.add("is-hidden");
    $("performance-diagnostics").innerHTML = "";
    return;
  }
  section.classList.remove("is-hidden");
  const validation = result.statistical_validation || {};
  const basisLabels = {
    daily_mark_to_market_utc: "UTC 日末逐日盯市",
    daily_realized_utc: "UTC 日末已实现权益",
  };
  const basis = basisLabels[best.performance_return_basis] || "等间隔日收益";
  $("performance-basis-badge").textContent = basis;
  const scope = validation.scope === "research_and_validation_only"
    || (result.type?.startsWith("signal_path") && !result.heatmap?.test_revealed)
    ? "最终测试保持隐藏，只统计到验证边界；跨界持仓在边界按可清算价值估值"
    : "统计覆盖当前结果的完整可见区间";
  $("performance-method-note").textContent = `${basis}，按 365.25 天年化，风险自由利率与最低可接受收益均设为 0。${scope}。单个比率不能单独证明可实盘，应与稳定区、DSR、PBO 和最终盲测一起判断。`;

  const minTrackValue = best.minimum_track_record_days_95;
  const observedDays = Number(best.performance_observation_count || 0);
  const groups = [
    {
      title: "收益 / 风险效率",
      subtitle: "相同收益下承担的波动、下行波动与回撤成本",
      items: [
        ["CAGR", formatPct(best.cagr_pct), "cagr_pct", best.cagr_pct, "年化复合增长，不等于简单总收益"],
        ["年化波动", formatPct(best.annualized_volatility_pct), "neutral", best.annualized_volatility_pct, "逐日收益标准差按加密市场年化"],
        ["Sharpe", formatNumber(best.sharpe_ratio), "sharpe_ratio", best.sharpe_ratio, "每单位总波动获得的超额收益"],
        ["Sortino", formatNumber(best.sortino_ratio), "sortino_ratio", best.sortino_ratio, "只把低于 0 的下行波动视为风险"],
        ["Calmar", formatNumber(best.calmar_ratio), "calmar_ratio", best.calmar_ratio, "CAGR ÷ 路径最大回撤"],
        ["Omega", formatNumber(best.omega_ratio), "omega_ratio", best.omega_ratio, "0 门槛以上收益总和 ÷ 以下损失总和"],
      ],
    },
    {
      title: "左尾 / 回撤风险",
      subtitle: "关注极端坏日、回撤深度以及资金被套住的时间",
      items: [
        ["日 ES 95%", formatPct(best.daily_expected_shortfall_95_pct), "neutral", best.daily_expected_shortfall_95_pct, "最差 5% 日收益的平均损失，优先于只看 VaR"],
        ["日 VaR 95%", formatPct(best.daily_var_95_pct), "neutral", best.daily_var_95_pct, "95% 置信水平的一日损失分位点"],
        ["Ulcer Index", formatPct(best.ulcer_index_pct), "neutral", best.ulcer_index_pct, "所有回撤深度的均方根，持续回撤会被惩罚"],
        ["最长回撤", best.max_drawdown_duration_days == null ? "--" : `${formatNumber(best.max_drawdown_duration_days, 0)} 天`, "neutral", best.max_drawdown_duration_days, "从权益高点到恢复高点的最长时间"],
        ["收益偏度", formatNumber(best.return_skewness), "neutral", best.return_skewness, "负值意味着左尾更长；正值不等于没有尾部风险"],
        ["超额峰度", formatNumber(best.return_excess_kurtosis), "neutral", best.return_excess_kurtosis, "高于 0 表示肥尾，正态假设更不可靠"],
      ],
    },
    {
      title: "统计可信度 / 防过拟合",
      subtitle: "把样本长度、非正态收益和本次参数搜索次数算进去",
      items: [
        ["PSR > 0", formatPct(best.psr_zero_pct), "probability_high", best.psr_zero_pct, "真实 Sharpe 大于 0 的概率；已校正偏度、峰度和样本长度"],
        ["PSR > 1", formatPct(best.psr_benchmark_pct), "probability_high", best.psr_benchmark_pct, "真实年化 Sharpe 大于 1 的概率"],
        ["95% 最短记录", minTrackValue == null ? "未达到 SR 1" : `${formatNumber(minTrackValue, 0)} 天`, minTrackValue == null ? "bad" : observedDays >= Number(minTrackValue) ? "good" : "caution", minTrackValue, "达到“Sharpe > 1，置信度 95%”所需的记录长度"],
        ["DSR", best.deflated_sharpe_ratio_pct == null ? "需运行矩阵" : formatPct(best.deflated_sharpe_ratio_pct), "probability_high", best.deflated_sharpe_ratio_pct, "在 PSR 基础上再惩罚本次多重参数试验"],
        ["矩阵 PBO", validation.pbo_pct == null ? "需运行矩阵" : formatPct(validation.pbo_pct), "pbo", validation.pbo_pct, "样本内赢家在样本外跌破组合中位数的概率，越低越好"],
        ["CSCV 样本外 Sharpe", formatNumber(validation.cscv_median_selected_oos_sharpe), "sharpe_ratio", validation.cscv_median_selected_oos_sharpe, validation.pbo_available ? `${formatNumber(validation.cscv_split_count, 0)} 次对称交叉验证的中位数` : "矩阵或样本长度不足"],
      ],
    },
  ];
  $("performance-diagnostics").innerHTML = groups.map((group) => `
    <section class="diagnostic-group">
      <header><h4>${escapeHtml(group.title)}</h4><span>${escapeHtml(group.subtitle)}</span></header>
      <div class="diagnostic-list">${group.items.map(([label, display, qualityKey, raw, note]) => `
        <div class="diagnostic-item ${diagnosticQuality(qualityKey, raw)}" title="${escapeHtml(note)}">
          <span>${escapeHtml(label)}</span>
          <strong>${escapeHtml(display)}</strong>
          <small>${escapeHtml(note)}</small>
        </div>`).join("")}
      </div>
    </section>`).join("");
}

function diagnosticQuality(key, value) {
  if (["good", "caution", "bad"].includes(key)) return key;
  const number = Number(value);
  if (!Number.isFinite(number) || key === "neutral") return "";
  if (key === "pbo") return number <= 20 ? "good" : number <= 50 ? "caution" : "bad";
  if (key === "probability_high") return number >= 95 ? "good" : number >= 70 ? "caution" : "bad";
  if (key === "cagr_pct") return number > 0 ? "good" : "bad";
  if (["sharpe_ratio", "sortino_ratio", "calmar_ratio", "omega_ratio"].includes(key)) {
    return number >= 1 ? "good" : number > 0 ? "caution" : "bad";
  }
  return "";
}

function renderPathComparison(result) {
  const section = $("path-comparison-section");
  const baseline = result.baseline;
  const candidate = result.best;
  if (!baseline || !candidate) {
    section.classList.add("is-hidden");
    return;
  }
  section.classList.remove("is-hidden");
  const parameters = candidate.parameters || {};
  const isPercentTrailing = result.type === "signal_path_percent_trailing";
  const unit = ({atr:"ATR",percent:"%",points:"点"})[parameters.unit] || parameters.unit || "";
  const candidateDescription = isPercentTrailing
    ? `硬止损 ${formatNumber(parameters.hard_stop_pct)}% 开仓价 · 浮盈 ${formatNumber(parameters.trailing_activation_pct)}% 启动 · 最佳价回撤 ${formatNumber(parameters.trailing_drawdown_pct)}%`
    : `止损 ${formatNumber(parameters.stop_loss)} ${escapeHtml(unit)} · 止盈 ${formatNumber(parameters.take_profit)} ${escapeHtml(unit)}`;
  const testRevealed = Boolean(result.heatmap?.test_revealed || result.visibility?.test_revealed);
  $("path-comparison-summary").innerHTML = `
    <span><strong>无风控基准</strong>：持有到有效反向信号</span>
    <span><strong>当前候选</strong>：${candidateDescription}</span>
    <span>同向再入场 <strong>${formatNumber(parameters.max_reentries, 0)}</strong> 次</span>
    <span>净利润变化 <strong class="${comparisonDeltaClass(candidate.net_profit - baseline.net_profit, "higher")}">${formatComparisonDelta(candidate.net_profit - baseline.net_profit, "money")}</strong></span>
    <span>回撤变化 <strong class="${comparisonDeltaClass(candidate.max_drawdown_pct - baseline.max_drawdown_pct, "lower")}">${formatComparisonDelta(candidate.max_drawdown_pct - baseline.max_drawdown_pct, "pct")}</strong></span>
    <span>验证收益变化 <strong class="${comparisonDeltaClass(candidate.validation_return_pct - baseline.validation_return_pct, "higher")}">${formatComparisonDelta(candidate.validation_return_pct - baseline.validation_return_pct, "pct")}</strong></span>
    <span>比较范围：<strong>${testRevealed ? "研究 + 验证 + 已揭盲测试" : "研究 + 验证，测试隐藏"}</strong></span>
  `;
  const rows = [
    ["初始权益", "initial_equity", "money", "neutral"],
    ["最终权益", "final_equity", "money", "higher"],
    ["净利润", "net_profit", "money", "higher"],
    ["总盈利", "gross_profit", "money", "higher"],
    ["总亏损", "gross_loss", "money", "lower"],
    ["收益率", "return_pct", "pct", "higher"],
    ["研究段收益", "research_return_pct", "pct", "higher"],
    ["验证段收益", "validation_return_pct", "pct", "higher"],
    ["CAGR", "cagr_pct", "pct", "higher"],
    ["年化波动", "annualized_volatility_pct", "pct", "lower"],
    ["Sharpe", "sharpe_ratio", "number", "higher"],
    ["Sortino", "sortino_ratio", "number", "higher"],
    ["Calmar", "calmar_ratio", "number", "higher"],
    ["Omega", "omega_ratio", "number", "higher"],
    ["最大回撤", "max_drawdown_pct", "pct", "lower"],
    ["Ulcer Index", "ulcer_index_pct", "pct", "lower"],
    ["最长回撤", "max_drawdown_duration_days", "days", "lower"],
    ["日 Expected Shortfall 95%", "daily_expected_shortfall_95_pct", "pct", "lower"],
    ["PSR > 0", "psr_zero_pct", "pct", "higher"],
    ["PSR > 年化 Sharpe 1", "psr_benchmark_pct", "pct", "higher"],
    ["盈利因子", "profit_factor", "number", "higher"],
    ["胜率", "win_rate_pct", "pct", "higher"],
    ["盈利交易", "winning_trade_count", "integer", "neutral"],
    ["亏损交易", "losing_trade_count", "integer", "neutral"],
    ["平均每笔", "average_trade_pnl", "money", "higher"],
    ["手续费", "total_fees", "money", "lower"],
    ["交易数", "trade_count", "integer", "neutral"],
  ];
  $("path-comparison-table").innerHTML = `
    <thead><tr><th>指标</th><th>无风控基准</th><th>加入规则后</th><th>变化</th></tr></thead>
    <tbody>${rows.map(([label, key, kind, preference]) => {
      const baseValue = Number(baseline[key] || 0);
      const candidateValue = Number(candidate[key] || 0);
      const delta = candidateValue - baseValue;
      return `<tr>
        <td>${label}</td>
        <td>${formatComparisonValue(baseValue, kind)}</td>
        <td>${formatComparisonValue(candidateValue, kind)}</td>
        <td class="${comparisonDeltaClass(delta, preference)}">${formatComparisonDelta(delta, kind)}</td>
      </tr>`;
    }).join("")}</tbody>
  `;
  const exitItems = [
    ["基准反向退出", baseline.reverse_exit_count],
    ...(isPercentTrailing
      ? [
          ["硬止损退出", candidate.hard_stop_count],
          ["移动止盈启动", candidate.trailing_activation_count],
          ["移动回撤退出", candidate.trailing_stop_count],
          ["K 线内顺序不确定", candidate.ambiguous_bar_count],
        ]
      : [
          ["候选止损退出", candidate.stop_loss_count],
          ["候选止盈退出", candidate.take_profit_count],
        ]),
    ["候选反向退出", candidate.reverse_exit_count],
    ["候选再入场交易", candidate.reentry_trade_count],
    ["边界估值持仓", candidate.window_mark_count],
    ["候选平均持仓", `${formatNumber(candidate.average_holding_bars)} 根`],
  ];
  $("path-exit-summary").innerHTML = exitItems.map(([label, value]) => `<span>${label}<strong>${typeof value === "string" ? value : formatNumber(value, 0)}</strong></span>`).join("");
}

function renderArtifacts(result) {
  const artifacts = result.artifacts || [];
  $("artifact-section").classList.toggle("is-hidden", !artifacts.length);
  if (!artifacts.length) {
    $("artifact-list").innerHTML = "";
    return;
  }
  const labels = {
    "dataset/llm_research_samples.jsonl.gz": "① 给大模型：研究样本（推荐）",
    "dataset/manifest.json": "② 指标字段、参数与切分说明",
    "dataset/signals.csv": "有效开平 / 同向信号节点",
    "dataset/episodes.csv": "开仓到反向信号路径摘要",
    "dataset/bars.csv.gz": "全量 5m K 线与完整指标",
    "dataset/README.txt": "数据文件使用说明",
    "matrix.csv": "热力图矩阵完整结果",
    "strategy.csv": "百分比移动风控汇总",
    "strategy_trades.csv": "百分比移动风控逐笔交易",
  };
  const priority = {
    "dataset/llm_research_samples.jsonl.gz": 1,
    "dataset/manifest.json": 2,
    "dataset/signals.csv": 3,
    "dataset/episodes.csv": 4,
    "dataset/bars.csv.gz": 5,
    "dataset/README.txt": 6,
    "strategy.csv": 7,
    "strategy_trades.csv": 8,
  };
  const ordered = [...artifacts].sort(
    (left, right) => (priority[left.name] || 99) - (priority[right.name] || 99),
  );
  $("artifact-list").innerHTML = ordered.map((artifact) => {
    const path = String(artifact.name || "").split("/").map(encodeURIComponent).join("/");
    const href = `/api/backtests/runs/${encodeURIComponent(result.run_id)}/artifacts/${path}`;
    const label = labels[artifact.name] || artifact.label || artifact.name;
    return `<a class="artifact-item" href="${href}"><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(artifact.name)}</small></span><b>${formatBytes(artifact.size_bytes)} ↓</b></a>`;
  }).join("");
}

function renderPathTable(rows, testRevealed) {
  const table = $("result-table");
  table.innerHTML = `<thead><tr><th>排名</th><th>结论</th><th>止损</th><th>止盈</th><th>稳定区</th><th>邻域盈利</th><th>验证收益</th><th>较基准</th><th>研究收益</th><th>${testRevealed ? "测试收益" : "测试段"}</th><th>净利润</th><th>总亏损</th><th>回撤</th><th>Sharpe</th><th>DSR</th><th>ES 95%</th><th>PF</th><th>胜 / 负</th><th>手续费</th><th>交易数</th><th></th></tr></thead><tbody>${rows.slice(0, 150).map((row, index) => `
    <tr class="${row.plateau ? "plateau-row" : ""}">
      <td>#${row.rank}</td><td>${escapeHtml(row.verdict)}</td>
      <td>${formatNumber(row.parameters?.stop_loss)}</td><td>${formatNumber(row.parameters?.take_profit)}</td>
      <td>${row.region_id ? `R${row.region_id} · ${row.region_size} 格` : "--"}</td>
      <td>${formatPct(Number(row.positive_neighbor_ratio || 0) * 100)}</td>
      <td>${formatPct(row.validation_return_pct)}</td><td>${formatComparisonDelta(row.validation_return_pct_delta_vs_baseline, "pct")}</td><td>${formatPct(row.research_return_pct)}</td>
      <td>${testRevealed ? formatPct(row.test_return_pct) : "未揭盲"}</td>
      <td>${formatMoney(row.net_profit)}</td><td>${formatMoney(row.gross_loss)}</td>
      <td>${formatPct(row.max_drawdown_pct)}</td><td>${formatNumber(row.sharpe_ratio)}</td><td>${formatPct(row.deflated_sharpe_ratio_pct)}</td><td>${formatPct(row.daily_expected_shortfall_95_pct)}</td><td>${formatNumber(row.profit_factor)}</td>
      <td>${formatNumber(row.winning_trade_count,0)} / ${formatNumber(row.losing_trade_count,0)}</td>
      <td>${formatMoney(row.total_fees)}</td><td>${formatNumber(row.trade_count,0)}</td>
      <td><button class="mini-button" data-path-row-index="${index}">带回参数</button></td>
    </tr>`).join("")}</tbody>`;
  table.querySelectorAll("[data-path-row-index]").forEach((button) => button.addEventListener("click", () => refillPathCandidate(rows[Number(button.dataset.pathRowIndex)])));
}

function refillPathCandidate(row) {
  $("workflow-select").value = "signal_path";
  $("path-action-select").value = "matrix";
  applyWorkflow();
  $("path-stop-values-input").value = row.parameters?.stop_loss ?? "";
  $("path-take-values-input").value = row.parameters?.take_profit ?? "";
  $("path-stop-unit-select").value = row.parameters?.unit || "atr";
  $("path-max-reentries-input").value = row.parameters?.max_reentries ?? 0;
  $("path-reentry-cooldown-input").value = row.parameters?.reentry_cooldown_bars ?? 0;
  $("path-intrabar-policy-select").value = row.parameters?.intrabar_policy || "stop_first";
  $("experiment-name").value = `${$("experiment-name").value.replace(/ · 候选复测$/, "")} · 候选复测`;
  scheduleEstimate();
  document.querySelector(".builder-card").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderTable(rows) {
  const table = $("result-table");
  table.innerHTML = `<thead><tr><th>排名</th><th>结论</th><th>稳健分</th><th>总收益</th><th>验证段</th><th>测试段</th><th>最大回撤</th><th>Sharpe</th><th>DSR</th><th>盈利因子</th><th>交易数</th><th>参数</th><th></th></tr></thead><tbody>${rows.slice(0, 100).map((row, index) => `
    <tr><td>#${row.rank}</td><td>${escapeHtml(row.verdict)}</td><td>${formatNumber(row.robust_score)}</td><td>${formatPct(row.return_pct)}</td><td>${formatPct(row.validation_return_pct)}</td><td>${formatPct(row.test_return_pct)}</td><td>${formatPct(row.max_drawdown_pct)}</td><td>${formatNumber(row.sharpe_ratio)}</td><td>${formatPct(row.deflated_sharpe_ratio_pct)}</td><td>${formatNumber(row.profit_factor)}</td><td>${formatNumber(row.trade_count,0)}</td><td title="${escapeHtml(JSON.stringify(row.parameters))}">${escapeHtml(compactParameters(row.parameters))}</td><td><button class="mini-button" data-row-index="${index}">复测</button></td></tr>`).join("")}</tbody>`;
  table.querySelectorAll("[data-row-index]").forEach((button) => button.addEventListener("click", () => refillCandidate(rows[Number(button.dataset.rowIndex)])));
}

function renderHeatmap(result) {
  const keys = Object.keys(result.grid || {}).filter((key) => (result.grid[key] || []).length > 1);
  const section = $("heatmap-section");
  if (keys.length < 2) { section.classList.add("is-hidden"); return; }
  section.classList.remove("is-hidden");
  const [xKey, yKey] = keys;
  const xs = result.grid[xKey];
  const ys = result.grid[yKey];
  const scores = (result.rows || []).map((row) => Number(row.robust_score));
  const min = Math.min(...scores), max = Math.max(...scores);
  const cells = [`<div class="heat-axis">${escapeHtml(shortKey(yKey))} ↓ / ${escapeHtml(shortKey(xKey))} →</div>`, ...xs.map((x) => `<div class="heat-axis">${escapeHtml(x)}</div>` )];
  ys.forEach((y) => {
    cells.push(`<div class="heat-axis">${escapeHtml(y)}</div>`);
    xs.forEach((x) => {
      const matching = (result.rows || []).filter((row) => String(row.parameters[xKey]) === String(x) && String(row.parameters[yKey]) === String(y));
      const score = matching.length ? Math.max(...matching.map((row) => Number(row.robust_score))) : min;
      const ratio = max === min ? .5 : (score - min) / (max - min);
      const hue = 8 + ratio * 142;
      cells.push(`<div class="heat-cell" style="background:hsl(${hue} 52% ${24 + ratio * 18}%)">${formatNumber(score,1)}</div>`);
    });
  });
  const map = $("heatmap");
  map.style.gridTemplateColumns = `repeat(${xs.length + 1}, minmax(92px, 1fr))`;
  map.innerHTML = cells.join("");
}

function renderPathHeatmap(result) {
  const heatmap = result.heatmap || {};
  const xs = heatmap.x_values || [];
  const ys = heatmap.y_values || [];
  const section = $("heatmap-section");
  if (!xs.length || !ys.length) {
    section.classList.add("is-hidden");
    return;
  }
  section.classList.remove("is-hidden");
  const metric = $("heatmap-metric-select").value || heatmap.default_metric || "validation_return_pct";
  const byCoordinate = new Map((result.rows || []).map((row) => [
    `${row.parameters?.stop_loss}|${row.parameters?.take_profit}`,
    row,
  ]));
  const numericValues = (result.rows || []).map((row) => Number(row[metric])).filter(Number.isFinite);
  const scale = heatScale(metric, numericValues);
  const unit = ({atr:"ATR",percent:"%",points:"点"})[heatmap.unit] || heatmap.unit || "";
  const cells = [
    `<div class="heat-axis heat-corner">止盈 ↓ / 止损 →<small>${escapeHtml(unit)}</small></div>`,
    ...xs.map((x) => `<div class="heat-axis">${formatNumber(x)} <small>${escapeHtml(unit)}</small></div>`),
  ];
  ys.forEach((y) => {
    cells.push(`<div class="heat-axis">${formatNumber(y)} <small>${escapeHtml(unit)}</small></div>`);
    xs.forEach((x) => {
      const row = byCoordinate.get(`${x}|${y}`);
      const value = Number(row?.[metric]);
      const display = metric === "positive_neighbor_ratio"
        ? formatPct(value * 100)
        : metric.includes("pct") ? formatPct(value) : formatNumber(value);
      const title = row ? [
        `止损 ${x}${unit} / 止盈 ${y}${unit}`,
        `研究收益 ${formatPct(row.research_return_pct)}`,
        `验证收益 ${formatPct(row.validation_return_pct)}`,
        `验证较基准 ${formatComparisonDelta(row.validation_return_pct_delta_vs_baseline, "pct")}`,
        `净利润 ${formatMoney(row.net_profit)}`,
        `总盈利 / 总亏损 ${formatMoney(row.gross_profit)} / ${formatMoney(row.gross_loss)}`,
        `盈利 / 亏损交易 ${formatNumber(row.winning_trade_count, 0)} / ${formatNumber(row.losing_trade_count, 0)}`,
        `最大回撤 ${formatPct(row.max_drawdown_pct)}`,
        `Sharpe / Sortino ${formatNumber(row.sharpe_ratio)} / ${formatNumber(row.sortino_ratio)}`,
        `DSR ${formatPct(row.deflated_sharpe_ratio_pct)}`,
        `日 ES 95% ${formatPct(row.daily_expected_shortfall_95_pct)}`,
        `邻域盈利 ${formatPct(Number(row.positive_neighbor_ratio || 0) * 100)}`,
        row.region_id ? `稳定区 R${row.region_id}，${row.region_size} 格` : "不属于稳定区",
      ].join("\n") : "无结果";
      cells.push(`<div class="heat-cell ${row?.plateau ? "is-plateau" : ""}" style="background:${heatColor(metric, value, scale)}" title="${escapeHtml(title)}"><strong>${display}</strong><small>${row?.region_id ? `R${row.region_id}` : ""}</small></div>`);
    });
  });
  const plateauRows = (result.rows || []).filter((row) => row.plateau);
  const regions = new Set(plateauRows.map((row) => row.region_id).filter(Boolean));
  const ambiguous = Math.max(0, ...(result.rows || []).map((row) => Number(row.ambiguous_bar_count || 0)));
  $("heatmap-summary").innerHTML = `
    <span>数据集 <strong>${escapeHtml(result.dataset?.dataset_id || "--")}</strong></span>
    <span><strong>${plateauRows.length}</strong> 个稳定格</span>
    <span><strong>${regions.size}</strong> 片连续区域</span>
    <span><strong>${ambiguous}</strong> 根双触发 K 线</span>
    <span>无风控基准：<strong>${formatPct(result.baseline?.return_pct)}</strong></span>
    <span>当前候选较基准：<strong>${formatComparisonDelta(result.best?.return_pct_delta_vs_baseline, "pct")}</strong></span>
    <span>矩阵 PBO：<strong>${formatPct(result.statistical_validation?.pbo_pct)}</strong></span>
    <span>DSR 校正门槛：<strong>${formatNumber(result.statistical_validation?.deflated_sharpe_benchmark)}</strong></span>
    <span>测试段：<strong>${heatmap.test_revealed ? "已揭盲" : "保持隐藏"}</strong></span>
  `;
  const map = $("heatmap");
  map.style.gridTemplateColumns = `repeat(${xs.length + 1}, minmax(96px, 1fr))`;
  map.innerHTML = cells.join("");
}

function heatScale(metric, values) {
  if (!values.length) return { min: 0, max: 1, abs: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { min, max, abs: Math.max(Math.abs(min), Math.abs(max), 1e-9) };
}

function heatColor(metric, value, scale) {
  if (!Number.isFinite(value)) return "rgba(80,92,102,.28)";
  if (["max_drawdown_pct", "daily_expected_shortfall_95_pct", "daily_var_95_pct", "ulcer_index_pct", "max_drawdown_duration_days"].includes(metric)) {
    const ratio = scale.max === scale.min ? .5 : (value - scale.min) / (scale.max - scale.min);
    return `hsl(${142 - ratio * 136} 52% ${25 + (1-ratio) * 12}%)`;
  }
  if (["psr_benchmark_pct", "psr_zero_pct", "deflated_sharpe_ratio_pct"].includes(metric)) {
    const ratio = Math.max(0, Math.min(1, value / 100));
    return `hsl(${8 + ratio * 134} ${38 + ratio * 28}% ${23 + ratio * 13}%)`;
  }
  if (metric === "profit_factor") {
    const centered = Math.max(-1, Math.min(1, (value - 1) / Math.max(scale.max - 1, 1)));
    const hue = centered >= 0 ? 142 : 6;
    return `hsl(${hue} ${34 + Math.abs(centered) * 34}% ${23 + Math.abs(centered) * 12}%)`;
  }
  if (metric === "positive_neighbor_ratio") {
    const ratio = Math.max(0, Math.min(1, value));
    return `hsl(${8 + ratio * 134} ${38 + ratio * 28}% ${23 + ratio * 13}%)`;
  }
  const ratio = Math.max(-1, Math.min(1, value / scale.abs));
  const hue = ratio >= 0 ? 142 : 6;
  return `hsl(${hue} ${34 + Math.abs(ratio) * 34}% ${22 + Math.abs(ratio) * 14}%)`;
}

async function refillCandidate(row) {
  try {
    const source = await fetchJson(`/api/backtests/runs/${encodeURIComponent(state.activeRunId)}/request`);
    if (source.profile && state.profiles.has(source.profile)) {
      $("profile-select").value = source.profile;
      populateProfile(source.profile);
    }
    const overrides = source.overrides || {};
    if (overrides.provider) $("provider-select").value = overrides.provider;
    if (overrides.symbol) $("symbol-input").value = overrides.symbol;
    if (overrides.duration_seconds) $("duration-select").value = overrides.duration_seconds;
    if (overrides.strategy) $("strategy-select").value = overrides.strategy;
    if (overrides.start_time) $("start-time-input").value = localInputValue(overrides.start_time);
    if (overrides.end_time) $("end-time-input").value = localInputValue(overrides.end_time);
  } catch (_) {
    // The selected parameters are still useful if the historical request cannot be read.
  }
  Object.entries(row.parameters || {}).forEach(([key, value]) => {
    const input = document.querySelector(`[data-grid-key="${CSS.escape(key)}"]`);
    if (input) input.value = value;
  });
  $("experiment-name").value = `${$("experiment-name").value.replace(/ · 复测$/, "")} · 复测`;
  scheduleEstimate();
  document.querySelector(".builder-card").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderChart(payload) {
  $("chart-section").classList.remove("is-hidden");
  $("chart-note").textContent = `${formatNumber(payload.source_bar_count,0)} 根压缩为 ${formatNumber(payload.preview_bar_count,0)} 根预览`;
  const container = $("backtest-chart");
  disposePreviewChart();
  container.innerHTML = "";
  state.chart = LightweightCharts.createChart(container, {
    width: container.clientWidth, height: 500, layout: { background: { color: "#090e13" }, textColor: "#7f919f" },
    grid: { vertLines: { color: "rgba(184,205,224,.055)" }, horzLines: { color: "rgba(184,205,224,.055)" } },
    timeScale: { borderColor: "rgba(184,205,224,.12)", timeVisible: true }, rightPriceScale: { borderColor: "rgba(184,205,224,.12)" },
  });
  const candles = state.chart.addCandlestickSeries({ upColor: "#5ee0a0", downColor: "#ff7777", borderVisible: false, wickUpColor: "#5ee0a0", wickDownColor: "#ff7777" });
  candles.setData(payload.candles || []);
  candles.setMarkers((payload.markers || []).sort((a,b) => a.time - b.time));
  state.chart.timeScale().fitContent();
  state.chartObserver = new ResizeObserver(() => state.chart?.applyOptions({ width: container.clientWidth }));
  state.chartObserver.observe(container);
}

function compactParameters(parameters = {}) {
  return Object.entries(parameters).map(([key, value]) => `${shortKey(key)}=${value}`).join(" · ") || "基准参数";
}
function shortKey(key) { return key.split(".").pop().replaceAll("_points", "").replaceAll("_", " "); }
function statusLabel(status) { return ({queued:"排队中",running:"运行中",succeeded:"已完成",failed:"失败",interrupted:"已中断"})[status] || status; }
function formatNumber(value, digits = 2) { if (value == null || value === "") return "--"; const number = Number(value); return Number.isFinite(number) ? number.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: digits }) : "--"; }
function formatPct(value) { const formatted = formatNumber(value); return formatted === "--" ? "--" : `${formatted}%`; }
function formatMoney(value) { const formatted = formatNumber(value); return formatted === "--" ? "--" : `${formatted} USDT`; }
function formatMetricWithProfit(returnPct, netProfit) { return `${formatPct(returnPct)} · ${formatMoney(netProfit)}`; }
function formatComparisonValue(value, kind) {
  if (kind === "money") return formatMoney(value);
  if (kind === "pct") return formatPct(value);
  if (kind === "integer") return formatNumber(value, 0);
  if (kind === "days") return `${formatNumber(value, 0)} 天`;
  return formatNumber(value);
}
function formatComparisonDelta(value, kind) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  const sign = number > 0 ? "+" : "";
  if (kind === "money") return `${sign}${formatNumber(number)} USDT`;
  if (kind === "pct") return `${sign}${formatNumber(number)} 个百分点`;
  if (kind === "integer") return `${sign}${formatNumber(number, 0)}`;
  if (kind === "days") return `${sign}${formatNumber(number, 0)} 天`;
  return `${sign}${formatNumber(number)}`;
}
function comparisonDeltaClass(value, preference) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0 || preference === "neutral") return "delta-neutral";
  const improved = preference === "lower" ? number < 0 : number > 0;
  return improved ? "delta-good" : "delta-bad";
}
function formatBytes(value) { const bytes = Number(value || 0); if (!bytes) return "0 B"; if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`; return `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
function formatTimestamp(value) { const timestamp = Number(value); if (!Number.isFinite(timestamp)) return "--"; return new Date(timestamp * 1000).toLocaleString("zh-CN", { hour12: false }); }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>'"]/g, (char) => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"})[char]); }

function profileDisplayName(profile) {
  const symbol = profileValue(profile, "symbol", "--");
  const duration = strategyDurationLabel(profileValue(profile, "duration", 0));
  const start = String(profileValue(profile, "start_time", "")).slice(0, 4);
  const end = String(profileValue(profile, "end_time", "")).slice(0, 4);
  const range = start && end ? `${start}–${end}` : "滚动窗口";
  let variant = "标准基线";
  if (profile.name.includes("signal_path")) variant = "1D Hull/STC 信号路径";
  else if (profile.name.includes("1d_1h_reentry")) variant = "1D/1H 再入场";
  else if (profile.name.includes("legacy")) variant = "历史口径";
  else if (profile.name.includes("latest_month")) variant = "最近一个月";
  else if (profile.name.includes("cached")) variant = "当前缓存口径";
  return `${symbol} · ${duration} · ${range} · ${variant} — ${profile.name}`;
}

async function boot() {
  state.catalog = await fetchJson("/api/backtests/catalog");
  state.catalog.profiles.forEach((profile) => state.profiles.set(profile.name, profile));
  $("profile-select").innerHTML = state.catalog.profiles.map((profile) => `<option value="${escapeHtml(profile.name)}">${escapeHtml(profileDisplayName(profile))}</option>`).join("");
  $("duration-select").innerHTML = state.catalog.durations.map((duration) => `<option value="${duration}">${duration >= 3600 ? `${duration/3600}h` : `${duration/60}m`}</option>`).join("");
  const strategies = state.catalog.strategies.flatMap((item) => [item.name, ...(item.aliases || [])].map((name) => ({ name, item })));
  $("strategy-select").innerHTML = strategies.map(({name, item}) => {
    const title = item.details?.title || name;
    return `<option value="${escapeHtml(name)}">${escapeHtml(`${title} — ${name}`)}</option>`;
  }).join("");
  $("profile-select").addEventListener("change", () => populateProfile($("profile-select").value));
  $("workflow-select").addEventListener("change", applyWorkflow);
  $("path-action-select").addEventListener("change", applyWorkflow);
  ["path-context-bars-input","path-baseline-run-select","path-stop-unit-select","path-stop-values-input","path-take-values-input","path-hard-stop-pct-input","path-trailing-activation-pct-input","path-trailing-drawdown-pct-input","path-max-reentries-input","path-reentry-cooldown-input","path-intrabar-policy-select","path-reveal-test-input"].forEach((id) => {
    $(id).addEventListener("input", scheduleEstimate);
    $(id).addEventListener("change", scheduleEstimate);
  });
  $("path-baseline-run-select").addEventListener("change", syncBaselineSelection);
  $("prepare-data-button").addEventListener("click", submitDataPreparation);
  $("heatmap-metric-select").addEventListener("change", () => {
    if (state.activeResult?.type === "signal_path_matrix") renderPathHeatmap(state.activeResult);
  });
  ["provider-select","symbol-input","duration-select","start-time-input","end-time-input","strategy-select","initial-equity-input","margin-amount-input","leverage-input","warmup-bars-input","data-length-input","risk-exits-input","fee-rate-input","slippage-rate-input","cache-enabled-input"].forEach((id) => $(id).addEventListener("change", scheduleEstimate));
  $("strategy-select").addEventListener("change", updateStrategyHint);
  $("strategy-details-button").addEventListener("click", openStrategyDetails);
  $("strategy-details-close").addEventListener("click", closeStrategyDetails);
  $("strategy-details-modal").addEventListener("click", (event) => {
    if (event.target === $("strategy-details-modal")) closeStrategyDetails();
  });
  $("toggle-hidden-runs-button").addEventListener("click", () => {
    state.showHiddenRuns = !state.showHiddenRuns;
    renderRuns();
  });
  $("run-delete-cancel").addEventListener("click", closeRunDeleteDialog);
  $("run-delete-back").addEventListener("click", closeRunDeleteDialog);
  $("run-delete-confirm").addEventListener("click", confirmRunDeletion);
  $("run-delete-confirm-input").addEventListener("input", () => {
    const input = $("run-delete-confirm-input");
    $("run-delete-confirm").disabled = !(
      !input.disabled
      && input.value.trim() === "彻底删除"
    );
  });
  $("run-delete-modal").addEventListener("click", (event) => {
    if (event.target === $("run-delete-modal")) closeRunDeleteDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("strategy-details-modal").classList.contains("is-hidden")) closeStrategyDetails();
    if (event.key === "Escape" && !$("run-delete-modal").classList.contains("is-hidden")) closeRunDeleteDialog();
  });
  gridInputs().forEach((input) => input.addEventListener("input", scheduleEstimate));
  gridInputs().forEach((input) => { input.placeholder ||= "单值或 起始:结束:步长"; });
  $("run-button").addEventListener("click", submitRun);
  $("refresh-runs-button").addEventListener("click", refreshRuns);
  const recommended = state.profiles.has("btc_5m_signal_path")
    ? "btc_5m_signal_path"
    : state.profiles.has("btc_5m_range_cached_1d_1h_reentry")
      ? "btc_5m_range_cached_1d_1h_reentry"
      : state.profiles.has("btc_5m_range_cached") ? "btc_5m_range_cached" : state.catalog.profiles[0]?.name || "";
  $("profile-select").value = recommended;
  populateProfile(recommended);
  applyWorkflow();
  await refreshRuns();
  setupResearchWorkspace();
}

boot().catch((error) => { $("form-error").textContent = error.message; });


function disposePreviewChart() {
  state.chartObserver?.disconnect();
  state.chartObserver = null;
  state.chart?.remove();
  state.chart = null;
}

const DRAFT_STORAGE_KEY = "chartbench.researchDraft.v1";
function researchFields() {
  return [...document.querySelectorAll(".builder-body input, .builder-body select")];
}

function saveResearchDraft() {
  const fields = {};
  researchFields().forEach((input) => {
    const key = input.id || input.dataset.gridKey;
    if (key) fields[key] = input.type === "checkbox" ? input.checked : input.value;
  });
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, fields }));
    $("draft-status").textContent = "草稿已保存 · 仅此浏览器";
  } catch {
    $("draft-status").textContent = "浏览器存储不可用";
  }
}

function restoreResearchDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || "null");
    if (draft?.version !== 1 || !state.profiles.has(draft.fields?.["profile-select"])) return;
    $("profile-select").value = draft.fields["profile-select"];
    populateProfile($("profile-select").value);
    $("workflow-select").value = draft.fields["workflow-select"] || "signal_path";
    $("path-action-select").value = draft.fields["path-action-select"] || "baseline";
    applyWorkflow();
    researchFields().forEach((input) => {
      const key = input.id || input.dataset.gridKey;
      if (!(key in draft.fields)) return;
      const value = draft.fields[key];
      if (input.type === "checkbox") input.checked = Boolean(value);
      else if (input.tagName !== "SELECT" || [...input.options].some((option) => option.value === String(value))) input.value = value;
    });
    updateStrategyHint();
    syncBaselineSelection();
    scheduleEstimate();
    $("draft-status").textContent = "已恢复上次未提交的配置";
  } catch { /* Ignore unavailable storage or obsolete drafts. */ }
}

function setupResearchWorkspace() {
  restoreResearchDraft();
  let draftTimer;
  const builder = $("experiment-builder");
  builder.addEventListener("input", () => { $("draft-status").textContent = "正在保存草稿…"; clearTimeout(draftTimer); draftTimer = setTimeout(saveResearchDraft, 400); });
  builder.addEventListener("change", saveResearchDraft);
  $("restore-profile-button").addEventListener("click", () => {
    populateProfile($("profile-select").value);
    saveResearchDraft();
    $("draft-status").textContent = "已重置资金、成本及策略参数";
  });
  $("run-search").addEventListener("input", renderRuns);
  $("run-status-filter").addEventListener("change", renderRuns);
  document.addEventListener("visibilitychange", () => {
    clearTimeout(state.pollTimer);
    if (!document.hidden) refreshRuns();
  });
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      document.querySelectorAll('.research-rail a, .research-subnav a').forEach((link) => {
        link.classList.toggle("is-active", link.hash === `#${entry.target.id}`);
      });
    });
  }, {rootMargin: "-135px 0px -50% 0px", threshold: 0});
  ["experiment-builder", "experiment-history", "result-section"].forEach((id) => observer.observe($(id)));
  window.addEventListener("pagehide", () => {
    clearTimeout(draftTimer);
    saveResearchDraft();
    clearTimeout(state.pollTimer);
    clearTimeout(state.estimateTimer);
    state.estimateAbort?.abort();
    disposePreviewChart();
  });
}


function readinessTable(readiness) {
  const sources = readiness?.sources || [];
  return `<div class="table-wrap"><table><thead><tr><th>行情依赖</th><th>需要的区间（北京时间）</th><th>有效 / 应有 K 线</th><th>缺失 / 中间缺口</th><th>状态</th></tr></thead><tbody>${sources.map((item) => `
    <tr><td>${escapeHtml(item.label)} · ${strategyDurationLabel(item.duration_seconds)}</td>
    <td>${escapeHtml(item.requested_start)} → ${escapeHtml(item.requested_end)}</td>
    <td>${formatNumber(item.available_bars, 0)} / ${formatNumber(item.expected_bars, 0)}</td>
    <td>${formatNumber(item.missing_bars, 0)} 根 / ${formatNumber(item.gap_count, 0)} 处</td>
    <td class="${item.complete ? "ok" : "warn"}">${item.error ? escapeHtml(item.error) : item.complete ? "已就绪" : "需要补齐"}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderDataReadiness(payload) {
  const baseline = payload.baseline;
  $("data-readiness").innerHTML = baseline
    ? `<p class="source-summary">正在复用固定基准 <code>${escapeHtml(baseline.dataset_id)}</code>，无需重新下载行情或计算信号。数据范围：${escapeHtml(baseline.first_time_label)} → ${escapeHtml(baseline.last_time_label)}。</p>`
    : readinessTable(payload.data_readiness);
  $("research-warnings").textContent = (payload.warnings || []).join(" ");
  const config = payload.effective || {};
  const margin = Number(config.margin_ratio_per_trade) > 0
    ? `权益比例 ${formatNumber(config.margin_ratio_per_trade * 100)}%`
    : `固定保证金 ${formatNumber(config.margin_amount)} USDT`;
  const entries = [
    ["实际信号策略", config.strategy], ["行情来源", `${config.provider} / ${config.symbol}`],
    ["执行 / 主趋势 / 再入场", [config.duration_seconds, config.primary_htf_duration_seconds, config.reentry_confirmation_duration_seconds].map(strategyDurationLabel).join(" / ")],
    ["预热", baseline ? "沿用基准样本" : `${config.warmup_bars} 根执行 K 线`],
    ["持仓风控", state.workflow === "signal_path" ? "基准信号不变，按所选路径规则重放" : config.risk_exits_enabled ? "已启用" : "关闭（仅信号换仓）"],
    ["仓位模型", `${margin} · ${formatNumber(config.leverage, 1)} 倍杠杆`],
  ];
  $("effective-config").innerHTML = entries.map(([key, value]) => `<div><span>${escapeHtml(key)}</span><strong>${escapeHtml(value ?? "--")}</strong></div>`).join("");
}

async function submitDataPreparation() {
  if (!state.estimateValid || state.baselineLoading) return;
  const button = $("prepare-data-button");
  button.disabled = true;
  try {
    const status = await fetchJson("/api/backtests/prepare-data", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(buildPayload()),
    });
    state.activeRunId = status.run_id;
    state.loadedResultRunId = null;
    await refreshRuns();
    $("experiment-history").scrollIntoView({behavior: "smooth", block: "start"});
  } catch (error) { $("research-warnings").textContent = error.message; }
  finally { button.disabled = !state.estimateValid || Boolean(state.baselineManifest); }
}

const BASELINE_LOCKED_FIELDS = ["profile-select", "provider-select", "symbol-input", "duration-select", "strategy-select", "start-time-input", "end-time-input", "warmup-bars-input", "data-length-input", "path-context-bars-input"];
async function syncBaselineSelection() {
  const requestId = ++state.baselineRequestId;
  const runId = state.workflow === "signal_path" && $("path-action-select").value !== "baseline" ? $("path-baseline-run-select").value : "";
  state.baselineManifest = null;
  state.baselineLoading = Boolean(runId);
  $("baseline-source-note").classList.toggle("is-hidden", !runId);
  if (!runId) {
    if (state.baselineOriginalFields) {
      Object.entries(state.baselineOriginalFields).forEach(([id, value]) => { $(id).value = value; });
      state.baselineOriginalFields = null;
    }
    BASELINE_LOCKED_FIELDS.forEach((id) => { $(id).disabled = false; });
    $("restore-profile-button").disabled = false;
    if (state.workflow === "signal_path") $("duration-select").value = "300";
    updateStrategyHint();
    scheduleEstimate();
    return;
  }
  if (!state.baselineOriginalFields) state.baselineOriginalFields = Object.fromEntries(BASELINE_LOCKED_FIELDS.map((id) => [id, $(id).value]));
  BASELINE_LOCKED_FIELDS.forEach((id) => { $(id).disabled = true; });
  $("restore-profile-button").disabled = true;
  $("baseline-source-note").textContent = "正在读取基准数据口径…";
  $("run-button").disabled = true;
  try {
    const source = await fetchJson(`/api/backtests/runs/${encodeURIComponent(runId)}/baseline`);
    if (requestId !== state.baselineRequestId) return;
    state.baselineManifest = source;
    if (source.source_profile && state.profiles.has(source.source_profile)) $("profile-select").value = source.source_profile;
    $("provider-select").value = source.provider;
    $("symbol-input").value = source.symbol;
    $("duration-select").value = String(source.duration_seconds);
    $("strategy-select").value = source.signal_strategy;
    $("start-time-input").value = localInputValue(source.first_time_label);
    $("end-time-input").value = localInputValue(source.last_time_label);
    $("baseline-source-note").textContent = `固定数据集 ${source.dataset_id} · ${source.provider} / ${source.symbol} · ${source.signal_strategy} · ${source.first_time_label} 至 ${source.last_time_label}。数据与信号字段已锁定，资金、成本及重放规则仍可调整。`;
    updateStrategyHint();
    state.baselineLoading = false;
    scheduleEstimate();
  } catch (error) {
    if (requestId !== state.baselineRequestId) return;
    state.baselineLoading = false;
    state.estimateValid = false;
    $("run-button").disabled = true;
    $("baseline-source-note").textContent = `基准不可用：${error.message}。请选择其他基准或重新生成。`;
  }
}

function renderDataPreparationResult(result) {
  scheduleEstimate();
  $("result-title").textContent = result.name || "数据准备";
  $("result-verdict").textContent = "数据已就绪";
  $("result-verdict").className = "verdict-badge";
  $("score-explanation").textContent = "仅准备行情缓存，没有计算交易收益。可回到配置区生成基准样本或开始回测。";
  $("metric-grid").innerHTML = readinessTable(result.data_readiness);
  $("split-grid").replaceChildren();
  ["performance-diagnostics-section", "path-comparison-section", "heatmap-section", "result-table-section", "chart-section"].forEach((id) => $(id).classList.add("is-hidden"));
}
