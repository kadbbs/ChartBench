import { PassThrough } from 'node:stream'
import { JsonLines } from '../market/jsonl.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Series, depth } from '../market/indicators.js'
import { Gateway } from '../gateway.js'
import { Engine } from '../market/engine.js'
function bar(time, close = time) {
  return { time, close, open: time, high: time, low: time, volume: 1 }
}
test('MA and MACD revisions use only closed candles, including after eviction', () => {
  const series = new Series()
  let fast = 1,
    slow = 1,
    dea = 0
  for (let i = 1; i <= 1500; i++) {
    series.update(bar(i, i + 30))
    const out = series.update(bar(i))
    fast += (2 / 13) * (i - fast)
    slow += (2 / 27) * (i - slow)
    dea += 0.2 * (fast - slow - dea)
    assert.ok(Math.abs(out.macd - 2 * (fast - slow - dea)) < 1e-10)
    for (const n of [7, 25, 99])
      assert.equal(out['ma' + n], i < n ? undefined : i - (n - 1) / 2)
  }
  assert.equal(series.rows.length, 600)
  assert.equal(series.update(bar(5)), undefined)
})
test('depth totals accumulate from best price', () => {
  const d = depth({
    asks: [
      [3, 1],
      [4, 2],
    ],
    bids: [
      [2, 4],
      [1, 2],
    ],
  })
  assert.equal(d.asks[0].width, 50)
  assert.equal(d.asks[1].price, 3)
  assert.equal(d.bids[1].total, 6)
})
test('shared snapshot, push by microtask, resync and unsubscribe', async () => {
  const events = []
  let emit,
    loads = 0
  const source = {
    intervals: ['1H'],
    channels: ['book', 'trade'],
    connect(cb) {
      emit = cb
      return (...args) => events.push(args)
    },
    async history() {
      loads++
      return [bar(1)]
    },
    async tickers() {
      return []
    },
  }
  const h = new Gateway(
    new Engine([
      {
        source,
        venue: 'A',
        market: 'SPOT',
        products: [{ symbol: 'BTC', base: 'BTC', quote: 'USD', precision: 2 }],
      },
    ]),
  )
  const clients = [0, 1].map(() => {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      log: [],
      send(msg) {
        this.log.push(JSON.parse(msg))
      },
    })
    h.join(ws, 'A:SPOT:BTC', '1H')
    return ws
  })
  emit('1H', 'BTC', bar(2))
  await Promise.resolve()
  assert.equal(loads, 1)
  assert.equal(clients[0].log.at(-1).bars.length, 2)
  emit('1H', 'BTC', bar(2, 5))
  emit('1H', 'BTC', bar(2, 6))
  emit('1H', 'BTC', bar(3))
  await Promise.resolve()
  for (const c of clients)
    assert.deepEqual(
      c.log.at(-1).patch.map((x) => x.close),
      [6, 3],
    )
  assert.equal(events.filter((e) => e[1] === 'book').length, 1)
  emit('resync')
  emit('1H', 'BTC', bar(4))
  await Promise.resolve()
  assert.equal(loads, 2)
  assert.equal(clients[0].log.at(-1).bars.at(-1).time, 4)
  clients[0].emit('message', 'trades')
  assert.deepEqual(events.at(-1), ['BTC', 'trade', true])
  clients[1].emit('close')
  assert.deepEqual(events.at(-1), ['BTC', 'book', false])
  clients[0].emit('close')
  assert.deepEqual(events.at(-1), ['BTC', 'trade', false])
})

