import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Series } from '../market/indicators.js'
import { profile } from '../market/studies.js'
import { Gateway } from '../gateway.js'
const opts = {
  ema: [3],
  boll: [3, 2],
  vwap: [3],
  kdj: [3, 3, 3],
  atr: [3],
  rsi: [2],
  ma7: [3],
  macd: [2, 4, 2],
}
const bar = (time, close, volume = 1) => ({
  time,
  close,
  volume,
  open: close,
  high: close,
  low: close,
})
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + ' vs ' + y)
test('custom studies agree with reference values and use closed state on revision', () => {
  const s = new Series(opts)
  s.update(bar(1, 1))
  s.update(bar(2, 3, 2))
  s.update(bar(3, 90))
  const b = s.update(bar(3, 2, 3))
  near(b.ma7, 2)
  near(b.ema, 2)
  near(b.atr, 1)
  near(b.rsi, 200 / 3)
  near(b.mid, 2)
  near(b.upper, 2 + 2 * Math.sqrt(2 / 3))
  near(b.lower, 2 - 2 * Math.sqrt(2 / 3))
  near(b.vwap, 13 / 6)
  for (const k of ['k', 'd', 'j']) near(b[k], 50)
  const c = s.update(bar(4, 4, 0))
  near(c.k, 200 / 3)
  near(c.d, 500 / 9)
  near(c.j, 800 / 9)
  near(c.vwap, 12 / 5)
  const clean = new Series(opts)
  for (const row of [bar(1, 1), bar(2, 3, 2), bar(3, 2, 3), bar(4, 4, 0)])
    clean.update(row)
  assert.deepEqual(clean.rows, s.rows)
})
test('flat prices, zero volume, warmup, and bounded profile inputs', () => {
  const s = new Series(opts)
  assert.equal(s.update(bar(1, 1)).upper, undefined)
  for (let i = 2; i < 605; i++) s.update(bar(i, 1, 0))
  const x = s.rows.at(-1).out
  assert.equal(x.rsi, 50)
  assert.equal(x.atr, 0)
  assert.equal(x.j, 50)
  assert.equal(x.vwap, undefined)
  assert.equal(profile({ ma7: [7], vol: [] }), '')
  assert.deepEqual(
    JSON.parse(profile({ ema: [999999], boll: [-1, 1.5], evil: [10] })),
    { ema: [20], boll: [20, 1.5] },
  )
})
test('identical study profiles share updates, different periods are isolated, profiles released on close', async () => {
  const history = [{ ...bar(1, 2), ma7: 2 }, bar(2, 4)]
  const engine = Object.assign(new EventEmitter(), {
    instruments: new Map([['BTC', { frames: ['1m'], channels: [] }]]),
    activate() {},
    isOnline: () => true,
    retain: () => () => {},
    snapshot: () => history,
  })
  const gw = new Gateway(engine)
  function open(n) {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      send(s) {
        this.last = JSON.parse(s)
      },
    })
    gw.join(ws, 'BTC', '1m', {
      barsOnly: true,
      studies: { ema: [n], ma7: [20] },
    })
    return ws
  }
  const a = open(3),
    b = open(3),
    c = open(7)
  const groups = gw.routes.get('BTC:1m').groups
  assert.equal(groups.size, 2)
  near(a.last.bars[1].ema, 3)
  assert.equal(a.last.bars[0].ma7, undefined)
  engine.emit('bar', 'BTC', '1m', bar(3, 7))
  await Promise.resolve()
  near(a.last.patch[0].ema, 5)
  near(c.last.patch[0].ema, 3.625)
  assert.deepEqual(a.last, b.last)
  a.emit('message', '{"studies":{}}')
  assert.equal(a.last.bars[1].ema, undefined)
  engine.emit('snapshot', 'BTC', '1m', history)
  near(b.last.bars[1].ema, 3)
  b.emit('close')
  c.emit('close')
  assert.equal(groups.size, 0)
  a.emit('close')
  assert.equal(gw.routes.size, 0)
})
