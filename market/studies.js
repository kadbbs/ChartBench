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
  combo: [
    'DKX + Hull Suite + UT Bot',
    [0, 55, 1, 1, 10, 0],
    ['dkxD', 'dkxK', 'mhull', 'shull'],
    ['#ff9800', '#2196f3', '#4caf50', '#f23645'],
  ],
  stc: ['STC', [12, 26, 50, 0.5], ['stc'], ['#4caf50', '#f23645']],
  atr: ['ATR', [14], ['atr'], ['#46d6a2']],
}
export const trendFields = {
  combo: [
    ['Hull 类型', ['HMA', 'THMA', 'EHMA']],
    ['Hull 周期', 1, 500],
    ['周期倍数', 0.001, 500, 'any'],
    ['UT 灵敏度', 0.001, 10000, 'any'],
    ['ATR 周期', 1, 500],
    ['UT 价格', ['收盘价', 'Heikin Ashi']],
  ],
  stc: [
    ['周期', 1, 500],
    ['快线', 1, 500],
    ['慢线', 1, 500],
    ['平滑系数', 0, 1, 'any'],
  ],
}
export function validTrend(key, params) {
  if (
    !params.every((x, i) => {
      const [, min, max, step] = trendFields[key][i]
      if (Array.isArray(min))
        return Number.isInteger(x) && x >= 0 && x < min.length
      return (
        Number.isFinite(x) &&
        x >= min &&
        x <= max &&
        (step === 'any' || Number.isInteger(x))
      )
    })
  )
    return false
  if (key !== 'combo') return true
  const [mode, n, m] = params
  const length = Math.trunc(n * m)
  return length >= (mode === 1 ? 6 : 2) && length <= 500
}
export function settingsFor(key, value) {
  const [, params, , colors] = studies[key]
  const paramsOut = params.map((fallback, i) => {
    const x = value?.params?.[i]
    if (trendFields[key]) return x ?? fallback
    return key === 'boll' && i === 1
      ? Number.isFinite(x) && x >= 0.1 && x <= 10 && Number.isInteger(x * 10)
        ? x
        : fallback
      : Number.isInteger(x) && x >= 1 && x <= 500
        ? x
        : fallback
  })
  return {
    params:
      trendFields[key] && !validTrend(key, paramsOut) ? [...params] : paramsOut,
    ...(key === 'combo'
      ? {
          trend: value?.trend !== false,
          transparency:
            Number.isInteger(value?.transparency) &&
            value.transparency >= 0 &&
            value.transparency <= 100
              ? value.transparency
              : 40,
        }
      : {}),
    colors: colors.map((c, i) =>
      /^#[0-9a-f]{6}$/i.test(value?.colors?.[i]) ? String(value.colors[i]) : c,
    ),
    width: [1, 2, 3, 4].includes(value?.width)
      ? value.width
      : key === 'stc'
        ? 2
        : 1,
  }
}
export function profile(options) {
  const result = {}
  for (const [key, [, defaults]] of Object.entries(studies)) {
    if (!Array.isArray(options?.[key])) continue
    const params = settingsFor(key, { params: options[key] }).params
    if (
      ['ema', 'boll', 'rsi', 'kdj', 'atr', 'vwap', 'combo', 'stc'].includes(
        key,
      ) ||
      params.some((x, i) => x !== defaults[i])
    )
      result[key] = params
  }
  return Object.keys(result).length ? JSON.stringify(result) : ''
}
