// The previous closed candle is the seed for every revision of the open candle.
export class Series {
  rows = []
  update(bar) {
    const rows = this.rows
    if (bar.time < rows.at(-1)?.time) return
    if (bar.time === rows.at(-1)?.time) rows.pop()
    const prev = rows.at(-1)
    const ema = (key, n, x) =>
      prev ? prev[key] + (2 / (n + 1)) * (x - prev[key]) : x
    const close = bar.close
    const fast = ema('fast', 12, close),
      slow = ema('slow', 26, close)
    const dif = fast - slow,
      dea = ema('dea', 9, dif)
    const out = {
      ...bar,
      dif,
      dea,
      macd: 2 * (dif - dea),
      change: (close / bar.open - 1) * 100,
    }
    const state = { fast, slow, dea, time: bar.time, out }
    for (const n of [7, 25, 99]) {
      const sum = (prev?.[n] ?? 0) + close - (rows.at(-n)?.out.close ?? 0)
      state[n] = sum
      if (rows.length >= n - 1) out['ma' + n] = sum / n
    }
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
    return side
      .slice(0, 5)
      .map(([price, size]) => ({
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
