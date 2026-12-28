import { createInterface } from 'node:readline'

// Accept live ticks from a pipe, or replay an ordered file at input speed.
export class JsonLines {
  tickOnly = true
  constructor(input, intervals = ['1m', '5m', '1H']) {
    this.input = input
    this.intervals = intervals
  }
  connect(emit) {
    const active = new Set()
    const lines = createInterface({ input: this.input, crlfDelay: Infinity })
    let online = false
    lines.on('line', (line) => {
      let tick
      try {
        tick = JSON.parse(line)
      } catch {
        return
      }
      if (
        !active.has(tick?.symbol) ||
        !Number.isSafeInteger(tick.ts) ||
        !Number.isFinite(tick.price) ||
        !Number.isFinite(tick.size ?? 0) ||
        (tick.size ?? 0) < 0
      )
        return
      if (!online) {
        online = true
        emit('online', null, true)
      }
      emit('ticker', tick.symbol, {
        symbol: tick.symbol,
        price: tick.price,
        ts: tick.ts,
        size: tick.size ?? 0,
      })
    })
    lines.on('error', (err) => {
      console.warn('JSONL', err.message)
      lines.close()
    })
    lines.on('close', () => emit('online', null, false))
    return (symbol, kind, enabled) => {
      if (kind !== 'ticker') return
      if (enabled) active.add(symbol)
      else active.delete(symbol)
    }
  }
}
