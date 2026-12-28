import { WebSocket, WebSocketServer } from 'ws'
import { once } from 'node:events'
import { Gateway } from '../gateway.js'
import { Engine } from '../market/engine.js'
const count = Number(process.argv[2] || 100)
const rounds = Number(process.argv[3] || 500)
let emit
const bar = { time: 1, open: 100, low: 99, high: 110, close: 101, volume: 23 }
const source = {
  intervals: ['1H'],
  channels: ['book', 'trade'],
  connect(cb) {
    emit = cb
    return () => {}
  },
  async history() {
    return [bar]
  },
  async tickers() {
    return []
  },
}
const hub = new Gateway(
  new Engine([
    {
      source,
      venue: 'A',
      market: 'SPOT',
      products: [{ symbol: 'BTC', base: 'BTC', quote: 'USD', precision: 2 }],
    },
  ]),
)
const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
server.on('connection', (ws) => hub.join(ws, 'A:SPOT:BTC', '1H'))
await once(server, 'listening')
const times = []
let received = 0,
  done
const clients = await Promise.all(
  Array.from(
    { length: count },
    () =>
      new Promise((resolve) => {
        const ws = new WebSocket('ws://127.0.0.1:' + server.address().port)
        ws.on('message', (buf) => {
          const d = JSON.parse(buf)
          if (d.bars) resolve(ws)
          if (d.patch && ++received === count) done()
        })
      }),
  ),
)
for (let i = 0; i < rounds + 30; i++) {
  received = 0
  const start = performance.now()
  await new Promise((resolve) => {
    done = resolve
    emit('1H', 'BTC', { ...bar, close: 100 + (i % 10) })
  })
  if (i >= 30) times.push(performance.now() - start)
}
times.sort((a, b) => a - b)
console.log({
  count,
  rounds,
  medianMs: times[Math.floor(rounds * 0.5)],
  p95Ms: times[Math.floor(rounds * 0.95)],
})
for (const c of clients) c.close()
server.close()
