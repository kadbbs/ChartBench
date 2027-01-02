import { aiPanel } from './ai.js'
import { positionBar } from './position-bar.js'
import { reviewPanel } from './review-ui.js'
import { shortcuts } from './shortcuts.js'
import { indicatorPanel } from '../web/indicators.js'
import { guardPanel } from './guard-ui.js'
import { workspace, observer } from './workspace.js'
const $ = (id) => document.getElementById(id)
const api = window.pulse
if (!observer) aiPanel(api)
document.body.classList.toggle('observer', observer)
if (observer) document.title = 'Pulse · 只读观察窗口'
const chart = workspace({
  dispatch: lineAction,
  locked: () => busy || !!marked || !!document.querySelector('dialog[open]'),
  instrument: (id) => instruments.find((item) => item.id === id),
  focus(f, id) {
    if (asset?.id !== id) selectAsset(id)
    frame = f
    if (!observer) panel.update()
  },
  subscribe(routes) {
    api.select(routes, ++revision).catch(() => message('行情连接失败', true))
  },
})
$('monitor').onclick = () => api.monitor()

let orderType = 'limit',
  watch = 0,
  subscription,
  best,
  manual
const typeButtons = document.querySelectorAll('#types button')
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
const alerts = new Map()
let visible = true,
  current = [],
  chasing,
  generation = 0
const strip = positionBar({
  close: closePosition,
  protect: protectPosition,
  more: morePosition,
  stop: () => $('stop').click(),
})
const journal = observer
  ? null
  : reviewPanel(
      chart,
      invoke,
      () => ({ asset, mode }),
      (...args) => message(...args),
    )
const panel = guardPanel(
  chart,
  invoke,
  () => ({
    mode,
    asset,
    side,
    frame,
    busy,
    visible,
    orderType,
    bestPrice: best?.[side === 'buy' ? 'bid' : 'ask'],
    ...sizeInput(),
  }),
  redrawLevels,
)
// Observation windows receive only rendered line data, never account or order identifiers.
const overlays = new BroadcastChannel('pulse.display.lines')
let published = []
function shareLevels() {
  if (asset) overlays.postMessage({ id: asset.id, lines: published })
}
overlays.onmessage = ({ data }) => {
  if (observer) {
    if (asset) chart.levels(data.id === asset.id ? data.lines : [])
  } else if (data.request) shareLevels()
}
function redrawLevels() {
  if (observer) return
  const rows = marked ? [...current] : [...current, ...panel.lines()]
  const alert = alerts.get(asset?.id)
  if (alert)
    rows.push({
      key: 'alert',
      price: alert.price,
      title: '价格提醒',
      color: '#f4bb54',
    })
  if (
    chasing &&
    (!chasing.clientOid ||
      !current.some((x) => x.clientOid === chasing.clientOid))
  )
    rows.push(chasing)
  const levels = visible ? rows : []
  if (marked)
    levels.push({
      key: 'marked',
      price: marked.price,
      title: '选价',
      color: '#87b4ff',
    })
  chart.levels(levels)
  const next = (visible ? current : []).map(({ title, price, color }, i) => ({
    key: 'shared' + i,
    title,
    price,
    color,
  }))
  if (JSON.stringify(next) !== JSON.stringify(published)) {
    published = next
    shareLevels()
  }
}
let showZones = localStorage.getItem('desk.zones') !== 'off'
function toggleZones() {
  document.body.classList.toggle('hideZones', !showZones)
  $('zones').textContent = showZones ? '隐藏区间' : '显示区间'
}
toggleZones()
$('zones').onclick = () => {
  showZones = !showZones
  localStorage.setItem('desk.zones', showZones ? 'on' : 'off')
  toggleZones()
}
$('lines').onclick = () => {
  visible = !visible
  journal?.visibility(visible)
  $('lines').textContent = visible ? '隐藏交易线' : '显示交易线'
  redrawLevels()
}
function warn(text) {
  $('privateWarning').textContent = text
  $('privateWarning').hidden = !text
}
api.account?.((data) => {
  if (!mode) return
  if (data.online && $('privateWarning').textContent.startsWith('私有通道异常'))
    warn('')
  if (
    asset.feed === 'BITGET:PERP' &&
    data.detail &&
    data.symbol === asset.symbol
  ) {
    const { positions, strategies, zones } = data.detail
    renderDetails(positions, strategies, zones)
  }
  if (asset.feed === 'BITGET:PERP' && data.pnl?.symbol === asset.symbol) {
    const entry = current.find(
      (x) => x.field === 'position' && x.row.posSide === data.pnl.posSide,
    )
    if (entry) {
      strip.pnl(data.pnl)
      const label =
        '浮盈亏 ' + (data.pnl.estimated ? '≈' : '') + data.pnl.value + ' USDT'
      entry.title = entry.base + ' · ' + label
      entry.pnlLabel.textContent = label
      redrawLevels()
    }
  }
  if (data.watch === watch && orderType === 'join') {
    const key = side === 'buy' ? 'bid' : 'ask'
    const changed = best?.[key] !== data.book?.[key]
    best = data.book
    if (changed) {
      renderBest()
      if (!busy && $('qty').value) panel.update()
    }
  }
  if (data.manual && data.manual.clientOid === manual?.clientOid) {
    showManual({ ...manual, status: data.manual.status })
  }
  if (data.warning) warn(data.warning)
  if (data.refresh) scheduleRefresh()
})
let guards = []
function renderDetails(positions = [], strategies = [], zones = {}) {
  current = current.filter((item) => item.field === 'price')
  holdings = positions
  guards = strategies
  strip.update(positions, asset)
  const box = $('orderList')
  for (const line of box.querySelectorAll('.positionRow')) line.remove()
  if (positions.length || strategies.length)
    box.querySelector('.empty')?.remove()
  for (const row of positions) {
    const long = row.posSide === 'long'
    const line = document.createElement('div')
    line.className = 'positionRow'
    const title = (long ? '多仓 ' : '空仓 ') + row.total
    line.textContent =
      title +
      ' · 均价 ' +
      (row.avgPrice ?? '—') +
      ' · 可平 ' +
      row.available +
      ' · '
    const pnlLabel = document.createElement('span')
    pnlLabel.textContent =
      '浮盈亏 ' +
      (row.estimated ? '≈' : '') +
      (row.unrealisedPnl ?? '—') +
      ' USDT'
    line.append(pnlLabel)
    const btn = document.createElement('button')
    btn.textContent = '平仓'
    btn.className = 'positionClose'
    btn.onclick = () => quick(row)
    line.append(btn)
    box.prepend(line)
    if (+row.avgPrice > 0)
      current.push({
        key: 'position' + row.posSide,
        row,
        field: 'position',
        zone: zones[row.posSide],
        base: title,
        pnlLabel,
        price: row.avgPrice,
        title:
          title +
          (row.unrealisedPnl != null ? ' · ' + pnlLabel.textContent : ''),
        color: '#65a3ff',
        lineStyle: 0,
      })
  }
  for (const row of strategies) {
    const line = document.createElement('div')
    line.className = 'positionRow'
    const labels = []
    if (row.type === 'trailing_stop') {
      const t = row.trailingStopParams?.[0] ?? row.trailingStopParams
      const title =
        '追踪激活 · 回撤 ' +
        (t?.trailVariance || '—') +
        (t?.trailType === 'ratio' ? '%' : '')
      labels.push(title + ' @ ' + (t?.activationPrice || '—'))
      if (+t?.activationPrice > 0)
        current.push({
          key: 'trailing' + row.orderId,
          price: t.activationPrice,
          title,
          color: '#d3a3ff',
        })
    }
    for (const [key, name, color] of [
      ['takeProfit', '止盈', '#25c99e'],
      ['stopLoss', '止损', '#ff6577'],
    ]) {
      if (!(+row[key] > 0)) continue
      const id = key === 'takeProfit' ? 'tp' : 'sl'
      const title =
        name +
        ' · ' +
        (row[id + 'TriggerBy'] === 'mark' ? '标记' : '最新') +
        (row[id + 'OrderType'] === 'limit'
          ? '限价 ' + row[id + 'LimitPrice']
          : '市价')
      labels.push(title + ' @ ' + row[key])
      current.push({
        key: key + row.orderId,
        row,
        field: key,
        price: row[key],
        title,
        color,
        lineStyle: 3,
      })
    }
    line.textContent =
      labels.join(' / ') +
      ' · ' +
      (row.qty && +row.qty ? '数量 ' + row.qty : '仓位保护')
    const cancel = document.createElement('button')
    cancel.textContent = '撤保护'
    cancel.onclick = () =>
      act(async () => {
        const r = await invoke('cancelProtection', { orderId: row.orderId })
        if (!r.skipped) {
          message('已请求撤销保护单，请核对剩余仓位')
          await loadOrders()
        }
      })
    line.append(cancel)
    box.append(line)
  }
  if (closing) {
    if (side !== closeTarget().side) $('activation').value = ''
    syncDirection()
    renderBest()
    panel.update()
  }
  if (marked?.reduce && markDialog.open) markIntent('closePos')
  redrawLevels()
}

