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
    if (pos) action.onclick = () => dispatch('close', node.item)
    else {
      action.onpointerdown = (e) => {
        if (e.button || drag || action.disabled) return
        const startY = pane.chart.yForPrice(node.item.price)
        if (startY == null) return
        e.preventDefault()
        e.stopPropagation()
        action.setPointerCapture(e.pointerId)
        drag = {
          item: node.item,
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
          dispatch('amend', item, price)
      }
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
        const y = pane.chart.yForPrice(node.item.price)
        node.hidden = y == null || !pane.chart.priceForY(y)
        if (!node.hidden) places.push({ node, y })
      }
      for (const { node, y } of places.sort((a, b) => a.y - b.y)) {
        last = Math.max(y, last + 23, 12)
        if (drag?.handle !== node.firstChild) node.style.top = last + 'px'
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
        if (node.firstChild === drag?.handle) reset()
        node.remove()
        chips.delete(key)
      }
    position()
  }
  return { render, position }
}
