import { graph } from '../web/chart.js'
const $ = (id) => document.getElementById(id)
const api = window.pulse
const chart = graph()
let instruments,
  asset,
  frame = '1H',
  revision = 0,
  side = 'buy',
  mode = null,
  busy = false,
  live = false,
  quote,
  depth,
  scheduled
const rawBars = new Map()
let snapshot = false
const message = (text, error = false) => {
  $('message').textContent = text
  $('message').classList.toggle('error', error)
}
const px = (x) =>
  Number(x).toLocaleString('en-US', {
    minimumFractionDigits: asset.precision,
    maximumFractionDigits: asset.precision,
  })
function setState() {
  $('environment').textContent =
    mode === 'live'
      ? '实盘 · 真实资金'
      : mode
        ? '模拟盘 · 已连接'
        : '模拟盘 · 未连接'
  document.body.classList.toggle('live', mode === 'live')
  $('keys').textContent = mode ? '断开 API' : '连接 API'
  $('lookupRow').hidden = !mode
  for (const id of [
    'keys',
    'symbol',
    'venue',
    'connect',
    'dismiss',
    'mode',
    'price',
    'qty',
    'position',
    'reduce',
    'type',
    'buy',
    'sell',
  ])
    $(id).disabled = busy
  $('refresh').disabled = $('lookup').disabled = busy || !mode
  $('submit').disabled = busy || !mode || !live
  $('state').textContent = live ? '实时行情' : '行情未连接'
  $('state').className = live ? 'up' : 'down'
}
function updateTicket() {
  const perp = $('venue').value === 'PERP',
    market = $('type').value === 'market'
  const amount = !perp && market && side === 'buy'
  $('priceLabel').hidden = market
  $('price').required = !market
  $('position').hidden = $('reduceLabel').hidden = !perp
  $('qtyName').textContent = amount ? '金额' : '数量'
  $('qtyUnit').textContent = amount ? 'USDT' : asset.base
  $('qty').value = ''
  $('buy').classList.toggle('chosen', side === 'buy')
  $('sell').classList.toggle('chosen', side === 'sell')
  const reduce = $('reduce').checked
  const dir = side === 'buy' ? '买入' : '卖出'
  const intent =
    $('position').value === 'hedge'
      ? (reduce ? '平' : '开') + ((side === 'buy') !== reduce ? '多' : '空')
      : dir + (reduce ? ' · 只减仓' : '')
  $('submit').textContent =
    (mode === 'live' ? '实盘 · ' : '') + '预览' + (perp ? intent : dir)
  $('submit').classList.toggle('red', side === 'sell')
}
const cells = []
for (let i = 0; i < 10; i++) {
  const row = document.createElement('button')
  row.className = 'line'
  const labels = Array.from({ length: 3 }, () => document.createElement('span'))
  row.append(...labels)
  row.style.setProperty('--tint', i < 5 ? '#fd526624' : '#19bf9d26')
  labels[0].className = i < 5 ? 'down' : 'up'
  row.onclick = () => {
    if (!row.value || busy) return
    if ($('type').value !== 'limit') {
      $('type').value = 'limit'
      updateTicket()
    }
    $('price').value = row.value
  }
  cells.push({ row, labels })
  $('depth').append(row)
}
function draw() {
  scheduled = false
  if (rawBars.size) {
    chart.apply([...rawBars.values()], snapshot)
    rawBars.clear()
    snapshot = false
  }
  if (quote) {
    const q = quote
    $('last').textContent = px(q.price)
    $('pct').textContent =
      (q.change >= 0 ? '+' : '') + q.change.toFixed(2) + '%'
    $('last').className = $('pct').className = q.change >= 0 ? 'up' : 'down'
    $('high').textContent = px(q.high)
    $('low').textContent = px(q.low)
    $('funding').textContent = q.mark
      ? '标记价格 ' + px(q.mark) + '　资金费率 ' + q.funding.toFixed(4) + '%'
      : ''
    quote = null
  }
  if (depth) {
    for (const [i, { row, labels }] of cells.entries()) {
      const d = i < 5 ? depth.asks.at(i - 5) : depth.bids[i - 5]
      row.value = d ? d.price.toFixed(asset.precision) : ''
      row.style.setProperty('--level', (d?.width || 0) + '%')
      const values = d
        ? [px(d.price), d.size.toFixed(6), d.total.toFixed(6)]
        : ['—', '—', '—']
      labels.forEach((l, j) => {
        if (l.textContent !== values[j]) l.textContent = values[j]
      })
    }
    depth = null
  }
}
api.listen((rev, payload) => {
  if (rev !== revision) return
  const d = JSON.parse(payload)
  if (d.online !== undefined) {
    live = d.online
    setState()
  }
  if (d.error) {
    $('loading').textContent = d.error
    $('loading').hidden = false
  }
  if (d.quotes?.[asset.id]) quote = d.quotes[asset.id]
  if (d.book) depth = d.book
  if (d.bars) {
    rawBars.clear()
    snapshot = true
  }
  for (const b of d.bars || d.patch || []) rawBars.set(b.time, b)
  if (!scheduled && (quote || depth || rawBars.size)) {
    scheduled = true
    requestAnimationFrame(draw)
  }
})
function choose() {
  const id = 'BITGET:' + $('venue').value + ':' + $('symbol').value
  if (asset?.id !== id) {
    asset = instruments.find((i) => i.id === id)
    $('price').value = ''
    $('reduce').checked = false
    $('orderScope').textContent = asset.label + ' · ' + asset.symbol
    $('orderSymbol').textContent = asset.symbol
    $('baseQty').textContent = '数量 (' + asset.base + ')'
    for (const id of ['last', 'low', 'high', 'pct']) $(id).textContent = '—'
    $('funding').textContent = ''
    updateTicket()
    renderOrders([])
    if (mode) refresh()
  }
  live = false
  quote = null
  depth = { asks: [], bids: [] }
  rawBars.clear()
  snapshot = false
  draw()
  setState()
  for (const b of $('frames').children)
    b.classList.toggle('active', b.value === frame)
  chart.change(asset.symbol, frame, asset.precision)
  api.select(id, frame, ++revision).catch(() => message('行情连接失败', true))
}
function renderOrders(rows) {
  const box = $('orderList')
  box.replaceChildren()
  if (!rows.length) {
    const empty = document.createElement('div')
    empty.className = 'empty'
    empty.textContent = mode
      ? '当前品种暂无未成交委托'
      : '连接 API 后可查询和撤销委托'
    box.append(empty)
    return
  }
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'order'
    line.title = row.orderId
    for (const value of [
      row.symbol,
      row.side === 'buy' ? '买入' : '卖出',
      row.price || '市价',
      '委托 ' + row.qty,
      '已成交 ' + row.cumExecQty,
    ]) {
      const cell = document.createElement('span')
      cell.textContent = value
      line.append(cell)
    }
    const cancel = document.createElement('button')
    cancel.textContent = '撤单'
    cancel.onclick = () =>
      act(async () => {
        const result = await invoke('cancel', { orderId: row.orderId })
        if (!result.skipped) {
          message('已请求撤单 ' + row.orderId)
          await loadOrders()
        }
      })
    line.append(cancel)
    box.append(line)
  }
}
async function invoke(action, data = {}) {
  const result = await api.trade(action, { ...data, mode, id: asset.id })
  if (result.error) throw Error(result.error)
  return result.value
}
async function act(work) {
  if (busy) return
  busy = true
  setState()
  try {
    await work()
  } catch (err) {
    message(err.message, true)
  } finally {
    busy = false
    setState()
  }
}
async function loadOrders() {
  try {
    renderOrders(await invoke('pending'))
  } catch (err) {
    $('orderList').textContent = '委托查询失败 · ' + err.message
  }
}
function refresh() {
  return act(loadOrders)
}
$('refresh').onclick = refresh
$('keys').onclick = () => {
  if (mode)
    return act(async () => {
      await invoke('disconnect')
      mode = null
      $('clientOid').value = ''
      renderOrders([])
      updateTicket()
      message('已断开 API，现有订单仍由交易所处理。')
    })
  $('credentials').reset()
  $('mode').onchange()
  $('keyError').textContent = ''
  $('settingsDialog').showModal()
}
$('mode').onchange = () => {
  const actual = $('mode').value === 'live'
  $('liveLabel').hidden = !actual
  $('liveCheck').required = actual
  $('liveCheck').checked = false
}
$('dismiss').onclick = () => $('settingsDialog').close()
$('settingsDialog').oncancel = (e) => {
  if (busy) e.preventDefault()
}
$('settingsDialog').onclose = () => $('credentials').reset()
$('credentials').onsubmit = (e) => {
  e.preventDefault()
  act(async () => {
    const keys = {
      mode: $('mode').value,
      key: $('key').value,
      secret: $('secret').value,
      passphrase: $('phrase').value,
    }
    $('keyError').textContent = '正在校验当前委托读取权限…'
    $('key').value = $('secret').value = $('phrase').value = ''
    try {
      const result = await invoke('connect', { keys })
      mode = result.mode
      $('settingsDialog').close()
      renderOrders(result.orders)
      updateTicket()
      message('已连接，委托前需再次确认。')
    } catch (err) {
      $('keyError').textContent = err.message
    }
  })
}
$('ticket').onsubmit = (e) => {
  e.preventDefault()
  if (!mode || !live) return
  act(async () => {
    const result = await invoke('place', {
      side,
      orderType: $('type').value,
      qty: $('qty').value,
      price: $('price').value,
      positionMode: $('position').value,
      reduce: $('reduce').checked,
    })
    if (result.skipped) return
    $('qty').value = ''
    $('clientOid').value = result.clientOid
    message(
      result.error ||
        '交易所已受理，请查单确认成交状态。' + (result.orderId || ''),
      !!result.error,
    )
    await loadOrders()
  })
}
$('lookup').onclick = () =>
  act(async () => {
    const d = await invoke('lookup', { clientOid: $('clientOid').value.trim() })
    message(
      [
        d.symbol,
        d.category,
        d.status,
        '已成交 ' + d.cumExecQty,
        '订单号 ' + d.orderId,
      ].join(' · '),
    )
  })
for (const id of ['type', 'reduce', 'position']) $(id).onchange = updateTicket
for (const id of ['buy', 'sell'])
  $(id).onclick = () => {
    side = id
    updateTicket()
  }
$('symbol').onchange = $('venue').onchange = choose
$('kind').onclick = () =>
  ($('kind').textContent = chart.switchKind() ? '切换 K 线' : '切换折线')
$('reset').onclick = chart.reset
async function start() {
  instruments = await api.instruments()
  for (const item of instruments.filter((i) => i.feed === 'BITGET:SPOT'))
    $('symbol').add(new Option(item.base + '/USDT', item.symbol))
  for (const f of instruments[0].frames) {
    const b = document.createElement('button')
    b.value = f
    b.textContent =
      f === '1Dutc' ? '日线' : f.replace('m', '分').replace('H', '小时')
    b.onclick = () => {
      frame = f
      choose()
    }
    $('frames').append(b)
  }
  choose()
}
start()