let statusTimer
const message = (text, error = false) => {
  if (document.body.classList.contains('zen')) {
    const status = $('chartStatus')
    status.textContent = text
    status.hidden = false
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      status.hidden = true
    }, 5500)
  }
  $('message').textContent = text
  $('message').classList.toggle('error', error)
}
const px = (x) =>
  Number(x).toLocaleString('en-US', {
    minimumFractionDigits: asset.precision,
    maximumFractionDigits: asset.precision,
  })
let closing = false
const isClose = () => closing
const intents = { buy: '多', sell: '空', closePos: '平' }
let holdings = []
function closeTarget() {
  if (!mode) return { error: '请先连接 API' }
  if (!holdings.length) return { error: '当前合约无持仓' }
  if (holdings.length !== 1) return { error: '双向持仓，请从仓位栏分别平仓' }
  const row = holdings[0]
  if (!['long', 'short'].includes(row.posSide))
    return { error: '持仓方向未确认' }
  if (!(+row.available > 0)) return { error: '暂无可平数量' }
  return row.posSide === 'long'
    ? { side: 'sell', title: '平多' }
    : { side: 'buy', title: '平空' }
}
function choiceLabel(id, perp) {
  return perp || id === 'closePos'
    ? intents[id]
    : id === 'buy'
      ? '买入'
      : '卖出'
}
function actionLabel(id, perp) {
  if (!perp) return choiceLabel(id, perp)
  if (id !== 'closePos') return '开' + intents[id]
  const target = closeTarget()
  return target.error || target.title
}
const policyKey = (reduce = isClose()) =>
  ['chase.v1', mode || 'demo', asset.id, reduce ? 'close' : 'open'].join('.')
const defaults = (reduce = isClose()) => ({
  ticks: 1,
  interval: 300,
  cap: reduce ? '0.02' : '0.03',
  seconds: reduce ? 5 : 15,
  taker: false,
})
function policy(reduce = isClose()) {
  try {
    return (
      JSON.parse(localStorage.getItem(policyKey(reduce))) || defaults(reduce)
    )
  } catch {
    return defaults(reduce)
  }
}
function showPolicy() {
  const p = policy()
  $('policy').textContent =
    (isClose() ? '平仓' : '开仓') +
    '设置 › ' +
    p.ticks +
    ' 跳 · ' +
    p.cap +
    '% · ' +
    p.seconds +
    ' 秒后' +
    (p.taker ? '转市价' : '撤单')
}
function editPolicy(p) {
  for (const id of ['ticks', 'interval', 'cap', 'seconds']) $(id).value = p[id]
  $('taker').checked = isClose() && p.taker
  $('takerRow').hidden = !isClose()
}
$('policy').onclick = () => {
  $('policyTitle').textContent =
    asset.symbol +
    (mode === 'live' ? ' 实盘' : ' 模拟盘') +
    (isClose() ? ' · 平仓追单' : ' · 开仓追单')
  $('policyNote').textContent =
    '偏离以确认框参考价为基准。超过上限停止追单。' +
    (isClose() ? '市价单会吃单，成交价不受此上限保护。' : '超时撤销剩余挂单。')
  editPolicy(policy())
  $('policyDialog').showModal()
}
$('exitPolicy').onclick = () => $('policyDialog').close()
$('defaults').onclick = () => editPolicy(defaults())
$('policyForm').onsubmit = (e) => {
  e.preventDefault()
  localStorage.setItem(
    policyKey(),
    JSON.stringify({
      ticks: +$('ticks').value,
      interval: +$('interval').value,
      cap: String(+$('cap').value),
      seconds: +$('seconds').value,
      taker: isClose() && $('taker').checked,
    }),
  )
  showPolicy()
  $('policyDialog').close()
}
api.progress?.((d) => {
  chasing =
    !d.done && +d.price > 0
      ? {
          key: 'chase',
          price: d.price,
          title: '追单目标',
          clientOid: d.clientOid,
          color: '#c796ff',
        }
      : null
  if (!d.done && d.activation)
    chasing = {
      key: 'activation',
      price: d.activation,
      title: '本机等待止盈',
      color: '#c796ff',
    }
  redrawLevels()
  $('task').hidden = false
  $('stop').hidden = d.done
  if (d.clientOid) $('clientOid').value = d.clientOid
  $('progress').textContent = [
    d.symbol,
    (d.side === 'buy' ? '买' : '卖') + (d.reduce ? '平' : '开'),
    d.state,
    '成交 ' + d.filled + '/' + d.qty,
    '提交 ' + d.count + ' 次',
    d.price ? '挂价 ' + d.price : '',
  ]
    .filter(Boolean)
    .join(' · ')
  strip.progress(d.done ? '' : $('progress').textContent)
  if (d.done) message(d.state)
})
$('stop').onclick = () =>
  invoke('stop').catch((err) => message(err.message, true))

