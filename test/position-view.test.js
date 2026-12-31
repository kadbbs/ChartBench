import test from 'node:test'
import assert from 'node:assert/strict'
import { PositionView } from '../desktop/position-view.js'

const row = {
  symbol: 'BTCUSDT',
  posSide: 'long',
  avgPrice: '50000',
  size: '0.01',
  available: '0.01',
  updatedTime: '100',
}

test('private position push wins over stale snapshots and out-of-order events', () => {
  const view = new PositionView()
  const before = view.revision
  assert.ok(view.push(row))
  view.reconcile([], before)
  assert.equal(view.positions[0].total, '0.01')
  assert.ok(
    view.push({
      ...row,
      size: '0.006',
      available: '0.005',
      updatedTime: '110',
    }),
  )
  view.reconcile([{ ...row, total: '0.01' }], view.revision)
  assert.equal(view.positions[0].available, '0.005')
  assert.ok(view.push({ ...row, positionStatus: 'ended', updatedTime: '120' }))
  assert.equal(view.push(row), false)
  view.reconcile([{ ...row, total: '0.01' }], view.revision)
  assert.deepEqual(view.positions, [])
  view.reconcile([{ ...row, total: '0.02', updatedTime: '130' }], view.revision)
  assert.equal(view.positions[0].total, '0.02')
})

test('chart mark produces deduplicated PnL estimates without changing account mark', () => {
  const view = new PositionView()
  view.push({ ...row, markPrice: '50001' })
  view.push({ ...row, posSide: 'short' })
  assert.deepEqual(
    view.mark(50100).map((x) => x.value),
    ['1.000', '-1.000'],
  )
  assert.deepEqual(view.mark(50100), [])
  assert.equal(view.positions[0].markPrice, '50001')
  view.push({ ...row, size: '0', updatedTime: '101' })
  assert.deepEqual(
    view.mark(49900).map((x) => x.posSide),
    ['short'],
  )
})
