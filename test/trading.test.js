import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  BitgetAccount,
  checkIntent,
  openingSize,
  Trading,
  orderDraft,
  describe,
} from '../desktop/trading.js'

const spot = { category: 'SPOT', symbol: 'BTCUSDT' }
const perp = { ...spot, category: 'USDT-FUTURES' }
const rule = {
  status: 'online',
  pricePrecision: '2',
  quantityPrecision: '4',
  quotePrecision: '2',
  minOrderAmount: '5',
  minOrderQty: '0.0001',
  quantityMultiplier: '0.0001',
  priceMultiplier: '0.05',
  maxOrderQty: '1',
}
const limit = {
  side: 'buy',
  qty: '0.0001',
  orderType: 'limit',
  price: '50000.00',
}
const keys = {
  key: 'fake-key',
  secret: 'not-a-real-secret',
  passphrase: 'fixture',
  mode: 'demo',
}
const result = (data) => new Response(JSON.stringify({ code: '00000', data }))

test('exact decimal amounts, steps and market buy units', () => {
  const d = orderDraft(spot, limit, rule)
  assert.match(describe(d), /名义金额 5 USDT/)
  assert.match(d.clientOid, /^[a-f0-9]{32}$/)
  assert.throws(
    () => orderDraft(spot, { ...limit, price: '49999.95' }, rule),
    /最小委托/,
  )
  assert.throws(
    () => orderDraft(spot, { ...limit, price: '50000.01' }, rule),
    /整数倍/,
  )
  for (const qty of ['-1', '0', 'NaN', '1e-4', '1.0001', '0.00001', ' 1'])
    assert.throws(() => orderDraft(spot, { ...limit, qty }, rule))
  const market = orderDraft(
    spot,
    { orderType: 'market', side: 'buy', qty: '5.25' },
    rule,
  )
  assert.match(describe(market), /5.25 USDT/)
  assert.ok(
    !('price' in market || 'timeInForce' in market || 'reduceOnly' in market),
  )
  assert.match(
    describe(
      orderDraft(spot, { orderType: 'market', side: 'sell', qty: '0.5' }, rule),
    ),
    /0.5 BTC/,
  )
})
test('perpetual hedge open and close directions and one-way reduce only', () => {
  for (const [side, reduce, expected] of [
    ['buy', false, 'long'],
    ['buy', true, 'short'],
    ['sell', true, 'long'],
    ['sell', false, 'short'],
  ]) {
    const d = orderDraft(
      perp,
      { ...limit, side, positionMode: 'hedge', reduce },
      rule,
    )
    assert.equal(d.posSide, expected)
    assert.ok(!('reduceOnly' in d))
  }
  const d = orderDraft(
    perp,
    { ...limit, positionMode: 'one', reduce: true },
    rule,
  )
  assert.equal(d.reduceOnly, 'yes')
  assert.ok(!('posSide' in d))
  assert.throws(() => orderDraft(perp, limit, rule))
})
test('HMAC covers the exact request path, query and body. Demo headers never leak to live', async () => {
  for (const mode of ['demo', 'live']) {
    const a = new BitgetAccount(
      { ...keys, mode },
      async (url, { method, body, headers }) => {
        const signed =
          headers['ACCESS-TIMESTAMP'] +
          method +
          url.slice('https://api.bitget.com'.length) +
          (body || '')
        assert.equal(
          headers['ACCESS-SIGN'],
          createHmac('sha256', keys.secret).update(signed).digest('base64'),
        )
        assert.equal(headers.paptrading, mode === 'demo' ? '1' : undefined)
        if (method === 'GET')
          assert.ok(url.endsWith('?category=SPOT&symbol=BTCUSDT'))
        return result({ list: [] })
      },
    )
    await a.pending(spot)
    await a.call('POST', '/api/v3/trade/place-order', limit)
  }
})
test('confirmation is mandatory, requests serialized, unknown order outcomes never retried', async () => {
  const requests = []
  const account = new BitgetAccount(keys, async (url, options) => {
    if (url.includes('unfilled-orders'))
      return result({ list: [{ ...spot, ...limit, orderId: '123' }] })
    if (url.includes('instruments')) return result([{ ...spot, ...rule }])
    requests.push([url, options])
    if (url.includes('cancel-order')) return result({})
    if (url.includes('order-info'))
      return result({ ...spot, orderStatus: 'filled' })
    throw Error('timeout')
  })
  let approved = false
  const t = new Trading(
    new Map([['btc', spot]]),
    async () => approved,
    () => account,
  )
  const args = { ...limit, id: 'btc', mode: 'demo' }
  await assert.rejects(t.run('place', args))
  await t.run('connect', { ...args, keys })
  await assert.rejects(t.run('place', { ...args, mode: 'live' }))
  assert.equal((await t.run('place', args)).skipped, true)
  assert.equal(requests.length, 0)
  approved = true
  const first = t.run('place', args)
  await assert.rejects(t.run('place', args), /处理中/)
  const receipt = await first
  assert.match(receipt.error, /结果未知/)
  assert.equal(requests.length, 1)
  assert.equal(JSON.parse(requests[0][1].body).clientOid, receipt.clientOid)
  assert.equal(
    (await t.run('lookup', { ...args, clientOid: receipt.clientOid })).status,
    'filled',
  )
  await assert.rejects(t.run('cancel', { ...args, orderId: '000' }))
  await t.run('cancel', { ...args, orderId: '123' })
  assert.deepEqual(JSON.parse(requests.at(-1)[1].body), {
    category: 'SPOT',
    orderId: '123',
  })
  await t.run('disconnect')
  await assert.rejects(t.run('pending', args))
})
test('one-way entry and exit respect net direction, available quantity and account mode', async () => {
  const input = {
    ...limit,
    positionMode: 'one',
    reduce: false,
    side: 'sell',
    qty: '0.01',
  }
  let rows = []
  const account = {
    guard: { positions: async () => rows },
    call: async () => ({ holdMode: 'one_way_mode' }),
  }
  await checkIntent(account, perp, input)
  const short = orderDraft(perp, input, rule)
  assert.equal(short.reduceOnly, 'no')
  assert.equal(short.posSide, undefined)
  assert.match(describe(short), /开空/)
  rows = [{ holdMode: 'one_way_mode', posSide: 'long', available: '0.01' }]
  await assert.rejects(checkIntent(account, perp, input), /反向/)
  await checkIntent(account, perp, { ...input, reduce: true })
  await assert.rejects(
    checkIntent(account, perp, { ...input, reduce: true }, '0.011'),
    /超过可平/,
  )
  await assert.rejects(
    checkIntent(account, perp, { ...input, side: 'buy', reduce: true }),
    /空仓/,
  )
  rows = []
  await assert.rejects(
    checkIntent(account, perp, { ...input, positionMode: 'hedge' }),
    /模式/,
  )
})

