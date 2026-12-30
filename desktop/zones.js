// A trigger is an estimate at the trigger price, before fees and slippage.
export function positionZones({ positions = [], strategies = [] }, edit) {
  const result = {}
  for (const pos of positions) {
    const { posSide, avgPrice, total } = pos
    if (!['long', 'short'].includes(posSide) || !(+avgPrice > 0 && +total > 0))
      continue
    const long = posSide === 'long'
    const relevant = strategies.filter((r) => {
      if (r.type === 'trailing_stop') return false
      if (['long', 'short'].includes(r.posSide)) return r.posSide === posSide
      if (r.side) return r.side === (long ? 'sell' : 'buy')
      return positions.length === 1
    })
    const zone = {}
    for (const field of ['takeProfit', 'stopLoss']) {
      const matches = relevant.filter((r) => +r[field] > 0)
      if (matches.length > 1) continue
      const order = matches[0]
      const editing =
        edit?.field === field &&
        (edit.posSide
          ? edit.posSide === posSide
          : order && order.orderId === edit.orderId)
      const price = Number(editing ? edit.price : order?.[field])
      if (!(price > 0)) continue
      const size =
        order?.tpslMode !== 'full' && +order?.qty > 0
          ? Math.min(+total, +order.qty)
          : +total
      const pnl = (price - avgPrice) * (long ? size : -size)
      zone[field] = { price, pnl, size }
    }
    const gain = zone.takeProfit,
      loss = zone.stopLoss
    if (gain?.pnl > 0 && loss?.pnl < 0 && gain.size === loss.size)
      zone.ratio = (gain.pnl / -loss.pnl).toFixed(2)
    result[posSide] = zone
  }
  return result
}
