export function zoneView(plot, side) {
  const layer = document.createElement('div')
  layer.className = 'riskZone ' + side
  layer.innerHTML = '<div></div><div></div><span></span>'
  const [tp, sl, label] = layer.children
  plot.append(layer)
  let last
  function update(chart, entry, zone) {
    const y = chart.yForPrice(entry)
    layer.hidden = y == null || !(zone?.takeProfit || zone?.stopLoss)
    if (layer.hidden) return
    const { width, height } = chart.plotSize()
    layer.style.height = height + 'px'
    layer.style.width = Math.max(0, width - 8) + 'px'
    function band(node, level) {
      const end = level && chart.yForPrice(level.price)
      node.hidden = end == null
      if (node.hidden) return
      node.style.top = Math.min(y, end) + 'px'
      node.style.height = Math.abs(y - end) + 'px'
      node.classList.toggle('loss', level.pnl < 0)
    }
    band(tp, zone.takeProfit)
    band(sl, zone.stopLoss)
    label.style.top = Math.max(12, Math.min(height - 12, y)) + 'px'
    if (zone === last) return
    last = zone
    label.replaceChildren()
    for (const [name, level] of [
      ['盈', zone.takeProfit],
      ['损', zone.stopLoss],
    ]) {
      if (!level) continue
      const amount = document.createElement('b')
      amount.className = level.pnl < 0 ? 'negative' : 'positive'
      amount.textContent =
        name + ' ' + (level.pnl > 0 ? '+' : '') + level.pnl.toFixed(3) + 'U'
      label.append(amount)
    }
    if (zone.ratio) label.append('盈亏比 ' + zone.ratio + '∶1')
  }
  return { update, remove: () => layer.remove() }
}
