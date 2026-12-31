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

test('maker re-reads best price after confirmation and chart uses frozen price', async () => {
  const { trading, posts, pos } = suite()
  let ask = '50000.1'
  const submit = trading.account.call
  trading.account.call = async (method, path, data) =>
    method === 'GET'
      ? [
          {
            symbol: 'BTCUSDT',
            bid1Price: '49999',
            ask1Price: ask,
            ts: Date.now(),
          },
        ]
      : submit(method, path, data)
  trading.confirm = async () => {
    ask = '50001.2'
    return true
  }
  await trading.run('quickClose', { ...close, kind: 'maker' })
  assert.equal(posts[0].data.price, '50001.2')
  assert.equal(posts[0].data.timeInForce, 'post_only')
  assert.equal(posts[0].data.reduceOnly, 'yes')
  await trading.run('quickClose', { ...close, kind: 'chart', price: '51000' })
  assert.equal(posts[1].data.price, '51000')
  pos.positionId = 'new'
  await assert.rejects(
    trading.run('quickClose', {
      ...close,
      kind: 'chart',
      price: '51000',
      positionId: 'old',
    }),
    /已变化/,
  )
  assert.equal(posts.length, 2)
})
test('create a full position stop with reduce only, refuse crossed triggers and stale position', async () => {
  const { trading, posts, pos } = suite()
  pos.markPrice = '50300'
  trading.account.guard.strategies = async () => []
  const data = {
    ...args,
    anchor: { ...pos },
    field: 'stopLoss',
    price: '49500',
  }
  await trading.run('setGuard', data)
  assert.equal(posts[0].path, '/api/v3/trade/place-strategy-order')
  const body = posts[0].data
  assert.equal(body.side, 'sell')
  assert.equal(body.reduceOnly, 'yes')
  assert.equal(body.tpslMode, 'full')
  assert.equal(body.slTriggerBy, 'mark')
  assert.equal(body.stopLoss, '49500')
  assert.equal(body.slOrderType, 'market')
  assert.equal(body.qty, undefined)
  await assert.rejects(
    trading.run('setGuard', { ...data, price: '50300' }),
    /低于/,
  )
  trading.confirm = async () => {
    pos.total = '0.009'
    return true
  }
  await assert.rejects(trading.run('setGuard', data), /仓位已变化/)
  assert.equal(posts.length, 1)
})
test('paired stop retains limit target and partial or changed guards are never overwritten', async () => {
  const { trading, posts, pos, protection } = suite()
  pos.markPrice = '50500'
  const data = { ...args, anchor: { ...pos }, field: 'stopLoss', entry: true }
  await assert.rejects(trading.run('setGuard', data), /分批/)
  protection.tpslMode = 'full'
  protection.qty = '0'
  await trading.run('setGuard', data)
  assert.equal(posts[0].data.stopLoss, '50000')
  assert.equal(posts[0].data.tpLimitPrice, '52500')
  assert.equal(posts[0].data.takeProfit, '53000')
  assert.equal(posts[0].data.tpTriggerBy, 'market')
  trading.confirm = async () => {
    protection.takeProfit = '52000'
    return true
  }
  await assert.rejects(
    trading.run('setGuard', { ...data, entry: false, price: '49900' }),
    /保护单已变化/,
  )
  assert.equal(posts.length, 1)
})
test('hedge short protection buys to close and rechecks mark before submitting', async () => {
  const { trading, posts, pos } = suite()
  Object.assign(pos, {
    markPrice: '50010',
    posSide: 'short',
    holdMode: 'hedge_mode',
  })
  trading.account.guard.strategies = async () => []
  const data = {
    ...args,
    anchor: { ...pos },
    field: 'takeProfit',
    price: '49800',
  }
  await trading.run('setGuard', data)
  assert.equal(posts[0].data.posSide, 'short')
  assert.equal(posts[0].data.side, 'buy')
  assert.equal(posts[0].data.reduceOnly, undefined)
  trading.confirm = async () => {
    pos.markPrice = '49799'
    return true
  }
  await assert.rejects(trading.run('setGuard', data), /低于/)
  assert.equal(posts.length, 1)
})

test('chart protection confirms before any network read and cancel does no I/O', async () => {
  for (const action of ['amend', 'setGuard']) {
    const { trading, protection, pos, posts } = suite()
    protection.tpslMode = 'full'
    protection.slTriggerBy = 'mark'
    pos.markPrice = '50100'
    const a = trading.account
    a.guard.views = new Map([
      [
        market.symbol,
        { positions: [{ ...pos }], strategies: [{ ...protection }] },
      ],
    ])
    const reads = []
    for (const [owner, key] of [
      [a, 'rules'],
      [a.guard, 'positions'],
      [a.guard, 'strategies'],
    ]) {
      const read = owner[key]
      owner[key] = (...params) => {
        reads.push(key)
        return read(...params)
      }
    }
    const input = {
      ...args,
      anchor: { ...pos },
      field: 'stopLoss',
      previous: '49000',
      price: '49500',
    }
    let dialogs = 0
    trading.confirm = async () => {
      dialogs++
      return false
    }
    const cancelled = trading.run(action, input)
    assert.equal(dialogs, 1)
    assert.equal((await cancelled).skipped, true)
    assert.deepEqual(reads, [])
    trading.confirm = async () => {
      assert.equal(reads.length, 0)
      protection.takeProfit = '54000'
      return true
    }
    await assert.rejects(trading.run(action, input), /变化/)
    assert.ok(reads.includes('strategies') && reads.includes('rules'))
    if (action === 'setGuard') assert.ok(reads.includes('positions'))
    assert.equal(posts.length, 0)
  }
})
