import { Engine } from '../market/engine.js'
import { Gateway } from '../gateway.js'
import { categories } from './trading.js'

export function marketHub(feeds, events) {
  const instruments = new Map(),
    markets = new Map(),
    gateways = new Map()
  for (const config of feeds) {
    const engine = new Engine([{ ...config, lazy: true }])
    const hub = new Gateway(engine)
    for (const kind of [
      'quote',
      'bar',
      'snapshot',
      'book',
      'trade',
      'status',
    ]) {
      engine.on(kind, (...args) => events.emit('market.' + kind, ...args))
    }
    for (const [id, item] of engine.instruments) {
      instruments.set(id, item)
      markets.set(id, {
        category: categories[config.market],
        symbol: item.symbol,
      })
      gateways.set(id, hub)
    }
  }
  return { instruments, markets, gateways }
}