let tradeLocked = false
function showLock() {
  $('lock').textContent = tradeLocked ? '已锁定' : '交易锁'
  $('lock').setAttribute('aria-pressed', String(tradeLocked))
  document.body.classList.toggle('tradeLocked', tradeLocked)
}
function lockTrading(enabled) {
  return act(async () => {
    tradeLocked = await invoke('lock', { enabled })
    showLock()
    localStorage.setItem('trade.locked', String(tradeLocked))
    message(
      tradeLocked
        ? '手动交易已锁定。已有委托和保护任务继续运行。'
        : '手动交易已解锁',
    )
  })
}
$('lock').onclick = () => lockTrading(!tradeLocked)
if (!observer)
  shortcuts((id) => {
    if (!asset || busy || marked) return
    if (id === 'lock') {
      if (!tradeLocked) lockTrading(true)
      return
    }
    if (tradeLocked || !mode || !live) return
    if (id === 'submit') {
      if (!$('submit').disabled && !document.body.classList.contains('zen'))
        $('ticket').requestSubmit($('submit'))
    } else if (
      Object.hasOwn(intents, id) &&
      (id !== 'closePos' || $('venue').value === 'PERP')
    )
      $(id).click()
  })
$('quickExit').onclick = () => $('quickDialog').close()
function positions() {
  return current.filter((x) => x.field === 'position').map((x) => x.row)
}
function canTrade(row) {
  return (
    !busy &&
    !tradeLocked &&
    mode &&
    live &&
    row.symbol === asset.symbol &&
    row.category?.toUpperCase() === 'USDT-FUTURES' &&
    asset.feed === 'BITGET:PERP'
  )
}
function otherPrice(row, field) {
  const opposite = field === 'takeProfit' ? 'stopLoss' : 'takeProfit'
  const list = current.filter(
    (x) =>
      x.field === opposite && (!x.row.posSide || x.row.posSide === row.posSide),
  )
  return list.length === 1 ? list[0].price : null
}
function closePosition(row, percent, kind, price, reverse = false) {
  if (!canTrade(row)) return
  act(async () => {
    const chase = kind === 'chase'
    try {
      if (chase) {
        $('task').hidden = $('stop').hidden = false
        $('progress').textContent = '正在准备平仓追单…'
        strip.progress($('progress').textContent)
        await invoke('chase', {
          anchor: row,
          percent,
          reduce: true,
          side: row.posSide === 'long' ? 'sell' : 'buy',
          strategy: policy(true),
        })
        return
      }
      const r = await invoke('quickClose', {
        ...row,
        percent,
        kind,
        price,
        reverse,
      })
      if (r.skipped) return
      manual = null
      $('clientOid').value = r.clientOid
      $('lookupRow').open = !!r.error
      if (kind !== 'market' && !r.error)
        showManual({ ...r, symbol: asset.symbol })
      else
        message(r.error || '已提交市价平仓，请核对成交和剩余保护单', !!r.error)
      if (reverse && !r.error) {
        const result = await invoke('snapshot')
        if (
          !result.positions ||
          result.positions.length ||
          result.orders.length ||
          result.strategies?.length
        ) {
          message('平仓未确认或仍有挂单，未准备反向委托，请核对仓位。', true)
          return
        }
        side = row.posSide === 'long' ? 'sell' : 'buy'
        closing = false
        orderType = 'market'
        $('position').value = 'one'
        updateTicket()
        openUnit = 'base'
        updateTicket()
        $('qty').value = row.total
        message('已确认空仓，反向市价开仓仅填入下单区，请核对后自行提交。')
      }
    } finally {
      if (chase) {
        strip.progress('')
        $('stop').hidden = $('task').hidden = true
      }
      await loadOrders()
    }
  })
}
const positionDialog = $('positionDialog')
$('positionExit').onclick = () => positionDialog.close()
function positionMenu(row, title) {
  $('positionTitle').textContent =
    asset.symbol +
    ' · ' +
    (row.posSide === 'long' ? '多仓' : '空仓') +
    ' · ' +
    title
  const body = $('positionBody')
  body.replaceChildren()
  positionDialog.showModal()
  return body
}
function addButton(parent, label, fn) {
  const b = document.createElement('button')
  b.textContent = label
  b.onclick = fn
  parent.append(b)
  return b
}
function morePosition(row) {
  if (!canTrade(row)) return
  const body = positionMenu(row, '管理仓位')
  const exits = current.filter(
    (x) =>
      x.field === 'price' &&
      x.row.side === (row.posSide === 'long' ? 'sell' : 'buy') &&
      (row.holdMode === 'one_way_mode'
        ? x.row.reduceOnly === 'yes'
        : x.row.posSide === row.posSide),
  )
  body.textContent = exits.length
    ? '选择要撤销的平仓挂单'
    : '当前没有可撤的普通平仓挂单'
  for (const item of exits)
    addButton(body, '撤单 · ' + item.row.qty + ' @ ' + item.price, () => {
      positionDialog.close()
      lineAction('cancel', item)
    })
  if (row.holdMode === 'one_way_mode') {
    const note = document.createElement('small')
    note.textContent =
      '分步反手先市价全平。仅当已确认空仓、没有委托或保护单时，才填入反向草稿，开仓需另行提交。'
    body.append(note)
    const b = addButton(body, '分步反手 · 先平仓', () => {
      positionDialog.close()
      closePosition(row, 100, 'market', undefined, true)
    })
    b.disabled = +row.total !== +row.available
  }
}
function protectPosition(row, field, price, entry = false) {
  if (!canTrade(row)) return
  if (!entry && !price) {
    const body = positionMenu(
      row,
      field === 'takeProfit' ? '整仓止盈' : '整仓止损',
    )
    body.textContent = '开仓均价 ' + row.avgPrice + ' · 标记价触发，市价执行'
    const input = document.createElement('input')
    input.placeholder = '输入触发价 USDT'
    input.inputMode = 'decimal'
    body.append(input)
    const info = document.createElement('small')
    body.append(info)
    input.oninput = async () => {
      const x = input.value
      const result = await invoke('guardPreview', {
        anchor: row,
        field,
        price: x,
        other: otherPrice(row, field),
      }).catch(() => null)
      if (x === input.value) info.textContent = result || ''
    }
    const next = addButton(body, '核对保护价', () => {
      if (!(+input.value > 0)) return
      positionDialog.close()
      protectPosition(row, field, input.value.trim())
    })
    input.onkeydown = (e) => {
      if (e.key === 'Enter') next.click()
    }
    input.focus()
    return
  }
  act(async () => {
    let result
    try {
      result = await invoke('setGuard', { field, price, entry, anchor: row })
      if (result.skipped) return
      message(
        result.verified
          ? '已核实整仓保护价 ' + result.price
          : '未核实保护单，请先检查交易所委托，勿重复提交。',
        !result.verified,
      )
    } finally {
      if (!result?.skipped) await loadOrders()
    }
  })
}
function markExtras(reduce, direction) {
  const parts = $('markParts'),
    guards = $('markProtect')
  parts.replaceChildren()
  guards.replaceChildren()
  if (tradeLocked || !mode) return
  for (const row of positions()) {
    const long = row.posSide === 'long'
    if (reduce && direction === (long ? 'sell' : 'buy')) {
      for (const percent of [25, 50, 75, 100]) {
        const b = addButton(parts, percent + '%', () => {
          const price = marked.price
          markDialog.close()
          closePosition(row, percent, 'chart', price)
        })
        b.title = '按可平数量的 ' + percent + '% 在选价挂单，确认后提交'
        b.disabled = !(+row.available > 0)
      }
    }
    for (const [field, name] of [
      ['takeProfit', '止盈'],
      ['stopLoss', '止损'],
    ]) {
      addButton(guards, (long ? '多仓' : '空仓') + name, () => {
        const price = marked.price
        markDialog.close()
        protectPosition(row, field, price)
      })
    }
  }
}
$('copyLevel').onclick = async () => {
  try {
    await invoke('copyLevel', { price: marked.price })
    message('价格已复制')
  } catch {
    message('无法复制，请检查剪贴板权限', true)
  }
  markDialog.close()
}
$('alertLevel').onclick = () => {
  if (alerts.has(asset.id)) alerts.delete(asset.id)
  else {
    const now = lastPrices.get(asset.id)
    if (!now) return message('请等待实时价格', true)
    alerts.set(asset.id, { price: marked.price, above: +marked.price > now })
    message(
      '本机提醒已开启 · ' +
        asset.symbol +
        ' ' +
        marked.price +
        ' · 关闭主窗口后失效',
    )
  }
  markDialog.close()
}
const lastPrices = new Map()
function checkAlerts(quotes) {
  for (const [id, q] of Object.entries(quotes)) {
    if (!(q.price > 0)) continue
    lastPrices.set(id, q.price)
    const a = alerts.get(id)
    if (!a || !(a.above ? q.price >= +a.price : q.price <= +a.price)) continue
    alerts.delete(id)
    const text = id.split(':').slice(1).join(' ') + ' 已触及 ' + a.price
    $('alertNotice').hidden = false
    $('alertNotice').textContent = text + '  ×'
    redrawLevels()
  }
}
$('alertNotice').onclick = () => ($('alertNotice').hidden = true)

