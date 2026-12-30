import test from 'node:test'
import assert from 'node:assert/strict'
import { review, summarize } from '../desktop/review.js'
const market = { symbol: 'BTCUSDT', category: 'USDT-FUTURES' }
const now = Date.parse('2026-04-15T00:00:00Z')
const fill = (id, execPnl, t = now) => ({
  ...market,
  execId: String(id),
  execPnl,
  side: 'sell',
  tradeSide: 'close',
  createdTime: String(t),
})
test('UTC+8 calendar, zero and missing results, money summed in fixed point', () => {
  const before = Date.parse('2026-04-12T15:59:59Z')
  const d = summarize(market, [
    fill(5, null),
    fill(1, '0.1', before),
    fill(2, '0.2', before + 1000),
    fill(3, '-0.3'),
    fill(4, '0'),
    { ...fill(6, '0'), tradeSide: 'open' },
  ])
  assert.equal(d.days['2026-04-13'].sum, 0.2)
  assert.equal(d.days['2026-04-12'].count, 1)
  assert.equal(d.wins, 2)
  assert.equal(d.sum, 0)
  assert.equal(d.count, 4)
  assert.equal(d.missing, 1)
  assert.equal(d.fills[5].action, '开空')
  assert.equal(d.fills[0].action, '平多')
  assert.equal(summarize({ category: 'SPOT' }, [fill(1, '5')]).count, 0)
})
test('read-only pagination deduplicates fills, filters symbols and separates closed net from gross and balance', async () => {
  const a = {
    async call(method, path, q) {
      assert.equal(method, 'GET')
      if (path.endsWith('/fills'))
        return q.cursor
          ? { list: [fill(1, '2'), fill(2, '3')] }
          : {
              list: [fill(1, '2'), { ...fill(3, '10'), symbol: 'ETHUSDT' }],
              cursor: 'p',
            }
      if (path.endsWith('/history-position'))
        return {
          list: [
            {
              ...market,
              updatedTime: String(now),
              createdTime: String(now - 1000),
              positionId: '2',
              netProfit: '4.81',
              posSide: 'long',
            },
          ],
        }
      return {
        list: [
          {
            ...market,
            id: '1',
            coin: 'USDT',
            ts: String(now),
            balance: '104.81',
          },
        ],
      }
    },
  }
  const d = await review(a, market, '2026-04', () => true, now)
  assert.equal(d.fills.length, 2)
  assert.equal(d.sum, 5)
  assert.equal(d.positions.sum, 4.81)
  assert.equal(d.balance[0].value, 104.81)
})
test('31 day months split into nonoverlapping requests, missing optional permissions preserve results', async () => {
  const windows = []
  const a = {
    async call(method, path, q) {
      if (!path.endsWith('/fills')) throw Error('权限不足')
      windows.push(q)
      return { list: [] }
    },
  }
  const d = await review(a, market, '2026-03', () => true, now)
  assert.equal(windows.length, 2)
  assert.equal(Number(windows[0].endTime) + 1, Number(windows[1].startTime))
  assert.match(d.warning, /权限/)
  assert.match(d.positionWarning, /权限/)
  await assert.rejects(
    review(a, market, '2025-01', () => true, now),
    /90/,
  )
  await assert.rejects(
    review(a, market, '2026-04', () => false, now),
    /断开/,
  )
})