test('tick-only feeds isolate identical symbols, aggregate OHLCV and release once', () => {
  const engine = new Engine([])
  const instruments = [],
    bars = []
  engine.on('instrument', (i) => instruments.push(i))
  engine.on('bar', (id, f, b) => bars.push([id, f, b]))

  function add(venue) {
    let emit
    engine.register({
      venue,
      market: 'FX',
      products: [{ symbol: 'EURUSD', base: 'EUR', quote: 'USD', precision: 5 }],
      source: {
        tickOnly: true,
        intervals: ['1m', '1H'],
        connect(cb) {
          emit = cb
          return () => {}
        },
      },
    })
    return (ts, price, size = 1) =>
      emit('ticker', 'EURUSD', { ts, price, size })
  }
  const a = add('A'),
    b = add('B')
  assert.equal(instruments.length, 2)
  const stop = engine.retain('A:FX:EURUSD', '1m')
  a(60000, 10)
  b(61000, 100)
  a(61000, 12, 4)
  a(62000, 9)
  a(61000, 200)
  a(120000, 11)
  const minute = bars
    .filter(([id, f]) => id === 'A:FX:EURUSD' && f === '1m')
    .map((x) => x[2])
  assert.deepEqual(
    minute.map((r) => [r.time, r.open, r.high, r.low, r.close, r.volume]),
    [
      [60, 10, 10, 10, 10, 1],
      [60, 10, 12, 10, 12, 5],
      [60, 10, 12, 9, 9, 6],
      [120, 11, 11, 11, 11, 1],
    ],
  )
  assert.equal(engine.states.get('B:FX:EURUSD').quote.price, 100)
  assert.equal(bars.filter(([id]) => id === 'B:FX:EURUSD').length, 1)
  stop()
  stop()
  assert.equal(engine.group('A:FX:EURUSD', '1m').refs, 0)
  assert.throws(() => add('A'), /Duplicate feed/)
})

test('independent JSONL streams route status, quotes and bars through the gateway', async () => {
  const inputs = [new PassThrough(), new PassThrough()]
  const engine = new Engine(
    inputs.map((input, i) => ({
      source: new JsonLines(input, ['1m']),
      venue: 'FEED' + i,
      market: 'EQUITY',
      products: [{ symbol: 'ABC', base: 'ABC', quote: 'EUR', precision: 2 }],
    })),
  )
  const gateway = new Gateway(engine)
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    log: [],
    send(msg) {
      this.log.push(JSON.parse(msg))
    },
  })
  gateway.join(ws, 'FEED0:EQUITY:ABC', '1m')
  inputs[1].write('{"symbol":"ABC","ts":60001,"price":15}\n')
  await Promise.resolve()
  assert.equal(
    ws.log.some((m) => m.online || m.patch),
    false,
  )
  inputs[0].write('invalid\n{"symbol":"ABC","ts":60005,"price":20,"size":3}\n')
  await Promise.resolve()
  assert.equal(ws.log.find((m) => m.patch).patch[0].close, 20)
  assert.equal(ws.log.at(-1).quotes['FEED0:EQUITY:ABC'].price, 20)
  assert.equal(
    ws.log.some((m) => m.online),
    true,
  )
  ws.emit('close')
  inputs.forEach((input) => input.end())
  assert.equal(gateway.routes.size, 0)
})

test('secondary chart subscribers share a bar group without extra quote or order book subscriptions', async () => {
  const input = new PassThrough()
  const engine = new Engine([
    {
      source: new JsonLines(input, ['1m', '5m']),
      venue: 'TEST',
      market: 'EQUITY',
      products: [{ symbol: 'ABC', base: 'ABC', quote: 'USD', precision: 2 }],
    },
  ])
  const gateway = new Gateway(engine)
  const id = 'TEST:EQUITY:ABC'
  const connect = (frame, barsOnly) => {
    const client = Object.assign(new EventEmitter(), {
      readyState: 1,
      log: [],
      send(data) {
        this.log.push(JSON.parse(data))
      },
    })
    gateway.join(client, id, frame, { barsOnly })
    return client
  }
  const main = connect('1m', false),
    left = connect('5m', true),
    right = connect('5m', true)
  assert.equal(gateway.clients.size, 1)
  const group = engine.states.get(id).groups.get('5m')
  assert.equal(group.refs, 2)
  input.write('{"symbol":"ABC","ts":300100,"price":42,"size":2}\n')
  await Promise.resolve()
  assert.deepEqual(left.log, right.log)
  assert.equal(left.log.at(-1).patch[0].close, 42)
  assert.equal(
    left.log.some((d) => d.quotes || d.book),
    false,
  )
  left.emit('close')
  assert.equal(group.refs, 1)
  right.emit('close')
  main.emit('close')
  input.end()
  assert.equal(gateway.routes.size, 0)
})
