import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Series, depth } from '../market/indicators.js'
import { Hub } from '../market/hub.js'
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
  const h = new Hub(source, { BTC: 2 })
  const clients = [0, 1].map(() => {
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      log: [],
      send(msg) {
        this.log.push(JSON.parse(msg))
      },
    })
    h.join(ws, 'BTC', '1H')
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
