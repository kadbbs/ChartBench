import { loadVisibility } from './indicators.js'
import {
  createChart,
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
const colors = {
  ma7: '#f4bb54',
  ma25: '#aa8aff',
  ma99: '#549cff',
  dif: '#ffae4b',
  dea: '#599aff',
}
const clock = (t) =>
  new Date((t + 28800) * 1000).toISOString().slice(0, 16).replace('T', ' ')
export function graph({
  elements,
  visibilityKey,
  onCursor,
  onShapes,
  geometry,
} = {}) {
  const el = (id) => (elements ? elements[id] : document.getElementById(id))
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
    localization: { timeFormatter: clock },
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
  const series = {}
  const averages = ['ma7', 'ma25', 'ma99']
  for (const key of averages)
    series[key] = chart.addSeries(LineSeries, {
      ...plain,
      color: colors[key],
      lineWidth: 1,
    })
  series.volume = chart.addSeries(
    HistogramSeries,
    { ...plain, priceFormat: { type: 'volume' } },
    1,
  )
  series.macd = chart.addSeries(HistogramSeries, plain, 2)
  for (const key of ['dif', 'dea'])
    series[key] = chart.addSeries(
      LineSeries,
      { ...plain, color: colors[key], lineWidth: 1 },
      2,
    )
  const panes = chart.panes()
  panes.forEach((p, i) => p.setStretchFactor([64, 16, 20][i]))
  let symbol,
    frame,
    precision,
    head,
    hover,
    rows = new Map(),
    mode = false
  const visible = loadVisibility(visibilityKey)
  const group = { volume: 'vol', dif: 'macd', dea: 'macd' }
  const enabled = (k) => visible[group[k] ?? k]
  let activeAverages
  function setVisibility(changes) {
    Object.assign(visible, changes)
    activeAverages = averages.filter(enabled)
    for (const [key, item] of Object.entries(series)) {
      if (!((group[key] ?? key) in changes)) continue
      if (averages.includes(key)) item.applyOptions({ visible: enabled(key) })
      if (rows.size)
        item.setData(
          enabled(key)
            ? Array.from(rows.values(), (b) => pointFor(key, b))
            : [],
        )
    }
    panes[1].setVisible(visible.vol)
    panes[2].setVisible(visible.macd)
    el('vol').hidden = !visible.vol
    el('macd').hidden = !visible.macd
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
      colors[k] +
      '">' +
      k.toUpperCase() +
      ' ' +
      f(b[k]) +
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
        'MACD (12, 26, 9)　' +
        tag('dif') +
        tag('dea') +
        '<span class="' +
        (b.macd >= 0 ? 'up' : 'down') +
        '">' +
        f(b.macd) +
        '</span>'
  }
  let syncing = false
  function followCursor(time) {
    const b = time && rows.get(time)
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
    el('vol').style.top = panes[0].getHeight() + 6 + 'px'
    el('macd').style.top =
      panes[0].getHeight() + (visible.vol ? panes[1].getHeight() : 0) + 7 + 'px'
    paint()
  }
  const observer = new ResizeObserver(position)
  panes.forEach((p) => {
    if (p.getHTMLElement()) observer.observe(p.getHTMLElement())
  })
  const ts = chart.timeScale()
  function reset() {
    chart.priceScale('right').applyOptions({ autoScale: true })
    ts.applyOptions({ barSpacing: 9, rightOffset: 6 })
    ts.scrollToPosition(6, false)
  }
  function pointFor(k, b) {
    const point = { time: b.time, value: b[k] }
    if (k === 'volume') point.color = (b.close >= b.open ? up : down) + '9c'
    if (k === 'macd') point.color = (b.macd >= 0 ? up : down) + 'c0'
    return point
  }
  function apply(data, full) {
    const initial = !head
    const put = (s, convert) =>
      full
        ? s.setData(data.map(convert))
        : data.forEach((b) => s.update(convert(b)))
    if (full) {
      rows.clear()
      hover = null
    }
    for (const b of data) {
      rows.set(b.time, b)
      head = b
    }
    put(candle, (b) => b)
    put(line, (b) => ({ time: b.time, value: b.close }))
    for (const [k, s] of Object.entries(series))
      if (enabled(k)) put(s, (b) => pointFor(k, b))
    if (full) {
      if (initial || !elements) reset()
      requestAnimationFrame(position)
    }
    if (!hover || hover.time === head.time) text(head)
    if (shapes.length) paint()
    else geometry?.()
    if (rows.size > 1200) {
      const keep = Array.from(rows.values()).slice(-600)
      apply(keep, true)
    }
    el('loading').hidden = true
  }
  const svg = el('draw'),
    tools = el('tools')
  let shapes = [],
    start,
    tool = 0,
    hidden = false,
    preview
  // Desktop drawings use UTC seconds so the same anchors survive a frame or history change.
  let interval
  function xCoord(anchor) {
    if (!interval) return ts.logicalToCoordinate(anchor.x)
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
      x: interval ? head.time + (x - rows.size + 1) * interval : x,
      y: (mode ? line : candle).coordinateToPrice(e.offsetY),
    }
  }
  function paint() {
    geometry?.()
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
    if (shapes.length) requestAnimationFrame(paint)
    else geometry?.()
  })
  el('plot').addEventListener('wheel', () => {
    if (shapes.length) requestAnimationFrame(paint)
    else geometry?.()
  })
  select(0)
  const tradeLines = new Map()
  function levels(items) {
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
    levels,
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
    canMarkPrice: (x) => !tool && head && x >= 0 && x < ts.width(),
    priceForY: (y) =>
      y >= 0 && y < panes[0].getHeight()
        ? (mode ? line : candle).coordinateToPrice(y)
        : null,
    apply,
    reset,
    visible,
    change(s, t, p, seconds) {
      interval = seconds
      symbol = s
      frame = t
      precision = p
      shapes = []
      select(0)
      head = hover = null
      rows.clear()
      for (const item of [candle, line, ...Object.values(series)]) {
        item.setData([])
        if (item !== series.volume)
          item.applyOptions({
            priceFormat: { type: 'price', precision: p, minMove: 10 ** -p },
          })
      }
      for (const id of ['legend', 'vol', 'macd']) el(id).textContent = ''
      el('loading').hidden = false
      el('loading').textContent = '正在获取行情…'
    },
    switchKind() {
      mode = !mode
      candle.applyOptions({ visible: !mode })
      line.applyOptions({ visible: mode })
      return mode
    },
    setVisibility,
    save() {
      const a = document.createElement('a')
      a.href = chart.takeScreenshot().toDataURL()
      a.download = symbol + '-' + frame + '.png'
      a.click()
    },
  }
}
