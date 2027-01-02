// Separate canvas and store: manual drawing history, undo and order hit targets stay untouched.
export function aiLayer(plot) {
  const groups = new Map()
  let current, canvas, controls, toggle, chart
  function select(id, frame, view) {
    chart = view
    current = groups.get(id + ':' + frame)
    if (!current) {
      current = { items: [], visible: true }
      groups.set(id + ':' + frame, current)
    }
    refresh()
  }
  function create() {
    canvas = document.createElement('canvas')
    canvas.className = 'aiLayer'
    controls = document.createElement('div')
    controls.className = 'aiLayerBar'
    toggle = document.createElement('button')
    toggle.onclick = () => {
      current.visible = !current.visible
      refresh()
    }
    const clear = document.createElement('button')
    clear.textContent = '清除'
    clear.title = '清除本图当前周期的 AI 绘图'
    clear.onclick = () => {
      current.items = []
      refresh()
    }
    controls.append(toggle, clear)
    plot.append(canvas, controls)
  }
  function refresh() {
    if (!canvas && current.items.length) create()
    if (!canvas) return
    controls.hidden = !current.items.length
    canvas.hidden = controls.hidden || !current.visible
    chart.setOverlay(canvas.hidden ? null : paint)
    toggle.textContent =
      'AI · ' + current.items.length + (current.visible ? ' 隐藏' : ' 显示')
    paint()
  }
  function paint() {
    if (!canvas || canvas.hidden || plot.hidden) return
    if (!chart.ready) {
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    const { width, height } = chart.plotSize()
    if (!width || !height) return
    const scale = Math.min(2, window.devicePixelRatio)
    const w = Math.round(width * scale),
      h = Math.round(height * scale)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      canvas.style.width = width + 'px'
      canvas.style.height = height + 'px'
    }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, width, height)
    const x = chart.xForTime,
      y = chart.yForPrice
    ctx.font = '12px system-ui'
    ctx.lineWidth = 1.6
    for (const d of current.items) {
      const color = d.color ?? '#f3bb61'
      ctx.strokeStyle = ctx.fillStyle = color
      let tx, ty
      if (d.type === 'draw_zone') {
        const left = d.start ? x(d.start) : 0,
          right = d.end ? x(d.end) : width
        const top = y(d.high),
          bottom = y(d.low)
        ctx.fillStyle = color + '24'
        ctx.fillRect(left, top, right - left, bottom - top)
        ctx.strokeRect(left, top, right - left, bottom - top)
        tx = Math.max(0, left)
        ty = top
      } else if (d.type === 'add_marker') {
        tx = x(d.time)
        ty = y(d.price)
        ctx.beginPath()
        ctx.arc(tx, ty, 4, 0, Math.PI * 2)
        ctx.fill()
      } else {
        const left = d.from ? x(d.from.time) : 0,
          right = d.to ? x(d.to.time) : width
        tx = d.from ? left : 0
        ty = y(d.from?.price ?? d.price)
        ctx.beginPath()
        ctx.moveTo(left, ty)
        ctx.lineTo(right, y(d.to?.price ?? d.price))
        ctx.stroke()
      }
      if (tx >= 0 && tx < width && ty >= 0 && ty < height) {
        const label = 'AI' + (d.label ? ' · ' + d.label : '')
        const size = Math.min(width - 10, ctx.measureText(label).width + 10)
        const left = Math.max(0, Math.min(tx + 5, width - size)),
          top = ty > 24 ? ty - 22 : ty + 3
        ctx.fillStyle = '#10141ce0'
        ctx.fillRect(left, top, size, 19)
        ctx.fillStyle = color
        ctx.fillText(label, left + 5, top + 14, Math.max(1, size - 10))
      }
    }
  }
  function command(type, args) {
    if (type === 'set_layer') current.visible = args.visible
    else if (type === 'clear_drawings') {
      if (
        args.drawingId &&
        !current.items.some((d) => d.drawingId === args.drawingId)
      )
        return { error: 'DRAWING_NOT_FOUND' }
      current.items = current.items.filter(
        (d) => args.drawingId && d.drawingId !== args.drawingId,
      )
    } else {
      if (
        current.items.length >= 40 ||
        [...groups.values()].reduce((n, g) => n + g.items.length, 0) >= 200
      )
        return { error: 'LAYER_FULL' }
      const drawingId = crypto.randomUUID()
      current.items.push({ ...args, type, drawingId })
      refresh()
      return { data: { drawingId, visible: current.visible } }
    }
    refresh()
    return { data: state() }
  }
  function state() {
    return { visible: current.visible, drawings: current.items }
  }
  function screenshot() {
    const source = chart.capture()
    const result = document.createElement('canvas')
    const ratio = Math.min(1, 1600 / source.width, 1200 / source.height)
    result.width = Math.round(source.width * ratio)
    result.height = Math.round(source.height * ratio)
    const ctx = result.getContext('2d')
    ctx.drawImage(source, 0, 0, result.width, result.height)
    if (canvas && !canvas.hidden) {
      paint()
      const { width, height } = chart.plotSize()
      ctx.drawImage(
        canvas,
        0,
        0,
        (width * result.width) / plot.clientWidth,
        (height * result.height) / plot.clientHeight,
      )
    }
    return result.toDataURL('image/png').split(',')[1]
  }
  return { select, paint, state, command, screenshot }
}
