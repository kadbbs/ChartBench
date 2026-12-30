import test from 'node:test'
import assert from 'node:assert/strict'
import { countdownTop, remaining } from '../web/countdown.js'
import { positionZones } from '../desktop/zones.js'

test('countdown uses the actual bar, never rolls stale data into a new period', () => {
  assert.deepEqual(remaining(60, 60, 109999), { text: '00:11', urgent: false })
  assert.deepEqual(remaining(60, 60, 110000), { text: '00:10', urgent: true })
  assert.equal(remaining(60, 60, 119999).text, '00:01')
  assert.equal(remaining(60, 60, 120000), null)
  assert.equal(remaining(60, 60, 59000), null)
  assert.equal(remaining(60, 900, 60000).text, '15:00')
  assert.equal(remaining(60, 86400, 61000).text, '23:59:59')
})
const long = { avgPrice: '100', total: '2', posSide: 'long' }
const short = { ...long, posSide: 'short' }
const order = { orderId: '1', side: 'sell', takeProfit: '110', stopLoss: '95' }
test('zones use the closing direction and edits do not mutate the snapshot', () => {
  const data = {
    positions: [long, short],
    strategies: [
      order,
      { orderId: '2', side: 'buy', takeProfit: '85', stopLoss: '105' },
    ],
  }
  const zones = positionZones(data)
  assert.equal(zones.long.ratio, '2.00')
  assert.equal(zones.short.ratio, '3.00')
  assert.equal(zones.short.stopLoss.pnl, -10)
  const preview = positionZones(data, {
    orderId: '2',
    field: 'stopLoss',
    price: '110',
  })
  assert.equal(preview.short.ratio, '1.50')
  assert.equal(preview.long.ratio, '2.00')
  assert.deepEqual(positionZones(data), zones)
  const locked = positionZones(data, {
    posSide: 'long',
    field: 'stopLoss',
    price: '102',
  })
  assert.equal(locked.long.ratio, undefined)
  assert.equal(locked.long.stopLoss.pnl, 4)
})
test('partial and ambiguous protection never implies a full matching pair', () => {
  const data = {
    positions: [long],
    strategies: [
      { takeProfit: '110', qty: '0.5' },
      { stopLoss: '95', tpslMode: 'full' },
    ],
  }
  assert.equal(positionZones(data).long.takeProfit.pnl, 5)
  assert.equal(positionZones(data).long.ratio, undefined)
  data.strategies.push({ takeProfit: '115' })
  assert.equal(positionZones(data).long.takeProfit, undefined)
  assert.equal(positionZones(data).long.stopLoss.pnl, -10)
  assert.deepEqual(positionZones({}), {})
})

test('countdown clears stacked trade labels and moves above near the lower edge', () => {
  assert.equal(countdownTop(100, 250, []), 110)
  assert.equal(countdownTop(100, 250, [98, 102, 105]), 167)
  assert.equal(countdownTop(240, 250, [238]), 193)
})
