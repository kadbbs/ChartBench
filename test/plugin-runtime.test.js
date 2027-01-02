import test from 'node:test'
import assert from 'node:assert/strict'
import { pluginRuntime } from '../market/plugin-runtime.js'
const source = `return { calculate({bar,state,params,ta,history}) {
  function nested(x) { return x * 2; }
  state.ema = ta.ema(bar.close, state.ema, params.n);
  return { ema: state.ema, nested: nested(state.ema), average:ta.sma(history.map(b=>b.close),3) };
}}`
const bar = (time, close) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
})
test('plugin revisions restore closed state and match clean historical replay', () => {
  const a = pluginRuntime(source, { n: 3 })
  a.update([bar(1, 2), bar(2, 4)], true)
  a.update([bar(3, 100)])
  const patch = a.update([bar(3, 6)])
  const b = pluginRuntime(source, { n: 3 })
  const clean = b.update([bar(1, 2), bar(2, 4), bar(3, 6)], true)
  assert.deepEqual(patch[0], clean.at(-1))
  assert.equal(patch[0].values.ema, 4.5)
  assert.equal(patch[0].values.average, 4)
  assert.deepEqual(a.update([bar(1, 99)]), [])
  assert.deepEqual(a.update([bar(1, 8)], true), b.update([bar(1, 8)], true))
})
test('bounded history preserves recursive state after eviction and excludes account fields', () => {
  const run = pluginRuntime(
    `return {calculate({bar,history,state}) {state.count=(state.count||0)+1; return {count:state.count,length:history.length,secret:bar.secret??null}}}`,
  )
  const data = Array.from({ length: 1000 }, (_, i) => ({
    ...bar(i, i),
    secret: 123,
  }))
  const points = run.update(data, true)
  assert.equal(points.length, 600)
  assert.deepEqual(points.at(-1).values, {
    count: 1000,
    length: 600,
    secret: null,
  })
  assert.equal(run.update([bar(999, 0)])[0].values.count, 1000)
})
test('invalid plugin contracts and values produce actionable errors', () => {
  assert.throws(() => pluginRuntime('return {};'), /calculate/)
  assert.throws(
    () =>
      pluginRuntime('return {calculate(){return {x:Infinity}}}').update([
        bar(1, 1),
      ]),
    /有限/,
  )
  assert.throws(
    () =>
      pluginRuntime(
        'return {calculate({state}){state.x="x".repeat(70000);return {x:1}}}',
      ).update([bar(1, 1)]),
    /64 KiB/,
  )
})
