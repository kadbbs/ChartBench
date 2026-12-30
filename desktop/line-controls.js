import { zoneView } from './zone-view.js'
// Keep the DOM handles separate from the chart's price lines and reuse them on ticks.
export function lineControls(pane, dispatch) {
  const plot = pane.plot
  const chips = new Map()
  const guide = document.createElement('div')
  guide.className = 'amendGuide'
  guide.hidden = true
  plot.append(guide)
  let drag,
    scheduled = false
  function reset() {
    if (!drag) return
    drag.handle.textContent = drag.text
    drag = null
    guide.hidden = true
    guide.textContent = ''
    position()
  }
  function move(e) {
    if (!drag || e.pointerId !== drag.pointer) return
    const y = drag.startY + e.clientY - drag.origin
    const value = pane.chart.priceForY(y)
    drag.price = value > 0 ? value.toFixed(pane.precision) : null
    guide.hidden = !drag.price
    guide.style.top = y + 'px'
    drag.handle.textContent = drag.price || '取消'
    drag.handle.parentElement.style.top = y + 'px'
    if (!drag.price) {
      drag.zones = null
      position()
      return
    }
    const field = drag.field === 'amend' ? drag.item.field : drag.field
    if (['takeProfit', 'stopLoss'].includes(field) && !drag.queued) {
      const current = drag
      current.queued = true
      requestAnimationFrame(async () => {
        current.queued = false
        if (current !== drag || !current.price) return
        const price = current.price
        try {
          const { zones, text } = await dispatch('zonePreview', current.item, {
            price,
            field,
          })
          if (drag !== current || price !== current.price) return
          current.zones = zones
          guide.textContent = text || ''
          position()
        } catch {}
      })
    }
  }
  function create(item) {
    const node = document.createElement('div')
    node.className = 'tradeChip'
    node.style.setProperty('--ink', item.color)
    const action = document.createElement('button')
    node.append(action)
    const pos = item.field === 'position'
    action.className = pos ? 'flatten' : 'amend'
    action.title = pos ? '按可平数量市价平仓' : '拖动改价，松开后确认'
    function handle(action, field) {
      action.onpointerdown = (e) => {
        if (e.button || drag || action.disabled) return
        const startY = pane.chart.yForPrice(node.item.price)
        if (startY == null) return
        e.preventDefault()
        e.stopPropagation()
        action.setPointerCapture(e.pointerId)
        drag = {
          item: node.item,
          field,
          handle: action,
          pointer: e.pointerId,
          text: action.textContent,
          origin: e.clientY,
          startY,
        }
      }
      action.onpointermove = move
      action.onlostpointercapture = action.onpointercancel = reset
      action.onpointerup = (e) => {
        if (!drag || drag.pointer !== e.pointerId) return
        move(e)
        const { item, price, origin } = drag
        reset()
        if (
          price &&
          Math.abs(e.clientY - origin) >= 3 &&
          +price !== +item.price
        )
          dispatch(field, item, price)
      }
    }
    if (pos) {
      node.zone = zoneView(plot, item.row.posSide)
      action.onclick = () => dispatch('close', node.item)
      for (const [field, name] of [
        ['takeProfit', 'TP'],
        ['stopLoss', 'SL'],
      ]) {
        const button = document.createElement('button')
        button.className = 'guardHandle ' + field
        button.textContent = name
        button.title =
          '拖动设置整仓' +
          (field === 'takeProfit' ? '止盈' : '止损') +
          '，松开后确认'
        node.append(button)
        handle(button, field)
      }
    } else {
      handle(action, 'amend')
      const cancel = document.createElement('button')
      cancel.className = 'cancelLine'
      cancel.textContent = '×'
      cancel.title = item.field === 'price' ? '撤销委托' : '撤销整张保护单'
      cancel.onclick = () => dispatch('cancel', node.item)
      node.append(cancel)
    }
    node.ondblclick = (e) => e.stopPropagation()
    node.oncontextmenu = (e) => {
      e.preventDefault()
      e.stopPropagation()
    }
    plot.append(node)
    return node
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') reset()
  })
  function position() {
    if (!chips.size || scheduled || plot.hidden) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      let last = -20
      const places = []
      for (const node of chips.values()) {
        if (node.zone) {
          const { row, price, zone } = node.item
          node.zone.update(
            pane.chart,
            price,
            drag?.zones?.[row.posSide] ?? zone,
          )
        }
        const y = pane.chart.yForPrice(node.item.price)
        node.hidden = y == null || !pane.chart.priceForY(y)
        if (!node.hidden) places.push({ node, y })
      }
      for (const { node, y } of places.sort((a, b) => a.y - b.y)) {
        last = Math.max(y, last + 23, 12)
        if (drag?.handle.parentElement !== node) node.style.top = last + 'px'
      }
    })
  }
  function render(items) {
    const keep = new Set()
    for (const item of items) {
      if (!item.field) continue
      keep.add(item.key)
      const node = chips.get(item.key) || create(item)
      chips.set(item.key, node)
      node.item = item
      const btn = node.firstChild
      if (drag?.handle !== btn)
        btn.textContent =
          item.field === 'position'
            ? '平仓'
            : item.field === 'price'
              ? (item.row.side === 'buy' ? '买' : '卖') + ' · 改价'
              : item.field === 'takeProfit'
                ? '止盈'
                : '止损'
      btn.disabled = !!item.row.protectedEntry
      if (btn.disabled) btn.title = '联动保护开仓单不支持改价'
    }
    for (const [key, node] of chips)
      if (!keep.has(key)) {
        if (node === drag?.handle.parentElement) reset()
        node.zone?.remove()
        node.remove()
        chips.delete(key)
      }
    position()
  }
  return { render, position }
}
