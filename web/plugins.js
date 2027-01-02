import { LineSeries, HistogramSeries } from 'lightweight-charts'
export const examplePlugin = `return {
  calculate({ bar, state, params, ta }) {
    // state 从上一根已收盘 K 线恢复，同根修订不会重复累积。
    state.fast = ta.ema(bar.close, state.fast, params.fast ?? 12);
    state.slow = ta.ema(bar.close, state.slow, params.slow ?? 26);
    const dif = state.fast - state.slow;
    state.signal = ta.ema(dif, state.signal, params.signal ?? 9);
    return { dif, signal: state.signal, histogram: 2 * (dif - state.signal) };
  }
};`
export function normalizePlugins(items) {
  if (!Array.isArray(items)) return []
  return items
    .slice(0, 4)
    .filter(
      (x) => x && typeof x.source === 'string' && x.source.length <= 32768,
    )
    .map((x, i) => ({
      id: String(x.id || i).slice(0, 64),
      name: String(x.name || '自定义指标').slice(0, 40),
      enabled: x.enabled === true,
      source: x.source,
      pane: x.pane === 'overlay' ? 'overlay' : 'separate',
      params: Object.fromEntries(
        Object.entries(x.params || {})
          .slice(0, 20)
          .filter(
            ([k, v]) => /^[a-zA-Z_]\w{0,31}$/.test(k) && Number.isFinite(v),
          ),
      ),
      plots: (Array.isArray(x.plots) ? x.plots : [])
        .slice(0, 8)
        .filter((p) => p && /^[a-zA-Z_]\w{0,31}$/.test(p.key))
        .map((p) => ({
          key: p.key,
          type: p.type === 'histogram' ? 'histogram' : 'line',
          color: /^#[a-f0-9]{6}$/i.test(p.color) ? p.color : '#60a5fa',
          width: [1, 2, 3, 4].includes(+p.width) ? +p.width : 2,
        })),
    }))
}
export function pluginCharts(chart, plot, history) {
  let signature = '',
    instances = [],
    generation = 0
  const results = new Map()
  const events = new EventTarget()
  function publish(x, text) {
    results.set(x.config.id, text)
    events.dispatchEvent(new Event('result'))
  }
  const status = document.createElement('div')
  status.className = 'pluginStatus'
  plot.append(status)
  function report() {
    status.textContent = instances
      .map((x) => (x.error ? x.config.name + '：' + x.error : ''))
      .filter(Boolean)
      .join(' · ')
  }
  function destroy() {
    generation++
    results.clear()
    for (const x of instances) {
      clearTimeout(x.timer)
      removeEventListener('message', x.receive)
      x.frame.remove()
      for (const s of x.series) chart.removeSeries(s)
    }
    instances = []
    report()
  }
  function configure(configs) {
    const next = JSON.stringify(configs)
    if (signature === next) return
    signature = next
    destroy()
    for (const config of configs.filter((x) => x.enabled && x.plots.length)) {
      const frame = document.createElement('iframe')
      frame.hidden = true
      frame.sandbox = 'allow-scripts'
      frame.src = new URL('plugin-host.html', location.href).href
      const pane = config.pane === 'overlay' ? 0 : chart.panes().length
      const x = {
        config,
        frame,
        series: config.plots.map((p) =>
          chart.addSeries(
            p.type === 'histogram' ? HistogramSeries : LineSeries,
            {
              color: p.color,
              lineWidth: p.width,
              title: config.name + ' · ' + p.key,
              priceLineVisible: false,
              lastValueVisible: false,
            },
            pane,
          ),
        ),
        reset: true,

        seq: 0,
      }
      if (pane) chart.panes()[pane].setStretchFactor(20)
      instances.push(x)
      const epoch = generation
      const fail = (message) => {
        clearTimeout(x.timer)
        x.error = message
        x.busy = false
        frame.remove()
        for (const s of x.series) s.setData([])
        publish(x, message)
        report()
      }
      x.send = () => {
        if (!x.ready || x.busy || x.error) return
        const full = x.reset
        const pending = full ? history() : [...x.pending.values()]
        if (!pending.length) return
        x.pending.clear()
        x.busy = true
        x.times = pending.map((b) => b.time)
        x.full = full
        const id = ++x.seq
        x.timer = setTimeout(() => fail('计算超时，已停止；请重新应用'), 2500)
        frame.contentWindow.postMessage(
          {
            type: 'calculate',
            id,
            reset: x.reset,
            full,
            ...(full && { source: config.source, params: config.params }),
            bars: pending.map(({ time, open, high, low, close, volume }) => ({
              time,
              open,
              high,
              low,
              close,
              volume,
            })),
          },
          '*',
        )
        x.reset = false
      }
      x.receive = ({ source, data }) => {
        if (source !== frame.contentWindow || epoch !== generation || x.error)
          return
        if (data?.ready && !x.ready) {
          clearTimeout(x.timer)
          x.ready = true
          x.send()
          return
        }
        if (!x.busy || data?.id !== x.seq) return
        clearTimeout(x.timer)
        x.busy = false
        if (x.reset) return x.send()
        if (data.error) return fail(String(data.error).slice(0, 500))
        if (
          !Array.isArray(data.points) ||
          data.points.length !== x.times.length ||
          data.full !== x.full ||
          data.points.some((p, i) => p?.time !== x.times[i])
        )
          return fail('指标输出无效')
        try {
          const last = data.points.at(-1).values
          const summary = config.plots
            .map(({ key }) => {
              if (!Object.hasOwn(last, key)) return key + ' 未返回'
              const v = last[key]
              return (
                key +
                ' ' +
                (Number.isFinite(v) ? Number(v.toPrecision(7)) : '—')
              )
            })
            .join('   ·   ')
          publish(x, summary)
          for (let i = 0; i < x.series.length; i++) {
            const points = data.points.map((p) => {
              if (!Number.isFinite(p.time)) throw Error('输出时间无效')
              const value = p.values?.[config.plots[i].key]
              return Number.isFinite(value)
                ? { time: p.time, value }
                : { time: p.time }
            })
            if (data.full) x.series[i].setData(points)
            else for (const p of points) x.series[i].update(p)
          }
        } catch {
          return fail('绘制失败，请检查输出')
        }
        x.send()
      }
      x.pending = new Map()
      addEventListener('message', x.receive)
      x.timer = setTimeout(() => fail('指标运行环境未能加载'), 5000)
      document.body.append(frame)
    }
  }
  return {
    configure,
    watch(id, write, signal) {
      function render() {
        write(results.get(id) || '')
      }
      events.addEventListener('result', render, { signal })
      render()
    },
    update(bars, full) {
      for (const x of instances) {
        if (x.error) continue
        if (full) x.reset = true
        if (!x.reset) for (const b of bars) x.pending.set(b.time, b)
        x.send()
      }
    },
    clear() {
      const old = signature
      signature = ''
      configure(JSON.parse(old || '[]'))
    },
    retry() {
      if (!instances.some((x) => x.error)) return
      const old = signature
      signature = ''
      configure(JSON.parse(old || '[]'))
    },
  }
}