function quick(row) {
  if (busy || tradeLocked || !mode || !live) return
  $('quickTitle').textContent =
    asset.symbol + (row.posSide === 'long' ? ' · 市价平多' : ' · 市价平空')
  $('quickNote').textContent =
    '可平 ' +
    row.available +
    ' ' +
    asset.base +
    ' · ' +
    (mode === 'live' ? '实盘' : '模拟盘')
  $('fractions').replaceChildren()
  for (const percent of [25, 50, 75, 100]) {
    const b = document.createElement('button')
    b.textContent = percent + '%'
    b.onclick = () => {
      $('quickDialog').close()
      closePosition(row, percent, 'market')
    }
    $('fractions').append(b)
  }
  $('quickDialog').showModal()
}
function lineAction(type, item, price) {
  if (type === 'zonePreview') {
    const anchor = item.field === 'position' ? item.row : undefined
    return invoke('zonePreview', {
      positions: positions(),
      strategies: guards,
      ...price,
      anchor,
      other: anchor && otherPrice(anchor, price.field),
      edit: { ...price, posSide: anchor?.posSide, orderId: item.row.orderId },
    })
  }
  if (
    busy ||
    tradeLocked ||
    !mode ||
    !current.some((x) => x.key === item.key && x.price === item.price)
  )
    return
  if (type === 'takeProfit' || type === 'stopLoss')
    return protectPosition(item.row, type, price)
  if (type === 'close') return quick(item.row)
  const action =
    type === 'amend'
      ? 'amend'
      : item.field === 'price'
        ? 'cancel'
        : 'cancelProtection'
  act(async () => {
    let result
    try {
      result = await invoke(action, {
        orderId: item.row.orderId,
        previous: item.price,
        field: item.field,
        price,
      })
      if (result.skipped) return
      if (action !== 'amend') message('已请求撤单，请核对当前委托')
      else
        message(
          result.verified
            ? '已核实改价至 ' + price
            : '改价结果待核实，请刷新查看，勿重复提交',
          !result.verified,
        )
    } finally {
      if (!result?.skipped) await loadOrders()
    }
  })
}
function setState() {
  strip.state(busy || tradeLocked || !mode, live)
  $('reviewOpen').disabled = busy
  $('lock').disabled = busy
  $('environment').textContent = observer
    ? '只读观察窗口'
    : mode === 'live'
      ? '实盘 · 真实资金'
      : mode
        ? '模拟盘 · 已连接'
        : '模拟盘 · 未连接'
  document.body.classList.toggle('live', mode === 'live')
  $('keys').textContent = mode ? '断开 API' : '连接 API'
  $('lookupRow').hidden = !mode
  for (const id of [
    'activation',
    'protect',
    'policy',
    'keys',
    'symbol',
    'layout',
    'venue',
    'connect',
    'dismiss',
    'remember',
    'forgetKeys',
    'replaceKeys',
    'liveCheck',
    'phrase',
    'key',
    'secret',
    'mode',
    'price',
    'qty',
    'leverage',
    'position',
    'closePos',
    'buy',
    'sell',
  ])
    $(id).disabled = busy
  for (const button of [...typeButtons, ...unitButtons]) button.disabled = busy
  $('setLev').disabled = busy || !mode || tradeLocked
  $('refresh').disabled = $('lookup').disabled = busy || !mode
  updateSubmit()
  if (marked) markState()
  $('state').textContent = live ? '实时行情' : '行情未连接'
  $('state').className = live ? 'up' : 'down'
}
const sizeKey = () => ['ticket.v1', mode || 'demo', asset.id].join('.')
const unitButtons = [...$('sizeMode').children]
let openUnit = 'base'
const sizeMode = () => ($('sizeMode').hidden ? 'base' : openUnit)
const sizeInput = () => ({
  sizeMode: sizeMode(),
  leverage: $('leverage').value,
})
let quantityKey,
  sizeScope,
  activeLeverage,
  requestNumber = 0
