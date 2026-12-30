import { graph } from '../web/chart.js'

const $ = (id) => document.getElementById(id)
const counts = { one: 1, pair: 2, stack: 2, three: 3, quad: 4 }
const durations = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1H': 3600,
  '4H': 14400,
  '1Dutc': 86400,
}
const label = (f) =>
  f === '1Dutc' ? '1日' : f.replace('m', '分').replace('H', '小时')
const slot = new URLSearchParams(location.search).get('monitor')
export const observer = !!slot
const key = 'desk.v1.' + (slot || 'primary')
function read(name) {
  try {
    return JSON.parse(localStorage.getItem(name))
  } catch {
    return null
  }
}
function save(name, value) {
  try {
    localStorage.setItem(name, JSON.stringify(value))
  } catch {}
}

// Each window owns one symbol. A pane owns its timeframe, chart and indicator settings.
export function workspace({ focus, subscribe, locked }) {
  const grid = $('grid')
  const template = $('plot').cloneNode(true)
  const panes = []
  const saved = read(key)
  let layout = Object.hasOwn(counts, saved?.layout) ? saved.layout : 'one'
  let selected =
    Number.isInteger(saved?.selected) &&
    saved.selected >= 0 &&
    saved.selected < counts[layout]
      ? saved.selected
      : 0
  let expanded = false,
    asset,
    levels = [],
    shapes = [],
    pending = new Map(),
    scheduled = false
  const ratios = {}
  for (const name of Object.keys(counts)) {
    const pair = saved?.ratios?.[name]
    ratios[name] = [0, 1].map((axis) =>
      Number.isFinite(pair?.[axis]) && pair[axis] >= 0.28 && pair[axis] <= 0.72
        ? pair[axis]
        : name === 'three' && axis === 0
          ? 0.6
          : 0.5,
    )
  }
  function size() {
    const [x, y] = ratios[layout]
    grid.style.setProperty('--split-x', x * 100 + '%')
    grid.style.setProperty('--split-y', y * 100 + '%')
  }
  for (const [axis, index] of [
    ['x', 0],
    ['y', 1],
  ]) {
    const bar = document.createElement('div')
    bar.className = 'divider ' + axis
    bar.title = '拖动调整比例 · 双击复位'
    grid.append(bar)
    bar.onpointerdown = (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      bar.setPointerCapture(e.pointerId)
    }
    bar.onpointermove = (e) => {
      if (!bar.hasPointerCapture(e.pointerId)) return
      const r = grid.getBoundingClientRect()
      const value = index
        ? (e.clientY - r.top) / r.height
        : (e.clientX - r.left) / r.width
      ratios[layout][index] = Math.max(0.28, Math.min(0.72, value))
      size()
    }
    bar.onlostpointercapture = () => remember()
    bar.ondblclick = () => {
      ratios[layout][index] = layout === 'three' && index === 0 ? 0.6 : 0.5
      size()
      remember()
    }
  }
  const frames = ['1H', '15m', '5m', '1m'].map((f, i) =>
    Object.hasOwn(durations, saved?.frames?.[i]) ? saved.frames[i] : f,
  )
  const active = () => panes[selected]
  const views = () => panes.slice(0, counts[layout])
  function remember() {
    save(key, {
      layout,
      ratios,
      frames,
      selected,
      id: asset.id,
      lines: frames.map(
        (_, i) => panes[i]?.chart.isLine ?? saved?.lines?.[i] ?? false,
      ),
    })
  }
  function drawShapes(next) {
    shapes = next.slice()
    for (const p of views()) p.chart.setShapes(shapes)
    save('draw.v1.' + asset.id, shapes)
  }
  window.addEventListener('storage', (e) => {
    if (!asset || e.key !== 'draw.v1.' + asset.id) return
    const list = read(e.key)
    if (!Array.isArray(list)) return
    shapes = list
    for (const p of views()) p.chart.setShapes(shapes)
  })
  function cursor(origin, time) {
    for (const p of views()) {
      if (p === origin || p.plot.hidden) continue
      const seconds = durations[p.frame]
      p.chart.followCursor(time ? Math.floor(time / seconds) * seconds : null)
    }
  }
  function add(i) {
    const plot = i ? template.cloneNode(true) : $('plot')
    const tools = i ? document.createElement('div') : $('tools')
    if (i) {
      grid.append(plot)
      $('toolRail').append(tools)
    }
    const elements = { plot, tools }
    for (const child of plot.children) elements[child.id] = child
    for (const [role, node] of Object.entries(elements)) {
      node.classList.add('pane-' + role)
      if (i) node.removeAttribute('id')
    }
    plot.dataset.index = i
    const pane = { plot, tools, elements }
    panes.push(pane)
    pane.chart = graph({
      elements,
      visibilityKey: !slot && !i ? undefined : key + '.ind.' + i,
      onCursor: (time) => cursor(pane, time),
      onShapes: drawShapes,
    })
    if (saved?.lines?.[i]) pane.chart.switchKind()
    plot.addEventListener('pointerdown', () => activate(i), true)
    plot.addEventListener('contextmenu', () => activate(i), true)
    plot.addEventListener('pointerleave', () => cursor(pane, null))
    plot.addEventListener('dblclick', (e) => {
      if (
        locked() ||
        layout === 'one' ||
        e.target === elements.draw ||
        !pane.chart.canMarkPrice(e.clientX - plot.getBoundingClientRect().left)
      )
        return
      activate(i)
      expanded = !expanded
      display()
    })
  }
  function activate(i) {
    if (locked() || i === selected) return
    active().chart.cancelTool()
    selected = i
    display()
  }
  function display() {
    size()
    grid.dataset.layout = expanded ? 'one' : layout
    $('layout').value = layout
    panes.forEach((p, i) => {
      p.plot.hidden = i >= counts[layout] || (expanded && i !== selected)
      p.tools.hidden = i !== selected
      paintPending(p)
      p.plot.classList.toggle('focused', i === selected)
    })
    $('kind').textContent = active().chart.isLine ? '切换 K 线' : '切换折线'
    for (const b of $('frames').children)
      b.classList.toggle('active', b.value === frames[selected])
    focus(frames[selected])
    remember()
  }
  function sync(next) {
    if (next !== asset) {
      asset = next
      const stored = read('draw.v1.' + asset.id)
      shapes = Array.isArray(stored) ? stored : []
    }
    while (panes.length < counts[layout]) add(panes.length)
    for (const [i, p] of panes.entries()) {
      if (i >= counts[layout]) {
        p.id = null
        continue
      }
      const f = frames[i]
      if (p.id === asset.id && p.frame === f) continue
      p.queue = null
      p.frame = f
      p.id = asset.id
      p.plot.dataset.frame = f
      p.chart.change(asset.symbol, label(f), asset.precision, durations[f])
      p.chart.setShapes(shapes)
      p.chart.levels(levels)
    }
    pending.clear()
    display()
    subscribe([...new Set(frames.slice(0, counts[layout]))])
  }
  $('layout').onchange = () => {
    if (locked()) {
      $('layout').value = layout
      return
    }
    layout = $('layout').value
    if (selected >= counts[layout]) selected = 0
    expanded = false
    sync(asset)
  }
  $('kind').onclick = () => {
    active().chart.switchKind()
    display()
  }
  $('reset').onclick = () => active().chart.reset()
  document.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      expanded &&
      !document.querySelector('dialog[open]') &&
      !locked()
    ) {
      expanded = false
      display()
    }
  })
  // Coalesce changes while a chart is hidden. Repaint once on return.
  function paintPending(p) {
    if (p.plot.hidden || document.hidden || !p.queue) return
    const { bars, full } = p.queue
    p.queue = null
    p.chart.apply([...bars.values()], full)
  }
  document.addEventListener('visibilitychange', () =>
    views().forEach(paintPending),
  )
  function flush() {
    scheduled = false
    for (const [frame, { full, bars }] of pending) {
      for (const p of views())
        if (p.frame === frame) {
          if (full || !p.queue) p.queue = { bars: new Map(), full }
          for (const [time, b] of bars) p.queue.bars.set(time, b)
          paintPending(p)
        }
    }
    pending.clear()
  }
  return {
    active,
    sync,
    initialId: saved?.id || (observer ? read('desk.v1.primary')?.id : null),
    setFrame(f) {
      if (locked() || frames[selected] === f) return
      frames[selected] = f
      sync(asset)
    },
    receive(frame, d) {
      if (d.error)
        for (const p of views())
          if (p.frame === frame) {
            p.elements.loading.textContent = d.error
            p.elements.loading.hidden = false
          }
      if (!d.bars && !d.patch) return
      if (d.bars || !pending.has(frame))
        pending.set(frame, { full: !!d.bars, bars: new Map() })
      const queue = pending.get(frame)
      for (const row of d.bars || d.patch) queue.bars.set(row.time, row)
      if (!scheduled) {
        scheduled = true
        requestAnimationFrame(flush)
      }
    },
    levels(next) {
      levels = next
      for (const p of views()) p.chart.levels(next)
    },
    priceForY: (y) => active().chart.priceForY(y),
    yForPrice: (y) => active().chart.yForPrice(y),
  }
}
