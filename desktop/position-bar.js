// Keep the strip outside the scrolling orders list, including in focus mode.
export function positionBar({ close, protect, more, stop }) {
  const root = document.getElementById('positionBar')
  const rows = new Map()
  const add = (parent, tag, text, cls = '') => {
    const n = document.createElement(tag)
    n.className = cls
    n.textContent = text
    parent.append(n)
    return n
  }
  let blocked = false,
    quotes = true
  const button = (parent, text, fn) => {
    const b = add(parent, 'button', text)
    b.onclick = fn
    return b
  }
  const duration = (row) => {
    const start = +row.createdTime
    if (!(start > 0)) return ''
    const minutes = Math.max(0, Math.floor((Date.now() - start) / 60000))
    return (
      '持仓 ' +
      (minutes >= 60 ? Math.floor(minutes / 60) + '时' : '') +
      (minutes % 60) +
      '分'
    )
  }
  function paintPnl(entry, value, estimated) {
    entry.pnl.title = estimated
      ? '按图表标记价估算，实际以账户为准'
      : '账户浮盈亏'
    entry.pnl.className = +value > 0 ? 'up' : +value < 0 ? 'down' : ''
    entry.pnl.textContent =
      '浮盈亏 ' +
      (estimated ? '≈' : '') +
      (value == null
        ? '—'
        : (+value > 0 ? '+' : '') + Number(value).toFixed(3)) +
      ' U'
  }
  function create(row, asset) {
    const line = add(root, 'div', '', 'holding')
    const info = add(line, 'div', '', 'holdingInfo')
    const long = row.posSide === 'long'
    const entry = { line, row, percent: 100 }
    entry.title = add(info, 'b', '', long ? 'up' : 'down')
    entry.detail = add(info, 'span', '')
    entry.pnl = add(info, 'b', '')
    entry.age = add(info, 'small', '')
    const actions = add(line, 'div', '', 'holdingActions')
    const group = add(actions, 'div', '', 'parts')
    function select(n) {
      entry.percent = n
      for (const b of group.children)
        b.setAttribute('aria-pressed', String(+b.value === n))
    }
    for (const n of [25, 50, 75, 100])
      button(group, n + '%', () => select(n)).value = n
    select(100)
    for (const [kind, label, tip] of [
      ['maker', 'Maker 平仓', '按最新同向一价 Post Only 一次'],
      ['chase', '追单平仓', '沿用本品种平仓追单设置'],
      ['market', '市价平仓', '按可平数量市价平仓'],
    ]) {
      if (kind === 'chase' && !['BTCUSDT', 'ETHUSDT'].includes(asset.symbol))
        continue
      const b = button(actions, label, () =>
        close(entry.row, entry.percent, kind),
      )
      b.dataset.kind = kind
      b.title = tip
    }
    for (const [field, label] of [
      ['takeProfit', '止盈'],
      ['stopLoss', '止损'],
    ]) {
      const b = button(actions, label, () => protect(entry.row, field))
      b.className = field === 'takeProfit' ? 'up' : 'down'
    }
    button(actions, '保本', () =>
      protect(entry.row, 'stopLoss', null, true),
    ).title = '整仓止损设到开仓均价附近，未计费用'
    button(actions, '更多', () => more(entry.row)).title = '撤平仓单 / 分步反手'
    return entry
  }
  function state(busy = blocked, online = quotes) {
    blocked = busy
    quotes = online
    for (const e of rows.values())
      for (const b of e.line.querySelectorAll('button'))
        b.disabled =
          busy || !online || Boolean(b.dataset.kind && !(+e.row.available > 0))
  }
  let timer
  function update(list, asset) {
    const keep = new Set()
    for (const row of list) {
      const id = [asset.id, row.posSide, row.positionId, row.createdTime].join(
        ':',
      )
      keep.add(id)
      const e = rows.get(id) ?? create(row, asset)
      rows.set(id, e)
      e.row = row
      e.title.textContent =
        asset.symbol +
        ' ' +
        (row.posSide === 'long' ? '多' : '空') +
        ' ' +
        row.total
      e.detail.textContent = '均价 ' + row.avgPrice + ' · 可平 ' + row.available
      e.age.textContent = duration(row)
      paintPnl(e, row.unrealisedPnl, row.estimated)
    }
    for (const [id, e] of rows)
      if (!keep.has(id)) {
        e.line.remove()
        rows.delete(id)
      }
    root.hidden = !rows.size
    if (!rows.size) {
      clearInterval(timer)
      timer = null
    } else
      timer ??= setInterval(() => {
        for (const e of rows.values()) e.age.textContent = duration(e.row)
      }, 60000)
    state()
  }
  const progress = document.getElementById('stripProgress')
  progress.querySelector('button').onclick = stop
  return {
    update,
    state,
    pnl(d) {
      for (const e of rows.values())
        if (e.row.posSide === d.posSide) paintPnl(e, d.value, d.estimated)
    },
    progress(text) {
      progress.hidden = !text
      progress.firstElementChild.textContent = text || ''
    },
  }
}