function updateSizing(perp, amount) {
  const scope = sizeKey()
  const changed = scope !== sizeScope
  if (changed) {
    sizeScope = scope
    activeLeverage = null
    $('leverage').value = ''
    const saved = localStorage.getItem(scope + '.unit')
    openUnit = unitButtons.some((button) => button.value === saved)
      ? saved
      : 'base'
  }
  $('sizeMode').hidden = !perp || closing
  for (const button of unitButtons)
    button.setAttribute('aria-pressed', String(button.value === openUnit))
  const kind = sizeMode()
  const key = scope + '.' + (closing ? 'close' : amount ? 'spotAmount' : kind)
  if (quantityKey !== key) {
    quantityKey = key
    $('qty').value = localStorage.getItem(key) || ''
  }
  $('qtyName').textContent =
    kind === 'margin'
      ? '开仓成本'
      : kind === 'quote'
        ? '名义金额'
        : amount
          ? '金额'
          : '数量'
  $('qtyUnit').textContent = amount || kind !== 'base' ? 'USDT' : asset.base
  $('qty').placeholder =
    kind === 'margin'
      ? '保证金，不含手续费'
      : kind === 'quote'
        ? '输入名义金额'
        : '输入委托数量'
  $('leverageRow').hidden = !perp || closing
  $('leverage').required = kind === 'margin'
  renderLeverage()
  if (changed && perp && mode) loadSizing()
}
function leveragePending(kind = sizeMode(), leverage = $('leverage').value) {
  return kind === 'margin' && (!activeLeverage || activeLeverage !== leverage)
}
function renderLeverage() {
  $('currentLev').textContent = activeLeverage
    ? '全仓 ' + activeLeverage + '×'
    : mode
      ? '全仓杠杆未核实'
      : '全仓杠杆'
  const changed =
    !!$('leverage').value && $('leverage').value !== activeLeverage
  $('setLev').classList.toggle('pending', changed)
  $('setLev').textContent =
    changed && mode
      ? '应用杠杆'
      : !activeLeverage && mode
        ? '读取杠杆'
        : '设置杠杆'
  updateSubmit()
}
async function loadSizing() {
  const n = ++requestNumber,
    scope = sizeKey()
  const result = await invoke('sizeInfo').catch(() => null)
  if (n !== requestNumber || scope !== sizeKey() || !mode) return
  activeLeverage = result?.leverage
  if (!$('leverage').value) $('leverage').value = activeLeverage || ''
  renderLeverage()
  if (markDialog.open && marked?.sizeMode === 'margin') markIntent(marked.side)
  panel.update()
}
for (const button of unitButtons)
  button.onclick = () => {
    openUnit = button.value
    localStorage.setItem(sizeKey() + '.unit', openUnit)
    updateTicket()
  }
$('qty').addEventListener('input', () => {
  const value = $('qty').value.trim()
  if (!value) localStorage.removeItem(quantityKey)
  else if (/^(0|[1-9]\d{0,17})(\.\d{1,18})?$/.test(value) && Number(value) > 0)
    localStorage.setItem(quantityKey, value)
})
$('leverage').oninput = () => {
  renderLeverage()
  panel.update()
}
$('leverage').onkeydown = (e) => {
  if (e.key === 'Enter') e.preventDefault()
}
$('setLev').onclick = () =>
  act(async () => {
    const leverage = $('leverage').value
    if (!activeLeverage && !leverage) return loadSizing()
    requestNumber++
    const result = await invoke('leverage', { leverage })
    if (result.skipped) return
    activeLeverage = result.leverage
    $('leverage').value = activeLeverage
    renderLeverage()
    message(
      asset.symbol + ' 全仓杠杆已核实为 ' + activeLeverage + '×，未提交订单。',
    )
  })

