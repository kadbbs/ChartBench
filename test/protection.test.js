import test from 'node:test'
import assert from 'node:assert/strict'
import { Protection, protectionPlan, atr14 } from '../core/protection.js'
import { checkIntent, orderDraft } from '../core/trading.js'
import { Chase } from '../core/chase.js'

const market = { category: 'USDT-FUTURES', symbol: 'BTCUSDT' }
const spec = {
  quantityPrecision: 4,
  quantityMultiplier: '0.0001',
  minOrderQty: '0.0001',
  pricePrecision: 1,
  priceMultiplier: '0.1',
}
const sl = { mode: 'market', trigger: 'mark', unit: 'percent', value: '0.5' }
const tp = { mode: 'maker', share: 100, unit: 'risk', value: '2' }
const input = {
  orderType: 'limit',
  side: 'buy',
  price: '50000',
  qty: '0.01',
  positionMode: 'hedge',
  reduce: false,
  protection: { sl, tp },
}
const plan = (changes = {}) =>
  protectionPlan(
    market,
    { ...input, ...changes },
    spec,
    input.price,
    () => '125',
  )
function fixture(changes = {}) {
  const requests = [],
    events = []
  const a = {
    pending: async () => [],
    rules: async () => spec,
    async call(method, path, body) {
      if (path.endsWith('/account/settings')) return { holdMode: 'hedge_mode' }
      if (method === 'GET')
        return path.includes('current-position')
          ? { list: a.positions || [] }
          : a.strategies || []
      requests.push({ path, body })
      if (a.reject) throw Error('模拟未知回执')
      return { orderId: String(requests.length) }
    },
  }
  let sink
  const guard = new Protection(
    a,
    (d) => events.push(d),
    () => '125',
    () => {},
    (_account, _symbol, s) => {
      sink = s
      s.ready()
      return () => {}
    },
  )
  a.guard = guard
  const p = plan(changes)
  const order = orderDraft(market, p.input, spec)
  const fill = (cumExecQty, status = 'partially_filled') => {
    a.positions = [
      {
        ...market,
        total: cumExecQty,
        available: cumExecQty,
        posSide: p.input.side === 'buy' ? 'long' : 'short',
      },
    ]
    guard.event({ ...order, cumExecQty, orderStatus: status })
    return p.queue
  }
  return { guard, p, a, order, requests, events, fill, sink }
}
test('position lists accept both envelopes and explicit empty arrays', async () => {
  const { guard, a } = fixture()
  const row = { ...market, total: '1' }
  for (const rows of [[], [row]]) {
    for (const data of [rows, { list: rows }]) {
      a.call = async (method, path, query) => {
        assert.equal(method, 'GET')
        assert.equal(path, '/api/v3/position/current-position')
        assert.deepEqual(query, market)
        return data
      }
      assert.deepEqual(await guard.positions(market), rows)
    }
  }
  guard.close()
})
test('missing symbol list verifies category and preserves opposite-side checks', async () => {
  const { guard, a } = fixture()
  const rows = [{ ...market, symbol: 'ETHUSDT', total: '1' }]
  const queries = []
  a.call = async (method, path, query) => {
    queries.push(query)
    return query.symbol ? { list: null } : { list: rows }
  }
  assert.deepEqual(await guard.positions(market), [])
  assert.deepEqual(queries, [market, { category: market.category }])
  rows.push({ ...market, total: '1', holdMode: 'one_way_mode', posSide: 'short' })
  await assert.rejects(
    checkIntent(a, market, { ...input, positionMode: 'one' }),
    /已有反向仓位/,
  )
  guard.close()
})
test('invalid positions never imply flat, API errors are not retried', async () => {
  const { guard, a } = fixture()
  for (const data of [null, {}, { list: null }, [null], [{}]]) {
    a.call = async () => data
    await assert.rejects(guard.positions(market), /未能读取持仓/)
  }
  let calls = 0
  a.call = async () => {
    calls++
    throw Error('Bitget 40014')
  }
  await assert.rejects(guard.positions(market), /40014/)
  assert.equal(calls, 1)
  guard.close()
})
test('native trigger legs for short, including mark price and explicit execution price', () => {
  const p = plan({
    side: 'sell',
    protection: {
      sl,
      tp: {
        mode: 'limit',
        trigger: 'market',
        limit: '49490',
        unit: 'risk',
        value: '2',
      },
    },
  })
  assert.deepEqual(p.preset, {
    stopLoss: '50250',
    slTriggerBy: 'mark',
    slOrderType: 'market',
    takeProfit: '49500',
    tpTriggerBy: 'market',
    tpOrderType: 'limit',
    tpLimitPrice: '49490',
  })
  assert.equal(p.levels.length, 0)
  assert.match(p.detail, /49500/)
})
test('distance, amount, ATR and tick rounding use a fixed confirmation anchor', () => {
  for (const [unit, value, expected] of [
    ['distance', '12.36', '50012.4'],
    ['amount', '3', '50300'],
    ['atr', '2', '50250'],
    ['price', '50500', '50500'],
  ])
    assert.equal(
      plan({ protection: { tp: { ...tp, unit, value } } }).levels[0].price,
      expected,
    )
  const rows = Array.from({ length: 16 }, () => ({
    out: { high: 102, low: 99, close: 100 },
  }))
  rows.at(-1).out.high = 900
  assert.equal(+atr14(rows), 3)
  assert.throws(() => atr14([]))
})
test('reject wrong direction, excessive allocation, invalid scope and unsized orders', () => {
  assert.throws(() => plan({ reduce: true }))
  assert.throws(() => plan({ protection: { tp } }))
  assert.throws(() =>
    plan({ protection: { sl: { ...sl, unit: 'price', value: '51000' } } }),
  )
  assert.throws(() =>
    plan({
      protection: {
        sl,
        tp: { ...tp, extra: [{ ...tp, value: '3', share: 1 }] },
      },
    }),
  )
  assert.throws(() =>
    plan({ qty: '0.0001', protection: { sl, tp: { ...tp, share: 10 } } }),
  )
})
test('duplicate partial fills and delayed messages never double the maker targets', async () => {
  const { p, guard, order, requests, fill } = fixture({
    protection: {
      sl,
      tp: { ...tp, share: 40, extra: [{ ...tp, value: '3', share: 60 }] },
    },
  })
  guard.arm(p, order)
  assert.equal(order.stopLoss, '49750')
  assert.equal(order.takeProfit, undefined)
  await fill('0.005')
  await fill('0.005')
  await fill('0.003')
  await fill('0.01', 'filled')
  await fill('0.01', 'filled')
  assert.deepEqual(
    requests.map((x) => x.body.qty),
    ['0.002', '0.003', '0.002', '0.003'],
  )
  for (const { body } of requests) {
    assert.equal(body.side, 'sell')
    assert.equal(body.posSide, 'long')
    assert.equal(body.timeInForce, 'post_only')
    assert.equal(body.stopLoss, undefined)
  }
  guard.close()
})
test('one-way exits are reduce-only. Flat position cleans up only this plan', async () => {
  const { p, guard, order, requests, fill } = fixture({ positionMode: 'one' })
  guard.arm(p, order)
  await fill('0.005')
  assert.equal(requests[0].body.reduceOnly, 'yes')
  guard.event(
    { symbol: market.symbol, size: '0', posSide: 'short' },
    'position',
  )
  assert.equal(requests.length, 1)
  guard.event({ symbol: market.symbol, size: '0', posSide: 'long' }, 'position')
  await new Promise(setImmediate)
  assert.deepEqual(
    requests.slice(1).map((x) => x.body.clientOid),
    [order.clientOid, requests[0].body.clientOid],
  )
  await fill('0.01', 'filled')
  assert.equal(requests.length, 3)
  guard.close()
})
test('trailing activation and callback percentage go to exchange only on fill', async () => {
  const { p, guard, order, requests, fill } = fixture({
    side: 'sell',
    protection: {
      sl,
      tp: { ...tp, mode: 'trailing', trigger: 'mark', trail: '0.5' },
    },
  })
  guard.arm(p, order)
  await fill('0.01', 'filled')
  assert.equal(requests[0].path, '/api/v3/trade/place-strategy-order')
  const t = requests[0].body
  assert.equal(t.posSide, 'short')
  assert.equal(t.side, 'buy')
  assert.deepEqual(t.trailingStopParams, [
    {
      activationType: 'mark',
      activationPrice: '49500',
      trailType: 'ratio',
      trailVariance: '0.5',
      preOrderType: 'market',
    },
  ])
  guard.close()
})
test('existing positions or existing strategy orders block protected entries', async () => {
  const { a, p, guard } = fixture()
  a.positions = [{ ...market, total: '1' }]
  await assert.rejects(guard.checkStart(p))
  a.positions = []
  a.strategies = [{ ...market, orderId: 'existing' }]
  await assert.rejects(guard.checkStart(p))
  guard.close()
})
test('loss of stream or ambiguous order acknowledgement halts future targets', async () => {
  for (const disconnect of [true, false]) {
    const { guard, sink, order, p, fill, requests, a } = fixture()
    guard.arm(p, order)
    if (disconnect) sink.stop()
    else a.reject = true
    await fill('0.005')
    await fill('0.01', 'filled')
    assert.equal(requests.length, disconnect ? 0 : 1)
    assert.equal(p.halted, true)
    guard.close()
  }
})
test('chase carries the frozen native preset on replacements and guards crossed levels', async () => {
  const { a, guard, p, order } = fixture()
  assert.throws(() => guard.arm(p, { ...order, price: '50500' }))
  const sent = []
  const orig = a.call.bind(a)
  const task = new Chase(
    a,
    market,
    {
      ...input,
      orderType: 'chase',
      protection: { sl },
      strategy: { seconds: 2, interval: 250, ticks: 1, cap: '1', taker: false },
    },
    () => {},
    () => {
      task.ready()
      task.book('50000', '50000.1', Date.now())
      return () => {}
    },
  )
  a.call = async (method, path, data) => {
    if (method === 'GET') return orig(method, path, data)
    sent.push(data)
    task.update({
      ...data,
      cumExecQty: sent.length === 1 ? '0' : data.qty,
      orderStatus: sent.length === 1 ? 'cancelled' : 'filled',
      cancelReason: 'post_only_fill_cancel',
    })
    task.book('50001', '50001.1', Date.now())
    return { orderId: 'test' }
  }
  await task.run(async () => true, '模拟盘')
  assert.deepEqual(
    sent.map((x) => [x.price, x.stopLoss]),
    [
      ['50000', '49750'],
      ['50001', '49750'],
    ],
  )
  guard.close()
})

