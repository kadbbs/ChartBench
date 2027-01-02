import { pointControl } from '../web/point-frame.js'
import { seconds as durations, points, acceptsFrame } from '../market/frames.js'
import { lineControls } from './line-controls.js'
import { aiLayer } from './ai-layer.js'
import { graph } from '../web/chart.js'

const $ = (id) => document.getElementById(id)
const counts = { one: 1, pair: 2, stack: 2, three: 3, quad: 4 }
const label = (f) =>
  points(f)
    ? points(f) + '点'
    : f === '1Dutc'
      ? '1日'
      : f.replace('m', '分').replace('H', '小时')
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

// The active pane alone controls the order ticket.
export function workspace({ focus, subscribe, locked, instrument, dispatch }) {
  const grid = $('grid')
  const template = $('plot').cloneNode(true)
  const panes = []
  let historyId,
    history = []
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
    Object.hasOwn(durations, saved?.frames?.[i]) || points(saved?.frames?.[i])
      ? saved.frames[i]
      : f,
  )
  const active = () => panes[selected]
  const views = () => panes.slice(0, counts[layout])
  const groups = ['local', 'none', 'red', 'blue', 'green']
  const channels = new BroadcastChannel('pulse.workspace')
  const ids = frames.map((_, i) => saved?.ids?.[i])
  const group = frames.map((_, i) =>
    groups.includes(saved?.group?.[i]) ? saved.group[i] : 'local',
  )
  const links = {
    symbol: true,
    frame: false,
    cursor: true,
    drawing: true,
    ...saved?.links,
  }
  const styles = frames.map((_, i) => saved?.styles?.[i])
  const kinds = frames.map((_, i) => !!saved?.lines?.[i])
  const presetsKey = 'desk.presets.v1'
  const snapshot = () => ({
    layout,
    ratios,
    frames,
    selected,
    ids,
    group,
    links,
    id: ids[selected],
    lines: kinds,
    styles,
    zen: document.body.classList.contains('zen'),
  })
  function remember() {
    save(key, snapshot())
  }
  function drawKey(i) {
    const g = links.drawing ? group[i] : 'none'
    if (g === 'local') return 'draw.v1.' + ids[i]
    return 'draw.group.' + (g === 'none' ? key + '.' + i : g) + '.' + ids[i]
  }
  function loadShapes(p, i) {
    const items = read(drawKey(i))
    p.chart.setShapes(Array.isArray(items) ? items : [])
  }
  function drawShapes(i, next) {
    const name = drawKey(i)
    save(name, next)
    views().forEach((p, j) => {
      if (drawKey(j) === name) p.chart.setShapes(next)
    })
  }
  window.addEventListener('storage', (e) => {
    views().forEach((p, i) => {
      if (e.key === drawKey(i)) loadShapes(p, i)
    })
  })
  function send(i, type, value) {
    const g = group[i]
    if (links[type] && g !== 'none' && g !== 'local')
      channels.postMessage({ g, type, value })
  }
  function link(g, type, value, origin = -1) {
    if (g === 'none' || !links[type]) return
    let changed = false
    group.forEach((_, j) => {
      const p = panes[j]
      if (j === origin || group[j] !== g) return
      if (type === 'cursor') {
        if (!p || p.plot.hidden) return
        const seconds = durations[p.frame]
        p.chart.followCursor(
          value
            ? seconds
              ? Math.floor(value / seconds) * seconds
              : value
            : null,
        )
      }
      if (type === 'symbol' && ids[j] !== value && instrument(value)) {
        ids[j] = value
        changed = true
      }
      if (
        type === 'frame' &&
        frames[j] !== value &&
        (Object.hasOwn(durations, value) || points(value))
      ) {
        frames[j] = value
        changed = true
      }
    })
    return changed
  }
  channels.onmessage = ({ data: { g, type, value } }) => {
    if (!groups.slice(2).includes(g) || locked()) return
    if (link(g, type, value)) sync()
  }
  function cursor(origin, time) {
    const i = panes.indexOf(origin)
    if (origin.time === time) return
    origin.time = time
    link(group[i], 'cursor', time, i)
    send(i, 'cursor', time)
  }
  function setZen(value) {
    document.body.classList.toggle('zen', value)
    $('zen').textContent = value ? '退出专注' : '专注'
  }
  setZen(!!saved?.zen)
  $('zen').onclick = () => {
    setZen(!document.body.classList.contains('zen'))
    remember()
  }
  $('group').onchange = () => {
    if (locked()) {
      $('group').value = group[selected]
      return
    }
    group[selected] = $('group').value
    loadShapes(active(), selected)
    display()
  }
  function linked(type, value) {
    link(group[selected], type, value, selected)
    send(selected, type, value)
  }
  function restore(preset) {
    if (
      !Object.hasOwn(counts, preset.layout) ||
      !preset.ids.every((id) => instrument(id))
    )
      return
    layout = preset.layout
    expanded = false
    selected = preset.selected
    Object.assign(links, preset.links)
    Object.assign(ratios, preset.ratios)
    for (const i of frames.keys()) {
      frames[i] = preset.frames[i]
      ids[i] = preset.ids[i]
      group[i] = preset.group[i]
      kinds[i] = preset.lines[i]
      styles[i] = preset.styles[i]
      const p = panes[i]
      if (p) {
        if (p.chart.isLine !== kinds[i]) p.chart.switchKind()
        if (styles[i]) p.chart.setVisibility(styles[i])
        styles[i] = p.chart.visible
        p.id = null
      }
    }
    setZen(preset.zen)
    sync()
  }
  function presets() {
    const data = read(presetsKey) || []
    $('presetList').replaceChildren()
    for (const { name, state } of data) {
      const row = document.createElement('div')
      row.className = 'deskRow'
      const title = document.createElement('span')
      title.textContent = name
      const use = document.createElement('button')
      use.textContent = '切换'
      use.onclick = () => {
        $('deskDialog').close()
        if (!locked()) restore(state)
      }
      const del = document.createElement('button')
      del.textContent = '删除'
      del.onclick = () => {
        save(
          presetsKey,
          data.filter((item) => item.name !== name),
        )
        presets()
      }
      row.append(title, use, del)
      $('presetList').append(row)
    }
  }
  $('deskOpen').onclick = () => {
    if (locked() || !asset) return
    $('deskNotice').textContent = ''
    $('links').replaceChildren()
    for (const [k, name] of Object.entries({
      symbol: '品种',
      frame: '周期',
      cursor: '十字光标',
      drawing: '画线',
    })) {
      const label = document.createElement('label'),
        box = document.createElement('input')
      box.type = 'checkbox'
      box.name = k
      box.checked = links[k]
      box.onchange = () => {
        links[k] = box.checked
        if (k === 'drawing') views().forEach(loadShapes)
        remember()
      }
      label.append(name, box)
      $('links').append(label)
    }
    presets()
    $('deskDialog').showModal()
  }
  $('deskClose').onclick = () => $('deskDialog').close()
  $('saveDesk').onclick = () => {
    const name = $('presetName').value.trim()
    const data = read(presetsKey) || []
    if (!name || data.some((item) => item.name === name)) {
      $('deskNotice').textContent = '请输入未使用的布局名称'
      return
    }
    save(presetsKey, [...data, { name, state: snapshot() }])
    $('presetName').value = ''
    $('deskNotice').textContent = '已保存 ' + name
    presets()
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
    const pane = { plot, tools, elements, layer: aiLayer(plot) }
    panes.push(pane)
    if (!observer)
      pane.controls = lineControls(pane, (...args) => {
        if (active() === pane && pane.id === asset.id) return dispatch(...args)
      })
    pane.chart = graph({
      elements,
      onStudies: () => {
        pane.queue = null
        sync()
      },
      geometry: pane.controls?.position,
      visibilityKey: !slot && !i ? undefined : key + '.ind.' + i,
      onCursor: (time) => cursor(pane, time),
      onShapes: (items) => drawShapes(i, items),
    })
    if (kinds[i]) pane.chart.switchKind()
    if (styles[i]) pane.chart.setVisibility(styles[i])
    styles[i] = pane.chart.visible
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
    if (ids[i] !== asset.id) sync()
    else display()
  }
  function setFrame(f) {
    if (locked() || frames[selected] === f) return
    frames[selected] = f
    linked('frame', f)
    sync()
  }
  let updatePoint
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
    updatePoint ??= pointControl($('frames'), setFrame)
    updatePoint(instrument(ids[selected]), frames[selected])
    $('group').value = group[selected]
    $('group').style.color =
      { red: '#ff808a', blue: '#90baff', green: '#46dbaf' }[group[selected]] ||
      ''
    focus(frames[selected], ids[selected])
    remember()
  }
  function showLevels() {
    for (const p of views()) {
      const items = p.id === asset?.id ? levels : []
      p.chart.levels(items)
      p.controls?.render(items)
    }
  }
  function sync(next) {
    if (!asset) {
      for (const i of ids.keys()) if (!instrument(ids[i])) ids[i] = next.id
    } else if (next) {
      ids[selected] = next.id
      linked('symbol', next.id)
    }
    if (asset?.id !== ids[selected]) levels = []
    asset = instrument(ids[selected])
    while (panes.length < counts[layout]) add(panes.length)
    for (const [i, p] of panes.entries()) {
      if (i >= counts[layout]) {
        p.id = null
        continue
      }
      const item = instrument(ids[i])
      if (points(frames[i]) && !acceptsFrame(item, frames[i])) frames[i] = '1H'
      const f = frames[i]
      if (p.id === item.id && p.frame === f) continue
      p.pendingLocation = null
      p.queue = null
      p.frame = f
      p.id = item.id
      p.precision = item.precision
      p.plot.dataset.symbol = item.id
      p.plot.dataset.frame = f
      p.chart.change(item.symbol, label(f), item.precision, durations[f] ?? 0)
      if (p.id === historyId) p.chart.setFills(history)
      loadShapes(p, i)
      p.layer.select(p.id, p.frame, p.chart)
    }
    pending.clear()
    display()
    showLevels()
    subscribe(
      [active(), ...views().filter((p) => p !== active())].map(
        ({ id, frame, chart }) => ({ id, frame, studies: chart.params() }),
      ),
    )
  }
  $('layout').onchange = () => {
    if (locked()) {
      $('layout').value = layout
      return
    }
    layout = $('layout').value
    if (selected >= counts[layout]) selected = 0
    expanded = false
    sync()
  }
  $('kind').onclick = () => {
    kinds[selected] = active().chart.switchKind()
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
    if (full && p.pendingLocation) {
      p.chart.locate(p.pendingLocation)
      p.pendingLocation = null
    }
  }
  document.addEventListener('visibilitychange', () =>
    views().forEach(paintPending),
  )
  function flush() {
    scheduled = false
    for (const { id, frame, full, bars, profile } of pending.values()) {
      for (const p of views())
        if (p.frame === frame && p.id === id && p.chart.profile() === profile) {
          if (full || !p.queue) p.queue = { bars: new Map(), full }
          for (const [time, b] of bars) p.queue.bars.set(time, b)
          paintPending(p)
        }
    }
    pending.clear()
  }
  function describe() {
    return {
      window: Number(slot),
      layout,
      selected: selected + 1,
      expanded,
      panes: views().map((p, i) => ({
        pane: i + 1,
        id: p.id,
        frame: p.frame,
        ready: p.chart.ready,
        hidden: p.plot.hidden,
        indicators: Object.fromEntries(
          Object.entries(p.chart.visible.config).filter(
            ([k]) => p.chart.visible[k],
          ),
        ),
        layer: p.layer.state(),
      })),
    }
  }
  function command(action, args) {
    if (action === 'state') return { data: describe() }
    const i = args.pane === undefined ? selected : args.pane - 1
    const p = views()[i]
    if (!p) return { error: 'PANE_NOT_FOUND' }
    if (action === 'screenshot') {
      if (
        document.hidden ||
        p.plot.hidden ||
        !p.chart.ready ||
        !p.plot.clientWidth
      )
        return { error: 'CHART_NOT_READY' }
      return {
        data: {
          window: Number(slot),
          pane: i + 1,
          id: p.id,
          frame: p.frame,
          png: p.layer.screenshot(),
        },
      }
    }
    if (
      locked() ||
      active().chart.drawing ||
      document.activeElement?.matches('input,textarea,[contenteditable=true]')
    )
      return { error: 'CHART_BUSY' }
    if (action === 'set_layout') {
      layout = args.layout
      expanded = false
      if (selected >= counts[layout]) selected = 0
      args.panes?.forEach((item, index) => {
        ids[index] = item.id
        frames[index] = item.frame
      })
      sync()
    } else if (action === 'open' || action === 'set_timeframe') {
      if (args.id) ids[i] = args.id
      if (args.frame) frames[i] = args.frame
      sync()
    } else if (action === 'set_indicator') {
      const { key, enabled, params, colors, width } = args
      const config = { ...p.chart.visible.config }
      const prev = config[key]
      config[key] = {
        ...prev,
        params: params ?? prev.params,
        colors: colors ?? prev.colors,
        width: width ?? prev.width,
      }
      const before = p.chart.profile()
      p.chart.setVisibility({ [key]: enabled, config })
      save(p.chart.visibilityKey || 'chart.visibility.v1', p.chart.visible)
      if (before !== p.chart.profile()) p.chart.onStudies()
      else remember()
    } else if (
      [
        'draw_line',
        'draw_zone',
        'add_marker',
        'set_layer',
        'clear_drawings',
      ].includes(action)
    ) {
      if (
        action !== 'set_layer' &&
        (p.id !== args.id || p.frame !== args.frame)
      )
        return { error: 'CHART_CHANGED' }
      return p.layer.command(action, args)
    } else return { error: 'UNKNOWN_CHART_ACTION' }
    return { data: describe() }
  }
  return {
    command,
    active,
    sync,
    initialId: saved?.id || (observer ? read('desk.v1.primary')?.id : null),
    setFrame,
    receive(id, frame, d) {
      const profile = d.profile || ''
      const route = id + ':' + frame + profile
      if (d.error)
        for (const p of views())
          if (p.frame === frame && p.id === id) {
            p.elements.loading.textContent = d.error
            p.elements.loading.hidden = false
          }
      if (!d.bars && !d.patch) return
      if (d.bars || !pending.has(route))
        pending.set(route, {
          id,
          frame,
          profile,
          full: !!d.bars,
          bars: new Map(),
        })
      const queue = pending.get(route)
      for (const row of d.bars || d.patch) queue.bars.set(row.time, row)
      if (!scheduled) {
        scheduled = true
        requestAnimationFrame(flush)
      }
    },
    remember,
    locateDaily(ms) {
      if (locked()) return false
      frames[selected] = '1Dutc'
      sync()
      active().pendingLocation = ms
      return true
    },
    fills(id, items) {
      if (!items.length) for (const p of panes) p.pendingLocation = null
      historyId = id
      history = items
      for (const p of panes) p.chart.setFills(p.id === id ? items : [])
    },
    levels(next) {
      levels = next
      showLevels()
    },
    priceForY: (y) => active().chart.priceForY(y),
    yForPrice: (y) => active().chart.yForPrice(y),
  }
}
