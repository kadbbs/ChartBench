import test from 'node:test'
import assert from 'node:assert/strict'
import { Trading, closeFraction, estimates } from '../desktop/trading.js'

const market = { symbol: 'BTCUSDT', category: 'USDT-FUTURES' }
const spec = {
  quantityPrecision: '4',
  pricePrecision: '1',
  priceMultiplier: '0.1',
  quantityMultiplier: '0.0001',
  makerFeeRate: '0.0002',
  takerFeeRate: '0.0006',
}
const args = {
  id: 'p',
  mode: 'demo',
  field: 'price',
  price: '50100',
  previous: '50000',
  orderId: '123',
}
const close = {
  id: 'p',
  mode: 'demo',
  posSide: 'long',
  available: '0.0099',
  avgPrice: '50000',
  percent: 50,
}
function suite() {
  const posts = []
  const order = {
    ...market,
    qty: '0.01',
    cumExecQty: '0.003',
    orderId: '123',
    price: '50000',
    side: 'sell',
    orderType: 'limit',
    timeInForce: 'post_only',
  }
  const pos = {
    ...market,
    available: close.available,
    total: '0.01',
    avgPrice: '50000',
    posSide: 'long',
    holdMode: 'one_way_mode',
  }
  const protection = {
    ...market,
    orderId: '123',
    qty: '0.01',
    takeProfit: '53000',
    stopLoss: '49000',
    tpTriggerBy: 'market',
    tpOrderType: 'limit',
    tpLimitPrice: '52500',
    slOrderType: 'market',
    slTriggerBy: 'mark',
    type: 'tpsl',
  }
  const trading = new Trading(new Map([['p', market]]), async () => true)
  trading.account = {
    mode: 'demo',
    rules: async () => spec,
    pending: async () => [{ ...order }],
    guard: {
      strategies: async () => [{ ...protection }],
      positions: async () => [{ ...pos }],
    },
    call: async (method, path, data) => {
      posts.push({ method, path, data })
      if (path.endsWith('/modify-order')) order.price = data.price
      if (path.endsWith('/modify-strategy-order'))
        Object.assign(protection, data)
      return { orderId: '123' }
    },
  }
  return { trading, posts, order, pos, protection }
}
test('price-only native amend preserves partial fills and does not replace or auto-cancel', async () => {
  const { trading, posts } = suite()
  const promise = trading.run('amend', args)
  await assert.rejects(trading.run('amend', args), /处理中/)
  assert.equal((await promise).verified, true)
  assert.deepEqual(posts, [
    {
      method: 'POST',
      path: '/api/v3/trade/modify-order',
      data: {
        ...market,
        orderId: '123',
        price: '50100',
        autoCancel: 'no',
        pxAmendType: 'no',
      },
    },
  ])
  await assert.rejects(trading.run('amend', args), /原价/)
})
test('native amend refuses stale fills, invalid ticks and does not retry timeouts', async () => {
  const { trading, order, posts } = suite()
  await assert.rejects(trading.run('amend', { ...args, price: '1.01' }))
  trading.confirm = async () => {
    order.cumExecQty = '0.009'
    return true
  }
  await assert.rejects(trading.run('amend', args), /发生变化/)
  assert.equal(posts.length, 0)
  let count = 0
  trading.account.call = async () => {
    count++
    throw Error('timeout')
  }
  await assert.rejects(trading.run('amend', args), /timeout/)
  assert.equal(count, 1)
})
test('amending a stop retains the paired limit take profit and trigger type', async () => {
  const { trading, protection, posts } = suite()
  const modify = {
    ...args,
    previous: '49000',
    price: '49500',
    field: 'stopLoss',
  }
  await trading.run('amend', modify)
  assert.equal(posts[0].path, '/api/v3/trade/modify-strategy-order')
  assert.equal(posts[0].data.tpLimitPrice, '52500')
  assert.equal(posts[0].data.takeProfit, '53000')
  assert.equal(posts[0].data.slTriggerBy, 'mark')
  assert.equal(posts[0].data.stopLoss, '49500')
  trading.confirm = async () => {
    protection.qty = '0.001'
    return true
  }
  await assert.rejects(
    trading.run('amend', { ...args, field: 'takeProfit', previous: '53000' }),
    /发生变化/,
  )
  assert.equal(posts.length, 1)
})
test('quick close rounds down the available quantity and preserves direction', async () => {
  const { trading, pos, posts } = suite()
  assert.deepEqual(
    [25, 50, 75, 100].map((p) => closeFraction(pos, p, spec)),
    ['0.0024', '0.0049', '0.0074', '0.0099'],
  )
  await trading.run('quickClose', close)
  assert.equal(posts[0].data.qty, '0.0049')
  assert.equal(posts[0].data.reduceOnly, 'yes')
  assert.equal(posts[0].data.side, 'sell')
  assert.equal(posts[0].data.orderType, 'market')
  pos.holdMode = 'hedge_mode'
  pos.posSide = 'short'
  await trading.run('quickClose', { ...close, posSide: 'short' })
  assert.equal(posts[1].data.posSide, 'short')
  assert.equal(posts[1].data.side, 'buy')
})
test('changed position, declined request and invalid fractions never submit', async () => {
  const { trading, pos, posts } = suite()
  await assert.rejects(trading.run('quickClose', { ...close, percent: 110 }))
  trading.confirm = async () => false
  assert.equal((await trading.run('quickClose', close)).skipped, true)
  trading.confirm = async () => {
    pos.available = '0.003'
    return true
  }
  await assert.rejects(trading.run('quickClose', close), /仓位已变化/)
  assert.equal(posts.length, 0)
})
test('fee, gross pnl and risk/reward respect order force and direction', () => {
  const value = estimates(
    '50000',
    '0.01',
    spec,
    'sell',
    '48000',
    '51000',
    'join',
  )
  assert.match(value, /0.1000/)
  assert.match(value, /\+20.00/)
  assert.match(value, /-10.00/)
  assert.match(value, /2.00∶1/)
  assert.match(
    estimates('50000', '0.01', spec, 'buy', null, null, 'market'),
    /0.3000/,
  )
})

test('cancel refuses a partial fill or changed paired stop during confirmation', async () => {
  for (const action of ['cancel', 'cancelProtection']) {
    const { trading, posts, order, protection } = suite()
    trading.confirm = async () => {
      order.cumExecQty = '0.005'
      protection.stopLoss = '49100'
      return true
    }
    await assert.rejects(trading.run(action, args), /未提交撤单/)
    assert.equal(posts.length, 0)
  }
})