test('missing or undersized exchange stop triggers a warning until reconciled', async () => {
  const { guard, p, order, fill, a } = fixture()
  guard.arm(p, order)
  await fill('0.005')
  const detail = { positions: a.positions, strategies: [] }
  assert.match(guard.audit(market, detail), /止损/)
  detail.strategies = [
    { ...p.preset, qty: '0.003', posSide: 'long', side: 'sell' },
  ]
  assert.match(guard.audit(market, detail), /止损/)
  detail.strategies[0].qty = '0.005'
  assert.equal(guard.audit(market, detail), undefined)
  guard.close()
})

test('conditional close waits for executable bid and checks position identity before starting', async () => {
  for (const changed of [false, true]) {
    const { a, guard } = fixture()
    a.positions = [
      {
        ...market,
        holdMode: 'hedge_mode',
        posSide: 'long',
        createdTime: '123',
        avgPrice: '49000',
        available: '0.01',
        total: '0.01',
      },
    ]
    let placed
    const orig = a.call.bind(a)
    a.call = async (method, path, data) => {
      if (method === 'GET') return orig(method, path, data)
      placed = data
      task.update({ ...data, cumExecQty: data.qty, orderStatus: 'filled' })
      return { orderId: 'x' }
    }
    const task = new Chase(
      a,
      market,
      {
        ...input,
        protection: null,
        side: 'sell',
        reduce: true,
        activation: '50100',
        strategy: {
          seconds: 2,
          interval: 250,
          ticks: 1,
          cap: '0.1',
          taker: false,
        },
      },
      (d) => {
        if (!d.activation) return
        assert.equal(placed, undefined)
        if (changed) a.positions = [{ ...a.positions[0], createdTime: '456' }]
        queueMicrotask(() => task.book('50100', '50100.1', Date.now()))
      },
      () => {
        task.ready()
        task.book('50099.9', '50100', Date.now())
        return () => {}
      },
    )
    const result = task.run(async () => true, '模拟盘')
    if (changed) {
      await assert.rejects(result, /已变化/)
      assert.equal(placed, undefined)
    } else {
      await result
      assert.equal(placed.price, '50100.1')
      assert.equal(placed.posSide, 'long')
    }
    guard.close()
  }
})

test('private reconnect reconciles display state without resuming stopped plans', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = [],
    streams = []
  let closed = 0
  const guard = new Protection(
    {},
    (d) => events.push(d),
    null,
    () => {},
    (_, __, sink) => {
      streams.push(sink)
      sink.ready()
      return () => {
        closed++
      }
    },
  )
  const p = plan()
  guard.plans.add(p)
  streams[0].stop()
  streams[0].stop()
  assert.equal(guard.online, false)
  t.mock.timers.tick(1500)
  assert.equal(streams.length, 2)
  assert.equal(closed, 1)
  assert.equal(guard.online, true)
  assert.equal(p.halted, true)
  assert.deepEqual(events.at(-1), { refresh: true, online: true })
  streams[1].stop()
  guard.close()
  t.mock.timers.tick(30000)
  assert.equal(streams.length, 2)
})
