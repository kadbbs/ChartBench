import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../market/engine.js'
import { Gateway } from '../gateway.js'
import { EventEmitter } from 'node:events'
import { acceptsFrame, points } from '../market/frames.js'
import { PointBars } from '../market/points.js'

test('point frames reject malformed or unsupported choices', () => {
  for (const bad of [
    'P0',
    'P-3',
    'P2.0',
    'P01',
    'PInfinity',
    'P1e8',
    'P1000001',
    null,
  ])
    assert.equal(points(bad), 0)
  assert.equal(points('P0.05'), 0.05)
  assert.ok(!acceptsFrame({ frames: [], channels: [], precision: 2 }, 'P50'))
})
test('point bars ignore elapsed time, keep wicks, split gaps and conserve volume', () => {
  const rows = new Map(),
    bars = new PointBars(50)
  const tick = (ts, price, id) =>
    bars.push({ ts, price, id, size: 1 }, (b) => rows.set(b.time, b))
  tick(1000, 1000, 1)
  tick(5000000, 1049, 2)
  tick(5000001, 951, 3)
  assert.equal(rows.size, 1)
  tick(5000002, 950, 4)
  assert.deepEqual([...rows.values()][0], {
    time: 1,
    open: 1000,
    high: 1049,
    low: 950,
    close: 950,
    volume: 4,
  })
  tick(5000002, 1070, 5)
  tick(5000002, 1070, 5)
  tick(2000, 777, 6)
  assert.deepEqual(
    [...rows.values()].map((b) => [b.open, b.close, b.volume]),
    [
      [1000, 950, 4],
      [950, 1000, 0],
      [1000, 1050, 0],
      [1050, 1070, 1],
    ],
  )
})
test('point subscriptions share trades, never request exchange candles, reset on reconnect', async () => {
  const controls = [],
    history = []
  let emit
  const engine = new Engine([
    {
      venue: 'TEST',
      market: 'SPOT',
      products: [{ base: 'A', quote: 'B', symbol: 'AB', precision: 2 }],
      source: {
        channels: ['trade'],
        connect(cb) {
          emit = cb
          return (...args) => controls.push(args)
        },
        async history(s, f) {
          history.push(f)
          return []
        },
      },
    },
  ])
  const id = 'TEST:SPOT:AB'
  const hub = new Gateway(engine)
  const messages = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send: (s) => messages.push(JSON.parse(s)),
  })
  hub.join(ws, id, 'P0.05', { barsOnly: true })
  const drop = engine.retain(id, 'P50')
  emit('trade', 'AB', [
    { ts: 1000, id: '10', price: 1.1, size: 1 },
    { ts: 1000, id: '9', price: 1, size: 2 },
  ])
  await Promise.resolve()
  assert.deepEqual(
    messages.at(-1).patch.map((x) => x.close),
    [1.05, 1.1, 1.1],
  )
  assert.equal(engine.snapshot(id, 'P50').length, 1)
  emit('resync')
  assert.equal(engine.snapshot(id, 'P50').length, 0)
  assert.ok(history.every((f) => f === '1H'))
  assert.equal(controls.filter((x) => x[1] === 'trade').length, 1)
  ws.emit('close')
  drop()
  engine.dispose()
})
