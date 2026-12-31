// Display state only. Trading decisions must use fresh account reads.
export class PositionView {
  positions = []
  strategies = []
  updates = new Map()
  revision = 0
  snapshotId = 0

  push(row) {
    const side = row.posSide
    if (!['long', 'short'].includes(side)) return false
    const prev = this.positions.find((p) => p.posSide === side)
    const last = this.updates.get(side)
    const time = Number(row.updatedTime) || 0
    if (
      time &&
      time < Math.max(last?.time || 0, Number(prev?.updatedTime) || 0)
    )
      return false
    const total = row.positionStatus === 'ended' ? '0' : (row.size ?? row.total)
    if (total == null || total === '' || !Number.isFinite(+total) || +total < 0)
      return false
    const next = this.positions.filter((p) => p.posSide !== side)
    if (+total) {
      if (!(+row.avgPrice > 0) || !(+row.available >= 0)) return false
      const same =
        prev && row.createdTime && row.createdTime === prev.createdTime
      next.push({
        ...(same ? prev : {}),
        ...row,
        estimated: false,
        category: 'USDT-FUTURES',
        total: String(total),
      })
    }
    this.lastMark = null
    this.positions = next
    this.updates.set(side, {
      time,
      revision: ++this.revision,
      received: Date.now(),
    })
    return true
  }

  // Never let an earlier HTTP read undo a push. Empty REST results have no
  // exchange timestamp, so also protect against brief replication lag.
  reconcile(rows, revision) {
    for (const [side, change] of this.updates) {
      const row = rows.find((p) => p.posSide === side)
      const time = Number(row?.updatedTime) || 0
      if (
        change.revision > revision ||
        (time && change.time
          ? time < change.time
          : Date.now() - change.received < 3000)
      ) {
        rows = rows
          .filter((p) => p.posSide !== side)
          .concat(this.positions.filter((p) => p.posSide === side))
      }
    }
    this.lastMark = null
    this.positions = rows
  }

  mark(price) {
    const changes = []
    if (!(price > 0) || price === this.lastMark) return changes
    this.lastMark = price
    for (const p of this.positions) {
      if (!(+p.avgPrice > 0)) continue
      const pnl =
        (price - p.avgPrice) * p.total * (p.posSide === 'short' ? -1 : 1)
      if (!Number.isFinite(pnl)) continue
      const value = pnl.toFixed(3)
      if (p.unrealisedPnl === value) continue
      p.unrealisedPnl = value
      p.estimated = true
      changes.push({
        symbol: p.symbol,
        posSide: p.posSide,
        value,
        estimated: true,
      })
    }
    return changes
  }
}