test('USDT sizing rounds down to lot, distinguishes leveraged margin and notional', () => {
  const spec = { ...rule, maxLeverage: '50', quantityMultiplier: '0.0005' }
  const input = { sizeMode: 'quote', reduce: false, qty: '123', leverage: '10' }
  assert.equal(openingSize(perp, input, spec, '50000').input.qty, '0.002')
  const margin = { ...input, sizeMode: 'margin' }
  const sized = openingSize(perp, margin, spec, '50000')
  assert.equal(sized.input.qty, '0.0245')
  assert.match(sized.detail, /1230 USDT/)
  assert.equal(sized.notional, '1225')
  assert.throws(() =>
    openingSize(perp, { ...margin, leverage: '51' }, spec, '50000'),
  )
  assert.throws(() => openingSize(perp, { ...input, qty: '2' }, spec, '50000'))
  assert.throws(() =>
    openingSize(perp, { ...input, reduce: true }, spec, '50000'),
  )
  assert.throws(() => openingSize(spot, input, spec, '50000'))
})
test('market sizing uses ask for buys, mismatched leverage never changes settings or places', async () => {
  const submitted = []
  const trade = new Trading(new Map([['p', perp]]), async () => true)
  trade.account = {
    mode: 'demo',
    rules: async () => rule,
    guard: { positions: async () => [] },
    call: async (method, path, data) => {
      if (method === 'POST') {
        submitted.push(data)
        return { orderId: 'ok' }
      }
      if (path.endsWith('tickers'))
        return [
          { ...perp, ts: Date.now(), ask1Price: '50000', bid1Price: '49000' },
        ]
      return {
        holdMode: 'one_way_mode',
        symbolConfigList: [{ ...perp, marginMode: 'crossed', leverage: '10' }],
      }
    },
  }
  const input = {
    id: 'p',
    mode: 'demo',
    side: 'buy',
    sizeMode: 'margin',
    qty: '100',
    leverage: '20',
    orderType: 'market',
    reduce: false,
    positionMode: 'one',
  }
  await assert.rejects(trade.run('place', input), /10×/)
  assert.equal(submitted.length, 0)
  await trade.run('place', { ...input, leverage: '10' })
  assert.deepEqual(
    submitted.map((x) => x.qty),
    ['0.02'],
  )
  assert.equal(submitted[0].price, undefined)
  assert.equal(submitted[0].leverage, undefined)
})
test('adjusting leverage requires confirmation and a clear account scope', async () => {
  let approved = false,
    occupied = false,
    writes = 0
  const t = new Trading(new Map([['p', perp]]), async () => approved)
  t.account = {
    mode: 'demo',
    pending: async () => [],
    rules: async () => rule,
    guard: {
      snapshot: async () => ({
        positions: occupied ? [{}] : [],
        strategies: [],
      }),
    },
    call: async (method) => {
      if (method === 'POST') writes++
      return {
        symbolConfigList: [{ ...perp, marginMode: 'crossed', leverage: '10' }],
      }
    },
  }
  const d = { mode: 'demo', id: 'p', leverage: '5' }
  assert.equal((await t.run('leverage', d)).skipped, true)
  approved = true
  occupied = true
  await assert.rejects(t.run('leverage', d), /持仓/)
  assert.equal(writes, 0)
  occupied = false
  await assert.rejects(t.run('leverage', d), /未确认/)
  assert.equal(writes, 1)
})

