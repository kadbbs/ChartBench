// Self-contained so the exact same runtime can execute in a sandbox Worker and tests.
export function pluginRuntime(source, params = {}) {
  const plugin = new Function('"use strict";\n' + source)()
  if (!plugin || typeof plugin.calculate !== 'function')
    throw Error('请返回包含 calculate 函数的对象')
  let rows = [],
    closed = {},
    current = {},
    output = []
  const copy = (x) => structuredClone(x)
  const ta = {
    sma(values, n) {
      if (!Number.isInteger(n) || n < 1 || n > 600)
        throw Error('周期范围为 1–600')
      if (values.length < n) return null
      const tail = values.slice(-n)
      return tail.every(Number.isFinite)
        ? tail.reduce((a, b) => a + b, 0) / n
        : null
    },
    ema(value, previous, n) {
      if (!Number.isInteger(n) || n < 1 || n > 600)
        throw Error('周期范围为 1–600')
      return previous == null
        ? value
        : previous + (2 / (n + 1)) * (value - previous)
    },
    ref(values, n = 1) {
      return values.at(-1 - n) ?? null
    },
  }
  return {
    update(bars, full = false) {
      if (full) {
        rows = []
        closed = {}
        current = {}
        output = []
      }
      const patch = []
      for (const raw of bars) {
        const last = rows.at(-1)
        if (last && raw.time < last.time) continue
        if (last?.time === raw.time) {
          rows.pop()
          output.pop()
        } else closed = copy(current)
        // Only OHLCV enters the plugin. Never expose account data or main-process APIs.
        const bar = Object.fromEntries(
          ['time', 'open', 'high', 'low', 'close', 'volume'].map((k) => [
            k,
            raw[k],
          ]),
        )
        Object.freeze(bar)
        rows.push(bar)
        if (rows.length > 600) rows.shift()
        const state = copy(closed)
        const values = plugin.calculate({
          bar,
          history: rows.slice(),
          state,
          params: copy(params),
          ta,
        })
        if (!values || typeof values !== 'object' || Array.isArray(values))
          throw Error('calculate 必须返回输出对象')
        const safe = {}
        for (const [key, value] of Object.entries(values)) {
          if (Object.keys(safe).length >= 8) throw Error('最多输出 8 条序列')
          if (value !== null && !Number.isFinite(value))
            throw Error(key + ' 必须为有限数值或 null')
          safe[key] = value
        }
        if (JSON.stringify(state).length > 65536)
          throw Error('指标状态超过 64 KiB')
        current = copy(state)
        const point = { time: bar.time, values: safe }
        output.push(point)
        if (output.length > 600) output.shift()
        patch.push(point)
      }
      return full ? output : patch
    },
  }
}
