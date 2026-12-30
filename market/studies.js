// Shared schema only. Market calculations stay in the engine / desktop main process.
export const studies = {
  ma7: ['MA', [7], ['ma7'], ['#f4bb54']],
  ma25: ['MA', [25], ['ma25'], ['#aa8aff']],
  ma99: ['MA', [99], ['ma99'], ['#549cff']],
  ema: ['EMA', [20], ['ema'], ['#39c7ce']],
  boll: [
    'BOLL',
    [20, 2],
    ['upper', 'mid', 'lower'],
    ['#609bff', '#b7c9e6', '#609bff'],
  ],
  vwap: ['VWAP', [30], ['vwap'], ['#e397d9']],
  vol: ['成交量', [], ['volume'], ['#21c4a0', '#fa526b']],
  macd: [
    'MACD',
    [12, 26, 9],
    ['dif', 'dea', 'macd'],
    ['#ffae4b', '#599aff', '#21c4a0', '#fa526b'],
  ],
  rsi: ['RSI', [14], ['rsi'], ['#b59aff']],
  kdj: ['KDJ', [9, 3, 3], ['k', 'd', 'j'], ['#f1b454', '#5baaff', '#dc89ef']],
  atr: ['ATR', [14], ['atr'], ['#46d6a2']],
}
export function settingsFor(key, value) {
  const [, params, , colors] = studies[key]
  const paramsOut = params.map((fallback, i) => {
    const x = value?.params?.[i]
    return key === 'boll' && i === 1
      ? Number.isFinite(x) && x >= 0.1 && x <= 10 && Number.isInteger(x * 10)
        ? x
        : fallback
      : Number.isInteger(x) && x >= 1 && x <= 500
        ? x
        : fallback
  })
  return {
    params: paramsOut,
    colors: colors.map((c, i) =>
      /^#[0-9a-f]{6}$/i.test(value?.colors?.[i]) ? String(value.colors[i]) : c,
    ),
    width: [1, 2, 3, 4].includes(value?.width) ? value.width : 1,
  }
}
export function profile(options) {
  const result = {}
  for (const [key, [, defaults]] of Object.entries(studies)) {
    if (!Array.isArray(options?.[key])) continue
    const params = settingsFor(key, { params: options[key] }).params
    if (
      ['ema', 'boll', 'rsi', 'kdj', 'atr', 'vwap'].includes(key) ||
      params.some((x, i) => x !== defaults[i])
    )
      result[key] = params
  }
  return Object.keys(result).length ? JSON.stringify(result) : ''
}