function updateSubmit() {
  $('submit').disabled =
    tradeLocked ||
    busy ||
    !mode ||
    !live ||
    leveragePending() ||
    (closing && !side) ||
    (orderType === 'join' && !best)
}
function renderBest() {
  if (closing && !side) {
    $('bestSide').textContent = '同向一价'
    $('bestPrice').textContent = '—'
    $('bestPrice').className = ''
    updateSubmit()
    return
  }
  const buy = side === 'buy'
  $('bestSide').textContent =
    (mode === 'demo' ? '模拟' : '') + (buy ? '买一' : '卖一')
  $('bestPrice').textContent =
    best?.[buy ? 'bid' : 'ask'] || (mode ? '等待盘口' : '请连接 API')
  $('bestPrice').className = buy ? 'up' : 'down'
  updateSubmit()
}
function syncBest() {
  const enabled = orderType === 'join'
  $('bestRow').hidden = !enabled
  const key = enabled && mode ? mode + asset.id : null
  if (key !== subscription) {
    subscription = key
    best = null
    const token = ++watch
    if (mode)
      invoke('watchBest', { enabled, watch: token }).catch((err) => {
        if (token === watch) message(err.message, true)
      })
  }
  renderBest()
}
function showManual(result) {
  manual = result
  const label = {
    live: '已挂单',
    partially_filled: '部分成交',
    filled: '已成交',
    cancelled: '已撤销',
    canceled: '已撤销',
    rejected: '已拒绝',
  }[result.status]
  $('lookupRow').open = !label
  message(
    result.symbol +
      ' · 单次挂单 · ' +
      result.price +
      ' · ' +
      (label || (result.error || '状态待确认') + '，请先查单') +
      ' · 不自动重试',
    !label || ['cancelled', 'canceled', 'rejected'].includes(result.status),
  )
}
function updateTicket() {
  const perp = $('venue').value === 'PERP',
    market = orderType === 'market'
  const supported = perp && ['BTCUSDT', 'ETHUSDT'].includes(asset.symbol)
  $('chaseOption').hidden = !supported
  if (!supported && orderType === 'chase') orderType = 'limit'
  for (const button of typeButtons)
    button.setAttribute('aria-pressed', String(button.value === orderType))
  syncDirection()
  syncBest()
  const chase = orderType === 'chase'
  $('activationRow').hidden = !chase || !isClose()
  $('activation').value = ''
  $('policy').hidden = !chase
  if (chase) showPolicy()
  const amount = !perp && market && side === 'buy'
  $('priceLabel').hidden = market || chase || orderType === 'join'
  $('price').required = !market && !chase && orderType !== 'join'
  $('position').hidden = $('closePos').hidden = !perp
  updateSizing(perp, amount)
  $('protect').hidden = !supported || closing
  panel.update()
}
function syncDirection() {
  const perp = $('venue').value === 'PERP'
  if (closing) side = closeTarget().side
  const selected = closing ? 'closePos' : side
  for (const id of Object.keys(intents)) {
    const active = id === selected
    $(id).textContent = choiceLabel(id, perp)
    $(id).classList.toggle('chosen', active)
    $(id).setAttribute('aria-pressed', String(active))
  }
  if (closing && !side) {
    $('submit').classList.remove('red')
    $('submit').textContent = closeTarget().error
    return
  }
  const intent = actionLabel(selected, perp)
  const chase = orderType === 'chase'
  $('submit').textContent =
    (mode === 'live' ? '实盘 · ' : '') +
    (chase
      ? '预览自动追单 · '
      : orderType === 'join'
        ? '一键挂单 · '
        : '预览') +
    intent +
    (closing && $('position').value === 'one' ? ' · 只减仓' : '')
  $('submit').classList.toggle('red', side === 'sell')
}
// A secondary click only selects a level. The dialog owns the draft until submission.
let marked
const markDialog = $('markDialog')
function markState() {
  $('markSend').disabled =
    tradeLocked ||
    !mode ||
    !live ||
    busy ||
    !marked?.side ||
    leveragePending(marked.sizeMode, marked.leverage) ||
    !$('markQty').value.trim()
}
let estimateRevision = 0
async function markEstimate() {
  const revision = ++estimateRevision
  const label = $('markEstimate')
  label.textContent = ''
  const qty = $('markQty').value.trim()
  if (!mode || !qty || !marked?.side || $('venue').value !== 'PERP') return
  const result = await invoke('preview', {
    ...marked,
    qty,
    frame,
    orderType: 'chart',
    positionMode: $('position').value,
  }).catch(() => null)
  if (revision !== estimateRevision || !markDialog.open || !result?.estimate)
    return
  label.textContent = result.estimate
  if (markDialog.getBoundingClientRect().bottom > innerHeight - 8)
    markDialog.style.top =
      Math.max(6, innerHeight - markDialog.offsetHeight - 8) + 'px'
}
function markIntent(id) {
  const reduce = id === 'closePos'
  const direction = reduce ? closeTarget().side : id
  const perp = $('venue').value === 'PERP'
  const kind = perp && !reduce ? openUnit : 'base'
  const key = sizeKey() + '.' + (reduce ? 'close' : kind)
  if (marked.key !== key) {
    $('markQty').value =
      key === quantityKey ? $('qty').value : localStorage.getItem(key) || ''
  }
  const protection =
    perp && !reduce && ['BTCUSDT', 'ETHUSDT'].includes(asset.symbol)
      ? panel.selected(direction)
      : undefined
  const leverage = $('leverage').value
  Object.assign(marked, {
    key,
    side: direction,
    reduce,
    sizeMode: kind,
    leverage,
    protection,
  })
  for (const b of $('markChoices').children)
    b.setAttribute('aria-pressed', String(b.value === id))
  $('markUnit').textContent =
    kind === 'margin'
      ? '成本 USDT × ' + (leverage || '—')
      : kind === 'quote'
        ? '名义金额 USDT'
        : '数量 ' + asset.base
  $('markNote').textContent = [
    !mode ? '请先连接 API' : '',
    perp
      ? $('position').value === 'one'
        ? reduce
          ? '单向 · 只减仓'
          : '单向持仓'
        : '双向持仓'
      : '',
    leveragePending(kind, leverage) ? '请先在开仓面板核实并设置杠杆' : '',
    protection ? panel.summary(protection) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  $('markSend').textContent = direction
    ? (mode === 'live' ? '实盘' : '模拟盘') + ' · 挂单' + actionLabel(id, perp)
    : closeTarget().error
  $('markSend').classList.toggle('red', direction === 'sell')
  markExtras(reduce, direction)
  markState()
  markEstimate()
}
$('grid').addEventListener('contextmenu', (e) => {
  e.preventDefault()
  if (observer || busy || !asset || markDialog.open || !live) return
  const pane = chart.active()
  if (!pane.plot.contains(e.target)) return
  const rect = pane.plot.getBoundingClientRect()
  if (!pane.chart.canMarkPrice(e.clientX - rect.left)) return
  const value = chart.priceForY(e.clientY - rect.top)
  if (!(value > 0)) return
  const price = value.toFixed(asset.precision)
  if (!(Number(price) > 0)) return
  marked = { price }
  $('alertLevel').textContent = alerts.has(asset.id)
    ? '取消价格提醒'
    : '价格提醒'
  const perp = $('venue').value === 'PERP'
  $('markTitle').textContent = asset.symbol + (perp ? ' · 永续' : ' · 现货')
  $('markPrice').textContent = price + ' USDT'
  $('markChoices').replaceChildren()
  for (const id of Object.keys(intents)) {
    if (!perp && id === 'closePos') continue
    const b = document.createElement('button')
    b.value = id
    b.textContent = choiceLabel(id, perp)
    b.classList.toggle('red', id === 'sell')
    b.onclick = () => markIntent(id)
    $('markChoices').append(b)
  }
  markIntent(closing ? 'closePos' : side)
  redrawLevels()
  markDialog.showModal()
  const { offsetWidth: w, offsetHeight: h } = markDialog
  markDialog.style.left =
    Math.max(6, Math.min(e.clientX + 10, rect.right - w - 6)) + 'px'
  markDialog.style.top =
    Math.max(6, Math.min(e.clientY + 10, innerHeight - h - 8)) + 'px'
})
$('markQty').oninput = () => {
  markState()
  markEstimate()
}
$('markClose').onclick = () => markDialog.close()
markDialog.onclick = (e) => {
  if (e.target === markDialog) markDialog.close()
}
markDialog.onclose = () => {
  // A queued close event can arrive after a second right-click.
  if (markDialog.open) return
  marked = null
  redrawLevels()
}
$('markSend').onclick = () => {
  if (
    !marked?.side ||
    leveragePending(marked.sizeMode, marked.leverage) ||
    (marked.reduce && marked.side !== closeTarget().side) ||
    !markDialog.open ||
    tradeLocked ||
    busy ||
    !live ||
    !mode
  )
    return
  const { key, ...draft } = marked
  const qty = $('markQty').value.trim()
  markDialog.close()
  act(async () => {
    const result = await invoke('place', {
      ...draft,
      qty,
      positionMode: $('position').value,
      frame,
      orderType: 'chart',
    })
    $('clientOid').value = result.clientOid
    showManual({ ...result, symbol: asset.symbol })
    if (key === quantityKey) $('qty').value = qty
    try {
      localStorage.setItem(key, qty)
    } catch {}
    await loadOrders()
  })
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
    if (orderType !== 'limit') {
      orderType = 'limit'
      updateTicket()
    }
    $('price').value = row.value
    panel.update()
  }
  cells.push({ row, labels })
  $('depth').append(row)
}
function draw() {
  scheduled = false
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
api.listen((rev, period, payload, id) => {
  if (rev !== revision) return
  const d = JSON.parse(payload)
  chart.receive(id, period, d)
  if (asset.id !== id) return
  if (d.online !== undefined) {
    live = d.online
    setState()
  }
  if (d.quotes) checkAlerts(d.quotes)
  if (d.quotes?.[asset.id]) quote = d.quotes[asset.id]
  if (d.book) depth = d.book
  if (!scheduled && (quote || depth)) {
    scheduled = true
    requestAnimationFrame(draw)
  }
})
function choose() {
  const id = 'BITGET:' + $('venue').value + ':' + $('symbol').value
  chart.sync(instruments.find((item) => item.id === id))
}
function selectAsset(id) {
  $('symbol').value = id.split(':')[2]
  $('venue').value = id.split(':')[1]
  if (asset?.id !== id) {
    $('task').hidden = true
    $('audit').hidden = true
    current = []
    holdings = []
    if (!side) side = 'buy'
    asset = instruments.find((i) => i.id === id)
    $('price').value = ''
    closing = false
    $('orderScope').textContent = '下单 · ' + asset.symbol
    $('orderSymbol').textContent = asset.symbol
    $('baseQty').textContent = '数量 (' + asset.base + ')'
    for (const id of ['last', 'low', 'high', 'pct']) $(id).textContent = '—'
    $('funding').textContent = ''
    if (observer) {
      chart.levels([])
      overlays.postMessage({ request: true })
    } else {
      updateTicket()
      strip.update([], asset)
      renderOrders([])
      if (mode) refresh()
    }
  }
  live = false
  quote = null
  depth = { asks: [], bids: [] }
  draw()
  setState()
}
function renderOrders(rows, withDetails = false) {
  current = rows
    .filter((r) => +r.price > 0)
    .map((r) => ({
      key: 'order' + r.orderId,
      row: r,
      field: 'price',
      price: r.price,
      clientOid: r.clientOid,
      title:
        (r.makerTarget ? '止盈 · ' : '') +
        (r.side === 'buy' ? '买 ' : '卖 ') +
        r.qty,
      color: r.makerTarget || r.side === 'buy' ? '#24c7a0' : '#fd6779',
    }))
  if (!withDetails) redrawLevels()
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
      (row.makerTarget ? '止盈 ' : '') + (row.side === 'buy' ? '买入' : '卖出'),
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
    panel.update()
  }
}
let refreshing = false,
  refreshAgain = false
