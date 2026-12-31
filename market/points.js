// Fixed net movement from open. Wicks preserve excursions before a reversal.
export class PointBars {
  constructor(step) {
    this.step = step
    this.ids = new Set()
    this.last = 0
  }
  push(tick, emit) {
    const { ts, price, size = 0, id } = tick
    if (
      !Number.isSafeInteger(ts) ||
      ts < this.last ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(size) ||
      size < 0
    )
      return
    if (id != null) {
      if (this.ids.has(id)) return
      this.ids.add(id)
      if (this.ids.size > 2048) this.ids.delete(this.ids.values().next().value)
    }
    this.last = ts
    const start = (open) => ({
      time: Math.max(ts / 1000, (this.bar?.time ?? 0) + 0.000001),
      open,
      high: open,
      low: open,
      close: open,
      volume: 0,
    })
    this.bar ??= start(price)
    const update = (close, volume) => {
      const b = this.bar
      b.high = Math.max(b.high, close)
      b.low = Math.min(b.low, close)
      b.close = close
      b.volume += volume
      emit({ ...b })
    }
    const step = this.step
    const delta = price - this.bar.open
    const eps = Number.EPSILON * Math.max(price, this.bar.open) * 4
    const count = Math.floor((Math.abs(delta) + eps) / step)
    // Bound a bad tick or an extreme gap to the retained history.
    const anchor = this.bar.open
    const at = (i) => Number((anchor + Math.sign(delta) * i * step).toFixed(12))
    if (count > 600) this.bar = start(at(count - 600))
    for (let i = Math.min(count, 600); i > 0; i--) {
      const next = at(count - i + 1)
      const exact = i === 1 && Math.abs(next - price) <= eps
      update(next, exact ? size : 0)
      this.bar = start(next)
      if (exact) {
        emit({ ...this.bar })
        return
      }
    }
    update(price, size)
  }
}
