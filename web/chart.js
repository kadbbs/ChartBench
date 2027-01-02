import { comboLayers, stcBand, hullColor, stcColor } from './trend.js'
import { pluginCharts } from './plugins.js'
import { countdown } from './countdown.js'
import { studies, profile } from '../market/studies.js'
import { loadVisibility } from './indicators.js'
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  CrosshairMode,
} from 'lightweight-charts'
import {
  createElement,
  Crosshair,
  TrendingUp,
  Minus,
  Square,
  MoveUpRight,
  Undo2,
  Eye,
  Trash2,
  Type,
} from 'lucide'

const up = '#21c4a0',
  down = '#fa526b',
  grid = '#1f2632'
const clock = (t) =>
  new Date((t + 28800) * 1000).toISOString().slice(0, 16).replace('T', ' ')
export function graph({
  elements,
  visibilityKey,
  onCursor,
  onShapes,
  geometry,
  onStudies,
} = {}) {
  const el = (id) => (elements ? elements[id] : document.getElementById(id))
  let interval
  const chart = createChart(el('chart'), {
    autoSize: true,
    layout: {
      background: { color: '#10141c' },
      textColor: '#96a2b7',
      fontSize: 11,
      panes: {
        separatorColor: '#303747',
        separatorHoverColor: '#527bbc',
        enableResize: true,
      },
    },
    grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    crosshair: { mode: CrosshairMode.Normal },
    localization: {
      timeFormatter: (t) =>
        interval === 0
          ? new Date((t + 28800) * 1000)
              .toISOString()
              .slice(0, 19)
              .replace('T', ' ')
          : clock(t),
    },
    rightPriceScale: {
      borderColor: '#272e3b',
      minimumWidth: 68,
      scaleMargins: { top: 0.18, bottom: 0.08 },
    },
    timeScale: {
      timeVisible: true,
      borderColor: '#272e3b',
      barSpacing: 9,
      rightOffset: 6,
      tickMarkFormatter: (t, type) =>
        type >= 3 ? clock(t).slice(11) : clock(t).slice(5, 10),
    },
  })
  const plain = {
    lastValueVisible: false,
    priceLineVisible: false,
    crosshairMarkerVisible: false,
  }
  const candle = chart.addSeries(CandlestickSeries, {
    upColor: up,
    downColor: down,
    wickUpColor: up,
    wickDownColor: down,
    borderVisible: false,
  })
  const line = chart.addSeries(LineSeries, {
    visible: false,
    color: '#6194ff',
    lineWidth: 2,
  })
  const series = {},
    colors = {},
    group = {},
    labels = {}
  const sub = ['vol', 'macd', 'rsi', 'kdj', 'atr', 'stc']
  const visible = loadVisibility(visibilityKey)
  let symbol,
    frame,
    precision,
    head,
    hover,
    rows = new Map(),
    mode = false
  const enabled = (k) => visible[group[k]]
  const params = () =>
    Object.fromEntries(
      Object.keys(studies)
        .filter((k) => visible[k])
        .map((k) => [k, visible.config[k].params]),
    )
  const plugins = pluginCharts(chart, el('plot'), () =>
    [...rows.values()].slice(-600),
  )
  let signature, activeAverages
  const panes = chart.panes(),
    extra = new Map()
  panes[0].setStretchFactor(64)
  function ensure(k) {
    const [, , lines] = studies[k]
    if (series[lines[0]]) return
    const index = sub.includes(k) ? chart.panes().length : 0
    for (const key of lines) {
      group[key] = k
      const hist = key === 'volume' || key === 'macd'
      series[key] = chart.addSeries(
        hist ? HistogramSeries : LineSeries,
        {
          ...plain,
          ...(key === 'volume' ? { priceFormat: { type: 'volume' } } : {}),
          ...(!hist ? { lineWidth: 1 } : {}),
        },
        index,
      )
      if (precision !== undefined) format(series[key], key)
    }
    if (index) {
      const pane = chart.panes()[index]
      panes.push(pane)
      if (k === 'stc') stcBand(pane, series.stc)
      pane.setStretchFactor(k === 'vol' ? 16 : 20)
      const label = ['vol', 'macd'].includes(k)
        ? el(k)
        : document.createElement('div')
      if (!label.parentElement) {
        label.className = 'pane-vol study-' + k
        el('plot').append(label)
      }
      extra.set(k, { pane, label })
      if (pane.getHTMLElement()) observer.observe(pane.getHTMLElement())
    }
  }
  function format(item, key) {
    if (key === 'volume') return
    const p = ['rsi', 'kdj', 'stc'].includes(group[key]) ? 2 : precision
    item.applyOptions({
      priceFormat: { type: 'price', precision: p, minMove: 10 ** -p },
    })
  }
  function setVisibility(changes) {
    const previous = { ...visible }
    const next = loadVisibility(null, { ...visible, ...changes })
    Object.assign(visible, next)
    signature = profile(params())
    for (const [k, [name, , lines]] of Object.entries(studies)) {
      if (visible[k] || ['vol', 'macd'].includes(k)) ensure(k)
      const opt = visible.config[k]
      labels[k] =
        name + (opt.params.length ? ' (' + opt.params.join(', ') + ')' : '')
      lines.forEach((key, i) => {
        colors[key] = opt.colors[i]
        if (!series[key] || (!(k in changes) && !changes.config)) return
        const restyle =
          changes === visible ||
          JSON.stringify(opt) !== JSON.stringify(previous.config[k])
        if (changes !== visible && !restyle && previous[k] === visible[k])
          return
        series[key].applyOptions({
          visible: visible[k],
          color: colors[key],
          lineWidth: key === 'dkxD' || key === 'dkxK' ? 2 : opt.width,
        })
        if (
          rows.size &&
          (previous[k] !== visible[k] ||
            k === 'combo' ||
            k === 'stc' ||
            key === 'volume' ||
            key === 'macd')
        )
          series[key].setData(
            visible[k]
              ? Array.from(rows.values(), (b) => pointFor(key, b))
              : [],
          )
      })
      const item = extra.get(k)
      if (item) {
        item.pane.setVisible(visible[k])
        item.label.hidden = !visible[k]
      }
    }
    if (
      rows.size &&
      !mode &&
      (previous.combo !== visible.combo || (visible.combo && changes.config))
    )
      candle.setData(Array.from(rows.values(), candlePoint))
    if (!visible.stc) alertNode.hidden = true
    plugins.configure(visible.plugins)
    activeAverages = Object.keys(series).filter(
      (k) => enabled(k) && !sub.includes(group[k]),
    )
    if ('grid' in changes)
      chart.applyOptions({
        grid: {
          vertLines: { visible: visible.grid },
          horzLines: { visible: visible.grid },
        },
      })
    requestAnimationFrame(position)
    text(hover || head)
  }
  function text(b) {
    if (!b) return
    const f = (v) => v?.toFixed(precision) ?? '—'
    const cls = b.close >= b.open ? 'up' : 'down'
    const tag = (k) =>
      '<span style="color:' +
      (k === 'mhull' || k === 'shull'
        ? hullColor(b, visible.config.combo)
        : colors[k]) +
      '">' +
      (group[k]?.startsWith('ma') && group[k] !== 'macd'
        ? 'MA' + visible.config[group[k]].params[0]
        : k === 'ema' || k === 'vwap'
          ? labels[k]
          : ({
              upper: 'BOLL 上',
              mid: '中',
              lower: '下',
              dkxD: 'DKX D',
              dkxK: 'DKX K',
            }[k] ?? k.toUpperCase())) +
      ' ' +
      (['kdj', 'rsi'].includes(group[k])
        ? (b[k]?.toFixed(2) ?? '—')
        : f(b[k])) +
      '</span>'
    if (elements && el('legend').dataset.time !== String(b.time))
      el('legend').dataset.time = b.time
    el('legend').innerHTML =
      '<b>' +
      symbol +
      ' · ' +
      frame +
      '　</b>' +
      ['open', 'high', 'low', 'close']
        .map(
          (k, i) =>
            '开高低收'[i] + ' <span class="' + cls + '">' + f(b[k]) + '</span>',
        )
        .join('') +
      '<span class="' +
      cls +
      '">' +
      (b.change > 0 ? '+' : '') +
      b.change.toFixed(2) +
      '%</span>' +
      (activeAverages.length ? '<br>' + activeAverages.map(tag).join('') : '')
    if (visible.vol)
      el('vol').innerHTML =
        '成交量 <span class="' +
        cls +
        '">' +
        b.volume.toLocaleString('en-US', { maximumFractionDigits: 3 }) +
        '</span>'
    if (visible.macd)
      el('macd').innerHTML =
        labels.macd +
        '　' +
        tag('dif') +
        tag('dea') +
        '<span class="' +
        (b.macd >= 0 ? 'up' : 'down') +
        '">' +
        f(b.macd) +
        '</span>'
    for (const [key, { label }] of extra)
      if (visible[key] && !['vol', 'macd'].includes(key))
        label.innerHTML =
          labels[key] +
          '　' +
          (key === 'kdj'
            ? studies[key][2].map(tag).join(' ')
            : '<span style="color:' +
              (key === 'stc' ? stcColor(b, visible.config.stc) : colors[key]) +
              '">' +
              (key === 'rsi' || key === 'stc'
                ? (b[key]?.toFixed(2) ?? '—')
                : f(b[key])) +
              '</span>')
  }
  let syncing = false
  function followCursor(time) {
    const b = time && rows.get(interval ? time : bucket(time * 1000))
    if (b === hover) return
    syncing = true
    try {
      if (b) chart.setCrosshairPosition(b.close, b.time, mode ? line : candle)
      else chart.clearCrosshairPosition()
      hover = b
      text(b || head)
    } finally {
      syncing = false
    }
  }
  chart.subscribeCrosshairMove((e) => {
    if (!syncing && e.sourceEvent) onCursor?.(e.time)
    const b = rows.get(e.time)
    if (b !== hover) {
      hover = b
      text(b || head)
    }
  })
  function position() {
    el('draw').style.height = panes[0].getHeight() + 'px'
    for (const [k, { pane, label }] of extra) {
      if (!visible[k]) continue
      let y = 0
      for (const p of chart.panes()) {
        if (p === pane) break
        y += p.getHeight() + 1
      }
      label.style.top = y + 6 + 'px'
    }
    paint()
  }
  const observer = new ResizeObserver(position)
  panes.forEach((p) => {
    if (p.getHTMLElement()) observer.observe(p.getHTMLElement())
  })
  const ts = chart.timeScale()
  comboLayers(panes[0], ts, rows, visible, (p) =>
    (mode ? line : candle).priceToCoordinate(p),
  )
  const alertNode = document.createElement('span')
  alertNode.className = 'stcNotice'
  alertNode.setAttribute('role', 'status')
  alertNode.hidden = true
  el('plot').append(alertNode)
  let alerted, alertTimer
  function notifySTC(b) {
    if (!visible.stc || !b.stcAlert || b.time === alerted) return
    alerted = b.time
    alertNode.hidden = false
    alertNode.style.color = visible.config.stc.colors[b.stcAlert > 0 ? 0 : 1]
    alertNode.textContent =
      symbol + ' · STC ' + (b.stcAlert > 0 ? 'Green' : 'Red')
    clearTimeout(alertTimer)
    alertTimer = setTimeout(() => (alertNode.hidden = true), 6000)
  }
  function candlePoint(b) {
    if (!visible.combo || !b.utSignal) return b
    const color = visible.config.combo.colors[b.utSignal > 0 ? 2 : 3]
    return { ...b, color, wickColor: color }
  }
  let levelPrices = []
  const timer = countdown(el('plot'), () => ({
    y: head ? (mode ? line : candle).priceToCoordinate(head.close) : null,
    height: panes[0].getHeight(),
    right: chart.priceScale('right').width(),
    levels: levelPrices.map((price) =>
      (mode ? line : candle).priceToCoordinate(price),
    ),
  }))
  panes[0].attachPrimitive({ updateAllViews: timer.position })
  function reset() {
    chart.priceScale('right').applyOptions({ autoScale: true })
    ts.applyOptions({ barSpacing: 9, rightOffset: 6 })
    ts.scrollToPosition(6, false)
  }
  function pointFor(k, b) {
    const point = { time: b.time, value: b[k] }
    if (k === 'mhull' || k === 'shull')
      point.color = hullColor(b, visible.config.combo) + '80'
    if (k === 'stc') point.color = stcColor(b, visible.config.stc)
    if (k === 'volume')
      point.color = visible.config.vol.colors[b.close >= b.open ? 0 : 1] + '9c'
    if (k === 'macd')
      point.color = visible.config.macd.colors[b.macd >= 0 ? 2 : 3] + 'c0'
    return point
  }
  let fills = [],
    markers,
    markerSeries
  const pointTimes = []
  function pointIndex(time) {
    let lo = 0,
      hi = pointTimes.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pointTimes[mid] <= time) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }
  const bucket = (ms) =>
    interval
      ? Math.floor(ms / 1000 / interval) * interval
      : pointTimes[pointIndex(ms / 1000)]
  function paintFills() {
    if (!fills.length && !markers) return
    const target = mode ? line : candle
    if (markerSeries !== target) {
      markers?.detach()
      markerSeries = target
      markers = createSeriesMarkers(target, [], { autoScale: false })
    }
    const grouped = new Map()
    for (const fill of fills) {
      const time = bucket(fill.time)
      if (!rows.has(time)) continue
      const key = time + fill.action
      const item = grouped.get(key)
      if (item) {
        item.text = fill.action + ' ×' + ++item.count
        continue
      }
      grouped.set(key, {
        time,
        count: 1,
        text: fill.action,
        color: fill.buy ? up : down,
        shape: fill.buy ? 'arrowUp' : 'arrowDown',
        position: fill.buy ? 'belowBar' : 'aboveBar',
        size: 1,
      })
    }
    markers.setMarkers([...grouped.values()])
    el('plot').dataset.fills = grouped.size
  }
  function apply(data, full) {
    const prevTime = head?.time
    const initial = !head
    const primary = mode ? line : candle
    const pricePoint = (b) =>
      mode ? { time: b.time, value: b.close } : candlePoint(b)
    if (full) {
      rows.clear()
      pointTimes.length = 0
      hover = null
      head = null
      primary.setData(data.map(pricePoint))
      for (const [k, s] of Object.entries(series))
        if (enabled(k)) s.setData(data.map((b) => pointFor(k, b)))
    }
    // A volume-only change shouldn't invalidate every price study in every pane.
    for (const b of data) {
      if (!full) {
        const old = head?.time === b.time ? head : null
        notifySTC(b)
        const priceChanged = !old || old.close !== b.close
        if (
          priceChanged ||
          (!mode &&
            (old.utSignal !== b.utSignal ||
              old.open !== b.open ||
              old.low !== b.low ||
              old.high !== b.high))
        )
          primary.update(pricePoint(b))
        const flip = old && old.close >= old.open !== b.close >= b.open
        for (const [k, s] of Object.entries(series)) {
          if (
            enabled(k) &&
            (!old ||
              b[k] !== old[k] ||
              (k === 'stc' && b.stcUp !== old.stcUp) ||
              (k === 'shull' && b.mhull !== old.mhull) ||
              (k === 'volume' && flip))
          )
            s.update(pointFor(k, b))
        }
      }
      if (!interval && !rows.has(b.time)) pointTimes.push(b.time)
      rows.set(b.time, b)
      head = b
    }
    if (!head) {
      // A point feed sends an empty snapshot before re-anchoring.
      alerted = undefined
      alertNode.hidden = true
      plugins.clear()
      for (const { label } of extra.values()) label.textContent = ''
      el('loading').hidden = false
      el('loading').textContent = '等待实时成交…'
      for (const id of ['legend', 'vol', 'macd']) el(id).textContent = ''
      return
    }
    if (full || head?.time !== prevTime) {
      timer.set(head?.time, interval)
      paintFills()
    }
    if (initial) reset()
    if (full) {
      requestAnimationFrame(position)
    }
    if (!hover || hover.time === head.time) text(head)
    el('loading').hidden = true
    if (shapes.length || overlay) paint()
    else geometry?.()
    if (rows.size > 1200) {
      const keep = Array.from(rows.values()).slice(-600)
      return apply(keep, true)
    }
    plugins.update(data, full)
  }
  const svg = el('draw'),
    tools = el('tools')
  let overlay
  let shapes = [],
    start,
    tool = 0,
    hidden = false,
    preview
  // Desktop drawings use UTC seconds so the same anchors survive a frame or history change.
  function xCoord(anchor) {
    if (!interval) return ts.logicalToCoordinate(pointIndex(anchor.x))
    if (!head) return null
    const nearest = Math.floor(anchor.x / interval) * interval
    const base = ts.timeToIndex(nearest)
    const index =
      base == null
        ? rows.size - 1 + (anchor.x - head.time) / interval
        : base + (anchor.x - nearest) / interval
    return ts.logicalToCoordinate(index)
  }
  function point(e) {
    const x = ts.coordinateToLogical(e.offsetX)
    return {
      x: interval
        ? head.time + (x - rows.size + 1) * interval
        : pointTimes[
            Math.max(0, Math.min(pointTimes.length - 1, Math.round(x)))
          ],
      y: (mode ? line : candle).coordinateToPrice(e.offsetY),
    }
  }
  function paint() {
    geometry?.()
    overlay?.()
    if (hidden || (!shapes.length && !preview)) {
      svg.replaceChildren()
      return
    }
    svg.innerHTML = [...shapes, preview]
      .filter(Boolean)
      .map(({ a, b, k, label }) => {
        const x = xCoord(a),
          y = (mode ? line : candle).priceToCoordinate(a.y),
          u = xCoord(b),
          v = (mode ? line : candle).priceToCoordinate(b.y)
        if ([x, y, u, v].includes(null)) return ''
        const style = 'stroke="#6298ff" stroke-width="1.6"'
        if (k === 5)
          return (
            '<text x="' +
            x +
            '" y="' +
            y +
            '" fill="#8cb6ff" font-size="16">' +
            String(label).replace(/[<>&]/g, '') +
            '</text>'
          )
        if (k === 3)
          return (
            '<rect ' +
            style +
            ' x="' +
            Math.min(x, u) +
            '" y="' +
            Math.min(y, v) +
            '" width="' +
            Math.abs(u - x) +
            '" height="' +
            Math.abs(v - y) +
            '" fill="#548aff25"/>'
          )
        const angle = Math.atan2(v - y, u - x)
        return (
          '<line ' +
          style +
          ' x1="' +
          (k === 2 ? 0 : x) +
          '" y1="' +
          y +
          '" x2="' +
          (k === 2 ? '100%' : u) +
          '" y2="' +
          (k === 2 ? y : v) +
          '"/>' +
          (k === 4
            ? '<path d="M-10 -5L0 0L-10 5" fill="none" ' +
              style +
              ' transform="translate(' +
              u +
              ' ' +
              v +
              ') rotate(' +
              (angle * 180) / Math.PI +
              ')"/>'
            : '')
        )
      })
      .join('')
  }
  function select(k) {
    start = preview = null
    tool = k
    tools
      .querySelectorAll('button')
      .forEach((b, i) =>
        b.classList.toggle('active', i === k || (i === 7 && hidden)),
      )
    svg.style.pointerEvents = k ? 'all' : 'none'
    svg.style.height = panes[0].getHeight() + 'px'
    svg.style.cursor = 'crosshair'
    paint()
  }
  ;[
    Crosshair,
    TrendingUp,
    Minus,
    Square,
    MoveUpRight,
    Type,
    Undo2,
    Eye,
    Trash2,
  ].forEach((icon, i) => {
    const b = document.createElement('button')
    b.title = [
      '十字光标',
      '趋势线',
      '水平线',
      '矩形',
      '箭头',
      '文字',
      '撤销',
      '隐藏 / 显示',
      '清除绘图',
    ][i]
    b.append(createElement(icon))
    if (i === 1 || i === 6) tools.append(document.createElement('i'))
    tools.append(b)
    b.onclick = () => {
      if (i === 6) shapes.pop()
      if (i === 7) hidden = !hidden
      if (i === 8) shapes = []
      if (i === 6 || i === 8) onShapes?.(shapes)
      if (i < 6) hidden = false
      select(i < 6 ? i : 0)
    }
  })
  svg.onclick = (e) => {
    if (!head) return
    const b = point(e)
    if (!start && tool !== 2 && tool !== 5) {
      start = b
      return
    }
    const label = tool === 5 ? prompt('输入标注')?.replace(/[<>&]/g, '') : null
    if (tool !== 5 || label) shapes.push({ a: start || b, b, k: tool, label })
    onShapes?.(shapes)
    select(0)
  }
  svg.onpointermove = (e) => {
    if (start) {
      preview = { a: start, b: point(e), k: tool }
      paint()
    }
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') select(0)
  })
  ts.subscribeVisibleLogicalRangeChange(paint)
  el('plot').addEventListener('pointermove', () => {
    if (shapes.length || overlay) requestAnimationFrame(paint)
    else geometry?.()
  })
  el('plot').addEventListener('wheel', () => {
    if (shapes.length || overlay) requestAnimationFrame(paint)
    else geometry?.()
  })
  select(0)
  const tradeLines = new Map()
  function levels(items) {
    levelPrices = items.map((item) => Number(item.price))
    const keys = new Set(items.map((item) => item.key))
    for (const [key, pair] of tradeLines) {
      if (keys.has(key)) continue
      candle.removePriceLine(pair[0])
      line.removePriceLine(pair[1])
      tradeLines.delete(key)
    }
    for (const { key, price, title, color, lineStyle = 2 } of items) {
      const opts = {
        price: Number(price),
        title,
        color,
        lineWidth: 1,
        lineStyle,
        axisLabelVisible: true,
      }
      const pair = tradeLines.get(key)
      if (pair) pair.forEach((item) => item.applyOptions(opts))
      else
        tradeLines.set(key, [
          candle.createPriceLine(opts),
          line.createPriceLine(opts),
        ])
    }
  }
  setVisibility(visible)
  return {
    setOverlay(fn) {
      overlay = fn
    },
    get ready() {
      return !!head && el('loading').hidden
    },
    get drawing() {
      return !!tool
    },
    xForTime: (time) => xCoord({ x: time }),
    capture: () => chart.takeScreenshot(),
    setFills(list) {
      fills = list
      paintFills()
    },
    containsTime(ms) {
      return rows.has(bucket(ms))
    },
    locate(ms) {
      const time = bucket(ms)
      if (!rows.has(time)) return false
      const index = ts.timeToIndex(time)
      if (index == null) return false
      ts.setVisibleLogicalRange({ from: index - 45, to: index + 15 })
      followCursor(time)
      return true
    },
    levels,
    params,
    profile: () => signature,
    onStudies,
    visibilityKey,
    followCursor,
    get isLine() {
      return mode
    },
    setShapes(items) {
      shapes = items.slice()
      paint()
    },
    cancelTool() {
      select(0)
    },
    yForPrice: (price) => (mode ? line : candle).priceToCoordinate(+price),
    plotSize: () => ({ width: ts.width(), height: panes[0].getHeight() }),
    canMarkPrice: (x) => !tool && head && x >= 0 && x < ts.width(),
    priceForY: (y) =>
      y >= 0 && y < panes[0].getHeight()
        ? (mode ? line : candle).coordinateToPrice(y)
        : null,
    apply,
    reset,
    visible,
    change(s, t, p, seconds) {
      timer.set()
      interval = seconds
      symbol = s
      frame = t
      precision = p
      shapes = []
      fills = []
      paintFills()
      select(0)
      head = hover = null
      rows.clear()
      alerted = undefined
      alertNode.hidden = true
      plugins.clear()
      pointTimes.length = 0
      for (const item of [candle, line, ...Object.values(series)]) {
        item.setData([])
        format(
          item,
          Object.keys(series).find((k) => series[k] === item),
        )
      }
      for (const id of ['legend', 'vol', 'macd']) el(id).textContent = ''
      for (const { label } of extra.values()) label.textContent = ''
      el('loading').hidden = false
      el('loading').textContent = seconds
        ? '正在获取行情…'
        : '点数 K 线 · 等待实时成交…'
    },
    switchKind() {
      mode = !mode
      const next = mode ? line : candle
      next.setData(
        Array.from(rows.values(), (b) =>
          mode ? { time: b.time, value: b.close } : candlePoint(b),
        ),
      )
      ;(mode ? candle : line).setData([])
      candle.applyOptions({ visible: !mode })
      line.applyOptions({ visible: mode })
      paintFills()
      return mode
    },
    setVisibility,
    retryPlugins: plugins.retry,
    watchPlugin: plugins.watch,
    save() {
      const a = document.createElement('a')
      a.href = chart.takeScreenshot().toDataURL()
      a.download = symbol + '-' + frame + '.png'
      a.click()
    },
  }
}
