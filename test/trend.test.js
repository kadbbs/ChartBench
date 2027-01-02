import test from 'node:test'
import assert from 'node:assert/strict'
import { Series } from '../market/indicators.js'
import { profile, studies } from '../market/studies.js'
const bar = (time, close) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
})
const defaults = { combo: studies.combo[1], stc: studies.stc[1] }
test('combined defaults opt into the gateway profile, DKX zero pads, Hull starts after its outer WMA', () => {
  assert.deepEqual(JSON.parse(profile(defaults)), defaults)
  const series = new Series(defaults)
  const data = Array.from({ length: 64 }, (_, i) => series.update(bar(i, 210)))
  assert.equal(data[0].dkxD, 20)
  assert.equal(data[8].dkxK, undefined)
  assert.equal(data[19].dkxD, 210)
  assert.equal(data[28].dkxK, 210)
  assert.equal(data[59].mhull, undefined)
  assert.equal(data[60].mhull, 210)
  assert.equal(data[62].shull, 210)
  assert.ok(data.every((b) => b.stc === 0))
  assert.equal(series.update(bar(64, 100)).dkxSignal, -1)
  assert.equal(series.update(bar(64, 300)).dkxSignal, 1)
})
test('THMA halves the length first, EHMA seeds from the first close', () => {
  const t = new Series({ combo: [1, 6, 2, 1, 2, 0] })
  const e = new Series({ combo: [2, 4, 1, 1, 2, 0] })
  // WMA of a linear ramp trails by (n-1)/3.
  for (let i = 1; i <= 12; i++) t.update(bar(i, i))
  assert.equal(t.rows[9].out.mhull, undefined)
  assert.ok(
    Math.abs(t.rows[10].out.mhull - (11 + (5 + 2 - 3) / 3 - 5 / 3)) < 1e-10,
  )
  assert.equal(e.update(bar(1, 10)).mhull, 10)
  assert.ok(Math.abs(e.update(bar(2, 13)).mhull - (10 + (2.8 * 2) / 3)) < 1e-10)
})
test('UT crosses its recursive stop, HA changes the source only', () => {
  const raw = new Series({ combo: [0, 4, 1, 1, 2, 0] })
  const ha = new Series({ combo: [0, 4, 1, 1, 2, 1] })
  for (const s of [raw, ha]) {
    s.update(bar(1, 1))
    s.update(bar(2, 3))
  }
  const b = { ...bar(3, 1), open: 3, high: 5 }
  assert.equal(raw.update(b).utSignal, -1)
  assert.equal(ha.update(b).utSignal, 0)
  assert.equal(raw.rows.at(-1).utAtr, ha.rows.at(-1).utAtr)
  assert.equal(raw.update(bar(3, 1)).utSignal, -1)
  assert.equal(raw.update(bar(4, 3)).utSignal, 1)
})
test('STC performs two normalizations and smoothings, signals use the delayed turn', () => {
  const s = new Series({ stc: [2, 1, 3, 0.5] })
  assert.deepEqual(
    [1, 3, 1, 3, 3].map((c, i) => s.update(bar(i, c)).stc),
    [0, 50, 25, 62.5, 31.25],
  )
  const t = new Series(defaults)
  const rows = Array.from({ length: 360 }, (_, i) =>
    t.update(bar(i, 100 + 8 * Math.sin(i / 9) + 5 * Math.cos(i * 2))),
  )
  for (const dir of [-1, 1]) {
    const i = rows.findIndex((b) => b.stcAlert === dir)
    assert.ok(i >= 3)
    const [a, b, c, d] = rows.slice(i - 3, i + 1).map((x) => x.stc)
    assert.ok(dir === 1 ? a >= b && b < c && d < 25 : a <= b && b > c && d > 75)
  }
})
test('revisions of time and point bars match single-pass evaluation after eviction', () => {
  for (const mode of [0, 1, 2]) {
    const params = { ...defaults, combo: [mode, 55, 1, 1, 10, 1] }
    const clean = new Series(params),
      live = new Series(params)
    for (let i = 0; i < 630; i++) {
      const b = bar(1700000000 + i / 1000000, 100 + Math.cos(i / 4))
      live.update({ ...b, close: 120, high: 120 })
      assert.deepEqual(live.update(b), clean.update(b))
    }
  }
})