test('manual join uses latest bid after account checks without a dialog, never retries a timeout and blocks stale quotes', async () => {
  let bid = '50001',
    stale = false
  const orders = []
  const t = new Trading(new Map([['s', perp]]), () =>
    assert.fail('unexpected preview'),
  )
  t.account = {
    mode: 'demo',
    rules: async () => rule,
    guard: {
      positions: async () => {
        bid = '50002'
        return [{ holdMode: 'one_way_mode', posSide: 'long' }]
      },
    },
    quotes: {
      price(market, side) {
        assert.equal(market, perp)
        assert.equal(side, 'buy')
        if (stale) throw Error('stale')
        return bid
      },
    },
    call: async (method, path, order) => {
      orders.push(order)
      throw Error('timeout')
    },
  }
  const input = {
    ...limit,
    positionMode: 'one',
    reduce: false,
    sizeMode: 'quote',
    qty: '10',
    orderType: 'join',
    mode: 'demo',
    id: 's',
  }
  const result = await t.run('place', input)
  assert.equal(result.error, 'timeout')
  assert.equal(orders[0].price, '50002')
  assert.equal(orders[0].qty, '0.0001')
  assert.equal(orders[0].timeInForce, 'post_only')
  assert.equal(orders[0].orderType, 'limit')
  assert.equal(orders[0].clientOid, result.clientOid)
  stale = true
  await assert.rejects(t.run('place', input), /stale/)
  assert.equal(orders.length, 1)
})

test('chart order keeps selected level for USDT sizing, forces maker and rejects excess closes', async () => {
  const t = new Trading(new Map([['p', perp]]), () =>
    assert.fail('unexpected preview'),
  )
  const sent = []
  t.account = {
    mode: 'demo',
    rules: async () => rule,
    guard: {
      positions: async () => [
        { holdMode: 'one_way_mode', posSide: 'long', available: '0.001' },
      ],
    },
    call: async (method, path, data) => {
      sent.push(data)
      return { orderId: 'order' }
    },
    lookup: async () => ({ status: 'cancelled' }),
  }
  const input = {
    id: 'p',
    mode: 'demo',
    orderType: 'chart',
    postOnly: false,
    price: '50000.00',
    positionMode: 'one',
    side: 'buy',
    reduce: false,
    sizeMode: 'quote',
    qty: '100',
  }
  const response = await t.run('place', input)
  assert.equal(response.status, 'cancelled')
  assert.equal(sent[0].timeInForce, 'post_only')
  assert.equal(sent[0].price, input.price)
  assert.equal(sent[0].qty, '0.002')
  await assert.rejects(
    t.run('place', {
      ...input,
      side: 'sell',
      reduce: true,
      sizeMode: 'base',
      qty: '0.002',
    }),
    /超过可平/,
  )
  assert.equal(sent.length, 1)
})

test('single close requires one matching position and available quantity in either account mode', async () => {
  for (const [positionMode, holdMode] of [
    ['one', 'one_way_mode'],
    ['hedge', 'hedge_mode'],
  ]) {
    const rows = [{ posSide: 'short', available: '0.01', holdMode }]
    const account = { guard: { positions: async () => rows } }
    const intent = {
      ...limit,
      positionMode,
      reduce: true,
      side: 'buy',
      qty: '0.005',
    }
    await checkIntent(account, perp, intent)
    const order = orderDraft(perp, intent, rule)
    assert.equal(order.side, 'buy')
    if (positionMode === 'one') assert.equal(order.reduceOnly, 'yes')
    else assert.equal(order.posSide, 'short')
    rows.push({ posSide: 'long', available: '0.01', holdMode })
    await assert.rejects(checkIntent(account, perp, intent), /不唯一/)
    rows.shift()
    await assert.rejects(checkIntent(account, perp, intent), /空仓/)
    rows[0].available = '0'
    await assert.rejects(
      checkIntent(account, perp, { ...intent, side: 'sell' }),
      /超过可平/,
    )
  }
})
