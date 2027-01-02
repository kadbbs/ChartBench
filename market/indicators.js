import { combined, schaff } from './trend.js'
// The previous closed candle is the seed for every revision of the open candle.
export class Series {
  rows = []
  constructor(params = {}) {
    this.params = params
  }
  update(bar) {
    const rows = this.rows
    if (bar.time < rows.at(-1)?.time) return
    if (bar.time === rows.at(-1)?.time) rows.pop()
    const prev = rows.at(-1)
    const ema = (key, n, x) =>
      prev ? prev[key] + (2 / (n + 1)) * (x - prev[key]) : x
    const close = bar.close
    const p = this.params,
      [a, b, c] = p.macd ?? [12, 26, 9]
    const fast = ema('fast', a, close),
      slow = ema('slow', b, close)
    const dif = fast - slow,
      dea = ema('dea', c, dif)
    const out = {
      ...bar,
      dif,
      dea,
      macd: 2 * (dif - dea),
      change: (close / bar.open - 1) * 100,
    }
    const state = { fast, slow, dea, time: bar.time, out }
    for (const key of [7, 25, 99]) {
      const n = p['ma' + key]?.[0] ?? key
      const sum = (prev?.[key] ?? 0) + close - (rows.at(-n)?.out.close ?? 0)
      state[key] = sum
      if (rows.length >= n - 1) out['ma' + key] = sum / n
    }
    if (p.ema) out.ema = state.ema = ema('ema', p.ema[0], close)
    // Wilder smoothing starts with the simple average of the first n samples.
    const smooth = (key, x, n, count) => {
      const old = prev?.[key] ?? 0
      return (state[key] = old + (x - old) / Math.min(count, n))
    }
    const { high, low, volume } = bar
    if (p.atr) {
      const n = p.atr[0],
        last = prev?.out.close ?? close
      const atr = smooth(
        'atr',
        Math.max(high, last) - Math.min(low, last),
        n,
        rows.length + 1,
      )
      if (rows.length >= n - 1) out.atr = atr
    }
    if (p.rsi && prev) {
      const n = p.rsi[0],
        delta = close - prev.out.close
      const gain = smooth('gain', Math.max(0, delta), n, rows.length)
      const loss = smooth('loss', Math.max(0, -delta), n, rows.length)
      if (rows.length >= n)
        out.rsi = gain + loss ? (100 * gain) / (gain + loss) : 50
    }
    if (p.boll && rows.length >= p.boll[0] - 1) {
      const [n, m] = p.boll
      // Center differences around close to avoid cancellation on high-priced pairs.
      let sum = 0,
        square = 0
      for (let i = 1; i < n; i++) {
        const x = rows.at(-i).out.close - close
        sum += x
        square += x * x
      }
      const spread = m * Math.sqrt(Math.max(0, square / n - (sum / n) ** 2))
      out.mid = close + sum / n
      out.upper = out.mid + spread
      out.lower = out.mid - spread
    }
    if (p.kdj && rows.length >= p.kdj[0] - 1) {
      const [n, u, v] = p.kdj
      let h = high,
        l = low
      for (let i = 1; i < n; i++) {
        const x = rows.at(-i).out
        h = Math.max(h, x.high)
        l = Math.min(l, x.low)
      }
      const rsv = h === l ? 50 : (100 * (close - l)) / (h - l)
      out.k = ((u - 1) * (prev?.out.k ?? 50) + rsv) / u
      out.d = ((v - 1) * (prev?.out.d ?? 50) + out.k) / v
      out.j = 3 * out.k - 2 * out.d
    }
    if (p.vwap) {
      const n = p.vwap[0],
        old = rows.at(-n)
      state.pv = ((high + low + close) / 3) * volume
      state.value = (prev?.value ?? 0) + state.pv - (old?.pv ?? 0)
      state.volume = (prev?.volume ?? 0) + volume - (old?.out.volume ?? 0)
      state.traded =
        (prev?.traded ?? 0) + Number(volume > 0) - Number(old?.out.volume > 0)
      if (!state.traded) state.value = state.volume = 0
      if (rows.length >= n - 1 && state.volume > 0)
        out.vwap = state.value / state.volume
    }
    if (p.combo) combined(rows, state, p.combo)
    if (p.stc) schaff(rows, state, p.stc)
    rows.push(state)
    if (rows.length > 600) rows.shift()
    return out
  }
}
export function spark(values) {
  const low = Math.min(...values),
    span = Math.max(...values) - low || 1
  return values
    .map((v, i) => i * 2 + ',' + (23 - (21 * (v - low)) / span).toFixed(1))
    .join(' ')
}
export function depth({ asks, bids }) {
  function levels(side) {
    let total = 0
    return side.slice(0, 5).map(([price, size]) => ({
      price: +price,
      size: +size,
      total: (total += +size),
    }))
  }
  const a = levels(asks),
    b = levels(bids)
  const max = Math.max(a.at(-1)?.total || 0, b.at(-1)?.total || 0) || 1
  for (const row of [...a, ...b]) row.width = (row.total / max) * 100
  return { asks: a.reverse(), bids: b }
}
