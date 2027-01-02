import { trendFields, validTrend } from '../market/studies.js'

export function trendControls(row, key, opt, node, set, notice) {
  row.classList.add('trendSettings')
  const details = node(row, 'details')
  node(
    details,
    'summary',
    key === 'combo' ? 'Hull 与 UT 参数、颜色' : '周期、平滑与颜色',
  )
  const grid = node(details, 'section')
  function field(name, value, range, change) {
    const label = node(grid, 'label', name)
    const choices = Array.isArray(range[0])
    const el = node(label, choices ? 'select' : 'input')
    el.setAttribute('aria-label', name)
    if (choices)
      range[0].forEach((text, i) => (node(el, 'option', text).value = i))
    else if (typeof value === 'string') el.type = 'color'
    else {
      el.type = 'number'
      el.min = range[0]
      el.max = range[1]
      el.step = range[2] ?? 1
    }
    el.value = value
    el.onchange = () => {
      if (
        !el.value ||
        !el.validity.valid ||
        change(el.type === 'color' ? el.value : +el.value) === false
      ) {
        el.value = value
        notice.textContent =
          key === 'combo'
            ? '请核对参数。Hull 实际周期须为 2–500，THMA 至少为 6。'
            : '请核对周期与平滑系数'
        return
      }
      value = el.value
      notice.textContent = ''
      set()
    }
  }
  trendFields[key].forEach(([name, ...range], i) => {
    field(name, opt.params[i], range, (x) => {
      const params = opt.params.slice()
      params[i] = x
      if (!validTrend(key, params)) return false
      opt.params = params
    })
  })
  if (key === 'combo') {
    field('Hull 趋势配色', +opt.trend, [['固定橙色', '随趋势变色']], (v) => {
      opt.trend = !!v
    })
    field('色带透明度 %', opt.transparency, [0, 100], (v) => {
      opt.transparency = v
    })
  }
  field(key === 'combo' ? 'Hull 线宽' : '线宽', opt.width, [1, 4], (v) => {
    opt.width = v
  })
  const names =
    key === 'combo'
      ? ['DKX D', 'DKX K', '上涨 / 买', '下跌 / 卖']
      : ['上涨', '下跌']
  names.forEach((name, i) =>
    field(name, opt.colors[i], [], (v) => {
      opt.colors[i] = v
    }),
  )
}

export function hullColor(b, opt) {
  return opt.trend ? opt.colors[b.mhull > b.shull ? 2 : 3] : '#ff9800'
}
export function stcColor(b, opt) {
  return opt.colors[b.stcUp ? 0 : 1] + 'cc'
}
function layer(pane, order, draw) {
  const renderer = {
    draw: (target) =>
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save()
        try {
          draw(context, mediaSize)
        } finally {
          context.restore()
        }
      }),
  }
  const views = [{ zOrder: () => order, renderer: () => renderer }]
  pane.attachPrimitive({ paneViews: () => views })
}
export function stcBand(pane, series) {
  series.applyOptions({
    autoscaleInfoProvider: () => ({
      priceRange: { minValue: 0, maxValue: 100 },
    }),
  })
  layer(pane, 'bottom', (ctx, { width }) => {
    const top = series.priceToCoordinate(75),
      bottom = series.priceToCoordinate(25)
    if (top == null || bottom == null) return
    ctx.fillStyle = 'rgba(150,160,175,.04)'
    ctx.fillRect(0, top, width, bottom - top)
    ctx.fillStyle = 'rgba(150,160,175,.3)'
    for (const y of [top, bottom]) ctx.fillRect(0, y, width, 1)
  })
}
export function comboLayers(pane, ts, rows, visible, price) {
  function each(fn) {
    if (!visible.combo) return
    const range = ts.getVisibleRange()
    if (!range) return
    let prev
    for (const b of rows.values()) {
      if (b.time >= range.from) fn(b, prev)
      if (b.time > range.to) break
      prev = b
    }
  }
  layer(pane, 'bottom', (ctx) => {
    const opt = visible.config.combo
    ctx.globalAlpha = 1 - opt.transparency / 100
    each((b, prev) => {
      if (prev?.shull == null || b.shull == null) return
      const x = ts.timeToCoordinate(prev.time),
        y = ts.timeToCoordinate(b.time)
      if (x == null || y == null) return
      ctx.fillStyle = hullColor(b, opt)
      ctx.beginPath()
      ctx.moveTo(x, price(prev.mhull))
      ctx.lineTo(y, price(b.mhull))
      ctx.lineTo(y, price(b.shull))
      ctx.lineTo(x, price(prev.shull))
      ctx.fill()
    })
  })
  layer(pane, 'top', (ctx, { height }) => {
    ctx.font = 'bold 11px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    each((b) => {
      if (!b.dkxSignal && !b.utSignal) return
      const x = ts.timeToCoordinate(b.time)
      if (x == null) return
      for (const dir of [1, -1]) {
        const buy = dir === 1
        const text = [
          b.dkxSignal === dir ? (buy ? '买' : '卖') : '',
          b.utSignal === dir ? (buy ? 'Buy' : 'Sell') : '',
        ]
          .filter(Boolean)
          .join(' ')
        if (!text) continue
        const anchor = price(buy ? b.low : b.high)
        if (anchor == null || anchor < 0 || anchor > height) continue
        const w = ctx.measureText(text).width + 10
        const y = Math.min(height - 10, Math.max(10, anchor + dir * 16))
        ctx.fillStyle = visible.config.combo.colors[buy ? 2 : 3]
        ctx.beginPath()
        ctx.roundRect(x - w / 2, y - 8, w, 16, 3)
        ctx.moveTo(x - 4, y - dir * 7)
        ctx.lineTo(x, y - dir * 12)
        ctx.lineTo(x + 4, y - dir * 7)
        ctx.fill()
        ctx.fillStyle = '#fff'
        ctx.fillText(text, x, y)
      }
    })
  })
}