async function scheduleRefresh() {
  if (refreshing) {
    refreshAgain = true
    return
  }
  refreshing = true
  try {
    do {
      refreshAgain = false
      await loadOrders()
    } while (refreshAgain && mode)
  } finally {
    refreshing = false
  }
}
async function loadOrders() {
  const n = ++generation
  const id = asset.id
  try {
    const result = await invoke('snapshot', { display: true })
    if (n !== generation || id !== asset.id || !mode) return
    renderOrders(result.orders, true)
    renderDetails(result.positions, result.strategies, result.zones)
    $('audit').textContent = result.audit || ''
    $('audit').hidden = !result.audit
    if (result.warning) warn(result.warning)
  } catch (err) {
    if (n !== generation || id !== asset.id || !mode) return
    warn('交易数据可能过期 · ' + err.message)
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
      $('task').hidden = true
      generation++
      warn('')
      $('audit').hidden = true
      manual = null
      mode = null
      sizeScope = null
      holdings = []
      journal.clear()
      strip.update([], asset)
      $('clientOid').value = ''
      renderOrders([])
      updateTicket()
      message(
        '已断开 API，客户端联动已停止。已有订单仍由交易所处理，请核对持仓。',
      )
    })
  return act(async () => {
    savedKeys = await invoke('savedKeys')
    $('credentials').reset()
    $('mode').onchange()
    $('settingsDialog').showModal()
  }).then(() => {
    if ($('settingsDialog').open)
      ($('key').hidden ? $('phrase') : $('key')).focus()
  })
}
let savedKeys = {}
function showKeys(saved) {
  $('keyError').textContent = ''
  $('key').value = $('secret').value = $('phrase').value = ''
  $('key').hidden = $('secret').hidden = $('rememberRow').hidden = saved
  $('key').required = $('secret').required = !saved
  $('savedRow').hidden = !saved
  $('remember').checked = true
  $('forgetKeys').textContent = '删除'
  $('connect').textContent = saved ? '解锁并连接' : '验证并连接'
}
$('mode').onchange = () => {
  const actual = $('mode').value === 'live'
  $('liveLabel').hidden = !actual
  $('liveCheck').required = actual
  $('liveCheck').checked = false
  showKeys(savedKeys[$('mode').value])
}
$('replaceKeys').onclick = () => {
  showKeys(false)
  $('key').focus()
}
$('forgetKeys').onclick = () => {
  if ($('forgetKeys').textContent === '删除') {
    $('forgetKeys').textContent = '确认删除'
    return
  }
  act(async () => {
    try {
      savedKeys = await invoke('forgetKeys', { environment: $('mode').value })
      $('mode').onchange()
    } catch (err) {
      $('keyError').textContent = err.message
    }
  })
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
      const result = await invoke('connect', {
        keys,
        saved: !$('savedRow').hidden,
        remember: $('remember').checked,
        liveConfirmed: $('liveCheck').checked,
      })
      sizeScope = null
      mode = result.mode
      $('settingsDialog').close()
      renderOrders(result.orders)
      await loadOrders()
      updateTicket()
      message(
        result.warning || '已连接。同向一价和图上挂单点击即下单。',
        !!result.warning,
      )
    } catch (err) {
      $('keyError').textContent = err.message
    }
  })
}
// Editing a quantity or looking up an order must not implicitly send a trade.
$('ticket').addEventListener('keydown', (e) => {
  if (orderType === 'join' && e.key === 'Enter' && e.target.tagName === 'INPUT')
    e.preventDefault()
})
$('ticket').onsubmit = (e) => {
  e.preventDefault()
  if (
    tradeLocked ||
    !mode ||
    !live ||
    !side ||
    leveragePending() ||
    (closing && side !== closeTarget().side)
  )
    return
  act(async () => {
    const type = orderType
    const chase = type === 'chase'
    panel.update()
    $('task').hidden = !chase
    if (chase) {
      $('task').hidden = false
      $('stop').hidden = false
      $('progress').textContent = '正在连接交易通道…'
      message('正在准备追单…')
    }
    let result
    try {
      result = await invoke(chase ? 'chase' : 'place', {
        activation:
          chase && isClose() ? $('activation').value.trim() : undefined,
        protection: panel.selected(),
        frame,
        strategy: chase ? policy() : undefined,
        postOnly: type === 'post',
        side,
        orderType: type === 'post' ? 'limit' : type,
        ...sizeInput(),
        qty: $('qty').value.trim(),
        price: $('price').value,
        positionMode: $('position').value,
        reduce: closing,
      })
    } catch (err) {
      if (chase) {
        $('stop').hidden = true
        $('progress').textContent = err.message
      }
      throw err
    }
    if (chase) {
      $('activation').value = ''
      await loadOrders()
      return
    }
    if (result.skipped) return
    manual = null
    $('clientOid').value = result.clientOid
    if (type === 'join') {
      showManual({ ...result, symbol: asset.symbol })
      await loadOrders()
      return
    }
    $('lookupRow').open = !!result.error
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
$('position').onchange = updateTicket
for (const button of typeButtons)
  button.onclick = () => {
    if (orderType === button.value) return
    orderType = button.value
    updateTicket()
  }
for (const id of Object.keys(intents))
  $(id).onclick = () => {
    closing = id === 'closePos'
    if (!closing) side = id
    updateTicket()
  }
$('symbol').onchange = $('venue').onchange = choose
$('ind').onclick = () => {
  indicatorPanel($('indBody'), chart.active().chart)
  $('indDialog').showModal()
}
$('indDialog').onclose = () => chart.remember()
$('indClose').onclick = () => $('indDialog').close()
$('indDialog').onclick = (e) => {
  if (e.target === $('indDialog')) $('indDialog').close()
}
async function start() {
  instruments = await api.instruments()
  for (const item of instruments.filter((i) => i.feed === 'BITGET:SPOT'))
    $('symbol').add(new Option(item.base + '/USDT', item.symbol))
  for (const f of instruments[0].frames) {
    const b = document.createElement('button')
    b.value = f
    b.textContent =
      f === '1Dutc' ? '日线' : f.replace('m', '分').replace('H', '小时')
    b.onclick = () => chart.setFrame(f)
    $('frames').append(b)
  }
  const restored = instruments.find((item) => item.id === chart.initialId)
  if (restored) {
    $('symbol').value = restored.symbol
    $('venue').value = restored.id.split(':')[1]
  }
  choose()
  if (!observer && localStorage.getItem('trade.locked') === 'true')
    await lockTrading(true)
  api.onChart((action, args) => chart.command(action, args))
  document.body.inert = false
}
start()
