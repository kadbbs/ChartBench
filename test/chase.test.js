import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Chase } from '../desktop/chase.js'

const market = { symbol: 'ETHUSDT', category: 'USDT-FUTURES' }
const input = {
  side: 'buy',
  reduce: true,
  positionMode: 'one',
  qty: '1',
  strategy: { seconds: 1, ticks: 1, interval: 250, cap: '0.5', taker: false },
}
function fixture(handler, changes = {}) {
  const orders = [],
    updates = []
  const account = {
    guard: {
      positions: async () => [
        { posSide: 'short', holdMode: 'one_way_mode', available: '1' },
      ],
    },
    rules: async () => ({
      pricePrecision: 1,
      priceMultiplier: '0.1',
      quantityPrecision: 4,
    }),
    async call(method, path, data) {
      const cancel = path.endsWith('/cancel-order')
      if (!cancel) orders.push(data)
      const order = orders.at(-1)
      const push = (
        orderStatus,
        cumExecQty = '0',
        cancelReason = 'normal_cancel',
      ) => task.update({ ...order, orderStatus, cumExecQty, cancelReason })
      handler({ task, order, cancel, push, n: orders.length, data })
      return { orderId: String(orders.length), clientOid: order.clientOid }
    },
  }
  const task = new Chase(
    account,
    market,
    { ...input, ...changes },
    (d) => updates.push(d),
    () => {
      task.ready()
      task.book('100', '100.1', Date.now())
      return () => {}
    },
  )
  return {
    task,
    orders,
    updates,
    run: () => task.run(async () => true, '模拟盘'),
  }
}
test('cancel fills and duplicate terminal pushes affect remaining quantity exactly once', async () => {
  const f = fixture(({ task, cancel, push, n, order }) => {
    if (cancel) {
      push('cancelled', '0.35')
      push('cancelled', '0.35')
    } else if (n === 1) {
      push('partially_filled', '0.2')
      task.book('100.1', '100.2', Date.now())
    } else push('filled', order.qty)
  })
  await f.run()
  assert.deepEqual(
    f.orders.map((o) => [o.price, o.qty]),
    [
      ['100', '1'],
      ['100.1', '0.65'],
    ],
  )
  assert.equal(f.updates.at(-1).filled, '1')
  assert.ok(f.updates.some((u) => u.filled === '0.2'))
  assert.notEqual(f.orders[0].clientOid, f.orders[1].clientOid)
})
test('only explicit close fallback converts confirmed remainder once', async () => {
  const f = fixture(
    ({ cancel, push, n }) => {
      if (cancel) push('cancelled', '0.4')
      else if (n === 2) push('filled', '0.6')
    },
    { strategy: { ...input.strategy, taker: true } },
  )
  await f.run()
  assert.deepEqual(
    f.orders.map((o) => [o.orderType, o.qty, o.reduceOnly]),
    [
      ['limit', '1', 'yes'],
      ['market', '0.6', 'yes'],
    ],
  )
  assert.equal(f.orders[1].timeInForce, undefined)
  assert.throws(() =>
    fixture(() => {}, {
      reduce: false,
      strategy: { ...input.strategy, taker: true },
    }),
  )
})
test('post-only rejection retries at new BBO; external cancellation stops', async () => {
  const f = fixture(({ task, push, n }) => {
    if (n === 1) {
      push('cancelled', '0', 'post_only_fill_cancel')
      task.book('99.9', '100', Date.now())
    } else push('cancelled')
  })
  await f.run()
  assert.deepEqual(
    f.orders.map((o) => [o.timeInForce, o.price]),
    [
      ['post_only', '100'],
      ['post_only', '99.9'],
    ],
  )
  assert.match(f.updates.at(-1).state, /外部撤单/)
})
for (const reason of ['断线', '手动停止', '超出追价上限']) {
  test(reason + ' prevents both fallback and replacement', async () => {
    const f = fixture(
      ({ task, cancel, push }) => {
        if (cancel) push('cancelled', '0.2')
        else if (reason === '超出追价上限') task.book('101', '102', Date.now())
        else task.stop(reason)
      },
      { strategy: { ...input.strategy, taker: true } },
    )
    await f.run()
    assert.equal(f.orders.length, 1)
    assert.equal(f.updates.at(-1).state, reason)
    assert.equal(f.updates.at(-1).filled, '0.2')
  })
}
test('unknown cancel terminal state blocks replacement and market', async () => {
  const f = fixture(
    ({ task, cancel }) => {
      if (!cancel) task.book('100.1', '100.2', Date.now())
    },
    { strategy: { ...input.strategy, taker: true } },
  )
  await assert.rejects(f.run(), /未确认/)
  assert.equal(f.orders.length, 1)
})
test('default close times out without taking, keeps queue inside tolerance', async () => {
  const f = fixture(
    ({ task, cancel, push }) => {
      if (cancel) push('cancelled')
      else task.book('100.1', '100.2', Date.now())
    },
    { strategy: { ...input.strategy, ticks: 2 } },
  )
  await f.run()
  assert.equal(f.orders.length, 1)
  assert.equal(f.updates.at(-1).state, '超时停止')
})

test('an ambiguous submission is never reissued, even with market enabled', async () => {
  const f = fixture(
    ({ cancel, push }) => {
      if (!cancel) throw Error('未知回执')
      push('cancelled', '0.1')
    },
    { strategy: { ...input.strategy, taker: true } },
  )
  await f.run()
  assert.equal(f.orders.length, 1)
  assert.equal(f.updates.at(-1).state, '未知回执')
})
test('declining native confirmation sends nothing', async () => {
  const f = fixture(() => {})
  await f.task.run(async () => false, '模拟盘')
  assert.equal(f.orders.length, 0)
})

test('chase freezes USDT conversion across price changes', async () => {
  const f = fixture(
    ({ task, cancel, push, n, order }) => {
      if (cancel) push('cancelled', '0.25')
      else if (n === 1) task.book('99.7', '99.8', Date.now())
      else push('filled', order.qty)
    },
    { sizeMode: 'quote', qty: '100.1', side: 'sell', reduce: false },
  )
  await f.run()
  assert.deepEqual(
    f.orders.map((x) => [x.price, x.qty]),
    [
      ['100.1', '1'],
      ['99.8', '0.75'],
    ],
  )
})
