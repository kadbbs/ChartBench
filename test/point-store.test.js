import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../market/engine.js'
import { Gateway } from '../gateway.js'
import { PointStore } from '../market/point-store.js'

test('Web point candles keep accumulating without viewers and survive reconnect and disk restore', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dir = await mkdtemp(join(tmpdir(), 'pulse-points-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const id = 'TEST:SPOT:ABC'
  async function boot() {
    let emit
    const controls = []
    const engine = new Engine([
      {
        venue: 'TEST',
        market: 'SPOT',
        lazy: true,
        products: [{ base: 'A', quote: 'BC', symbol: 'ABC', precision: 2 }],
        source: {
          channels: ['trade'],
          connect(fn) {
            emit = fn
            return (...args) => controls.push(args)
          },
        },
      },
    ])
    const hub = new Gateway(engine)
    const store = new PointStore(new Map([[id, hub]]), dir, 1)
    await store.restore()
    return {
      engine,
      hub,
      store,
      controls,
      trade: (ts, price) =>
        emit('trade', 'ABC', [{ ts, id: String(ts), price, size: 1 }]),
      resync: () => emit('resync'),
    }
  }
  const first = await boot()
  assert.equal(first.controls.length, 0)
  assert.ok(first.store.ensure(id, 'P50'))
  const ws = Object.assign(new EventEmitter(), { readyState: 1, send() {} })
  first.hub.join(ws, id, 'P50', { barsOnly: true })
  first.trade(1, 1000)
  ws.emit('close')
  t.mock.timers.tick(3600000)
  assert.equal(first.hub.routes.size, 0)
  for (let i = 1; i <= 650; i++) first.trade(i + 1, 1000 + 50 * i)
  first.resync()
  first.trade(652, 33520)
  const before = first.engine.snapshot(id, 'P50')
  assert.equal(before.length, 600)
  assert.equal(before.at(-1).open, 33500)
  assert.equal(before.at(-1).close, 33520)
  assert.equal(first.store.ensure(id, 'P10'), false)
  assert.ok(first.store.ensure(id, 'P50'))
  assert.deepEqual(
    first.controls.filter((x) => x[1] === 'trade'),
    [['ABC', 'trade', true]],
  )
  await first.store.flush()
  first.engine.dispose()
  const next = await boot()
  const restored = next.engine.snapshot(id, 'P50')
  assert.deepEqual(
    restored.map((b) => b.close),
    before.map((b) => b.close),
  )
  next.trade(652, 33520)
  next.trade(653, 33550)
  const bars = next.engine.snapshot(id, 'P50')
  assert.equal(bars.length, 600)
  assert.equal(bars.at(-2).volume, 2)
  assert.equal(bars.at(-1).open, 33550)
  next.engine.dispose()
})
