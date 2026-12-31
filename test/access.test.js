import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Access } from '../core/access.js'
import { marketHub } from '../core/market.js'
import { registerReads } from '../core/reads.js'
import { listenLocal } from '../interfaces/local.js'

async function fixture(t, scopes = ['market'], account = null) {
  const log = []
  const a = new Access(
    () => account,
    (row) => log.push(row),
  )
  const id = 'BITGET:PERP:BTCUSDT'
  let push
  const source = {
    channels: ['book', 'trade'],
    connect(fn) {
      push = fn
      return () => {}
    },
    async history() {
      return Array.from({ length: 50 }, (_, i) => ({
        time: i * 60,
        open: 100 + i,
        high: 101 + i,
        low: 99 + i,
        close: 100 + i,
        volume: 2,
      }))
    },
  }
  const hub = marketHub(
    [
      {
        venue: 'BITGET',
        market: 'PERP',
        products: [
          { base: 'BTC', quote: 'USDT', symbol: 'BTCUSDT', precision: 2 },
        ],
        source,
      },
    ],
    a,
  )
  registerReads(a, hub)
  await a.grant({ label: 'local', minutes: 15, scopes })
  const [token, c] = [...a.clients][0]
  const engine = hub.gateways.get(id).engine
  t.after(() => {
    a.revoke()
    engine.dispose()
  })
  return { a, token, c, id, log, engine, push: (...args) => push(...args) }
}

test('loopback rejects browser and unauthenticated calls, hides private schemas and has no trading bridge', async (t) => {
  const { a, token, c, log } = await fixture(t)
  const server = await listenLocal(a)
  t.after(() => server.close())
  const url = server.url + '/v1/tools',
    headers = { Authorization: 'Bearer ' + token }
  assert.equal((await fetch(url)).status, 401)
  assert.equal(
    (
      await fetch(url, {
        headers: { ...headers, Origin: 'https://example.org' },
      })
    ).status,
    403,
  )
  const list = await (await fetch(url, { headers })).json()
  assert.equal(list.data.length, 8)
  const call = async (name, args = {}) =>
    (
      await fetch(server.url + '/v1/call', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, arguments: args }),
      })
    ).json()
  assert.equal((await call('market.list')).data.length, 1)
  assert.equal(
    (await call('trade.place', { secret: 'redact-me' })).error,
    'FORBIDDEN',
  )
  assert.equal((await call('account.balance')).error, 'FORBIDDEN')
  assert.equal(
    (await call('market.list', { extra: 1 })).error,
    'INVALID_ARGUMENTS',
  )
  a.revoke(c.id)
  assert.equal((await fetch(url, { headers })).status, 401)
  assert.ok(
    !JSON.stringify(log).includes('redact-me') &&
      !JSON.stringify(log).includes(token),
  )
})

test('snapshot shares subscriptions, supports custom studies and releases on push', async (t) => {
  const { a, c, id, push, engine } = await fixture(t)
  const q = await a.call(c, 'market.snapshot', { id, frames: ['1m', '5m'] })
  assert.equal(q.data.snapshots[1].last.ema > 100, true)
  const bars = await a.call(c, 'market.candles', { id, frame: '1m', limit: 2 })
  assert.equal(bars.data.bars.length, 2)
  assert.equal(engine.states.get(id).groups.get('1m').refs, 0)
  const ema = await a.call(c, 'indicator.calculate', {
    id,
    frame: '1m',
    key: 'ema',
    params: [1],
  })
  assert.equal(ema.data.bars.at(-1).ema, 149)
  const waiting = a.call(c, 'market.depth', { id })
  push('book', 'BTCUSDT', { asks: [[101, 1]], bids: [[100, 2]] })
  assert.equal((await waiting).data.value.bids[0].price, 100)
  assert.equal(engine.states.get(id).refs.get('book'), 0)
  const ticker = a.call(c, 'market.ticker', { id })
  push('ticker', 'BTCUSDT', { price: 100, ts: 123 })
  assert.equal((await ticker).data.value.price, 100)
})
test('grants are bound to an account session and cannot leak a late result', async (t) => {
  const account = {
    mode: 'demo',
    call: async () => ({
      assets: [{ coin: 'BTC', balance: '1', secret: 'hidden' }],
    }),
  }
  const { a, c } = await fixture(t, ['account'], account)
  assert.equal(a.list(c).length, 4)
  const result = await a.call(c, 'account.balance', {})
  assert.equal(result.data.assets[0].balance, '1')
  assert.ok(!JSON.stringify(result).includes('hidden'))
  assert.equal((await a.call(c, 'review.month', {})).error, 'FORBIDDEN')
  const pending = a.call(c, 'account.balance', {})
  a.account = () => ({ ...account, mode: 'live' })
  a.accountChanged()
  assert.equal((await pending).error, 'REVOKED')
  assert.equal(a.clients.size, 0)
})
test('expired grants and audit failures fail closed', async (t) => {
  const { a, c, token } = await fixture(t)
  c.expires = 0
  assert.throws(() => a.authenticate(token), /UNAUTHORIZED/)
  a.audit = () => {
    throw Error('private')
  }
  await assert.rejects(
    a.grant({ label: 'x', minutes: 15, scopes: ['market'] }),
    /AUDIT_UNAVAILABLE/,
  )
})
