import test from 'node:test'
import assert from 'node:assert/strict'
import { Binance, decodeBinance } from '../market/binance.js'
import { Engine } from '../market/engine.js'
import { sources } from '../market/config.js'

test('combined Binance streams normalize spot and perpetual depth, executions and timestamps', () => {
  const asks = [['2', '3']],
    bids = [['1', '4']]
  for (const data of [
    { asks, bids },
    { a: asks, b: bids },
  ])
    assert.deepEqual(decodeBinance({ stream: 'ethusdt@depth5@100ms', data }), [
      'book',
      'ETHUSDT',
      { asks, bids },
    ])
  assert.deepEqual(
    decodeBinance({
      stream: 'btcusdt@aggTrade',
      data: { e: 'aggTrade', p: '10', q: '2', m: true, T: 123, a: 7 },
    }),
    [
      'trade',
      'BTCUSDT',
      [{ price: 10, size: 2, buy: false, ts: 123, id: '7' }],
    ],
  )
  assert.deepEqual(
    decodeBinance({
      stream: 'ethusdt@kline_1d',
      data: {
        e: 'kline',
        k: { t: 86400000, i: '1d', o: '10', h: '11', l: '9', c: '11', v: '12' },
      },
    }),
    [
      '1Dutc',
      'ETHUSDT',
      { time: 86400, open: 10, high: 11, low: 9, close: 11, volume: 12 },
    ],
  )
  assert.deepEqual(
    decodeBinance({
      stream: 'ethusdt@markPrice@1s',
      data: { e: 'markPriceUpdate', p: '15', r: '0.0001' },
    }),
    ['mark', 'ETHUSDT', { mark: 15, funding: 0.01 }],
  )
})
test('four distinct markets can share a symbol without opening sockets at registration', () => {
  const engine = new Engine(sources().map((s) => ({ ...s, lazy: true })))
  assert.equal(engine.instruments.size, 48)
  for (const id of [
    'BITGET:SPOT',
    'BITGET:PERP',
    'BINANCE:SPOT',
    'BINANCE:PERP',
  ]) {
    assert.equal(engine.instruments.get(id + ':BTCUSDT').feed, id)
    assert.equal(engine.feeds.get(id).control, undefined)
  }
})
test('Binance history uses the selected market, preserves updates on HTTP 451 and stops retrying', async (t) => {
  let emit
  const source = new Binance(true)
  source.connect = (cb) => {
    emit = cb
    return () => {}
  }
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(
      url,
      /fapi\.binance\.com\/fapi\/v1\/klines\?symbol=BTCUSDT&interval=1h/,
    )
    return new Response(null, { status: 451 })
  })
  const engine = new Engine([])
  const notice = new Promise((resolve) =>
    engine.once('notice', (...args) => resolve(args)),
  )
  engine.register({
    source,
    venue: 'BINANCE',
    market: 'PERP',
    products: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', precision: 1 }],
  })
  const bar = { time: 3600, open: 8, high: 12, low: 7, close: 10, volume: 25 }
  emit('1H', 'BTCUSDT', bar)
  assert.match((await notice)[2], /451/)
  assert.equal(engine.snapshot('BINANCE:PERP:BTCUSDT', '1H')[0].close, 10)
  emit('1H', 'BTCUSDT', { ...bar, close: 11 })
  assert.equal(engine.snapshot('BINANCE:PERP:BTCUSDT', '1H')[0].close, 11)
  await source.history('BTCUSDT', '5m')
  assert.equal(request.mock.callCount(), 1)
})
