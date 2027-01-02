import { pointControl } from './point-panel.js'
import { seconds, points, acceptsFrame } from '../market/frames.js'
import { indicatorPanel } from './indicators.js'
import btc from 'cryptocurrency-icons/svg/color/btc.svg'
import eth from 'cryptocurrency-icons/svg/color/eth.svg'
import sol from 'cryptocurrency-icons/svg/color/sol.svg'
import bnb from 'cryptocurrency-icons/svg/color/bnb.svg'
import xrp from 'cryptocurrency-icons/svg/color/xrp.svg'
import doge from 'cryptocurrency-icons/svg/color/doge.svg'
import ada from 'cryptocurrency-icons/svg/color/ada.svg'
import avax from 'cryptocurrency-icons/svg/color/avax.svg'
import link from 'cryptocurrency-icons/svg/color/link.svg'
import dot from 'cryptocurrency-icons/svg/color/dot.svg'
import ltc from 'cryptocurrency-icons/svg/color/ltc.svg'
import trx from 'cryptocurrency-icons/svg/color/trx.svg'
import {
  Settings,
  Maximize,
  Minimize,
  PanelRight,
  Search,
  ChevronDown,
  Camera,
  RotateCcw,
  ChartCandlestick,
  ChartLine,
  ChartSpline,
  Expand,
  X,
  Star,
  createElement,
} from 'lucide'
import { setupTianqin, changingSession } from './tianqin.js'
import { graph } from './chart.js'
const icons = { btc, eth, sol, bnb, xrp, doge, ada, avax, link, dot, ltc, trx }
const $ = (id) => document.getElementById(id)
let assets, tq
const base = (s) => assets[s].base
const pair = (s) =>
  tq
    ? assets[s].symbol.replace('KQ.m@', '') +
      (assets[s].symbol.startsWith('KQ.m@') ? ' 主连' : '')
    : base(s) + '/' + assets[s].quote
const tqLabel = (s) => {
  const code = assets[s].symbol
  return (
    ' ' +
    code.replace('KQ.m@', '').split('.')[0] +
    (code.startsWith('KQ.m@') ? ' 主连' : '')
  )
}
const img = (s) =>
  tq || !icons[base(s).toLowerCase()]
    ? ''
    : '<img alt="" src="' +
      icons[base(s).toLowerCase()].replaceAll('"', '%22') +
      '">'
const icon = (id, item) => $(id).replaceChildren(createElement(item))
const color = (v) => (v >= 0 ? 'up' : 'down')
const pct = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%')
const time = (ts) => new Date(ts + 28800000).toISOString().slice(11, 19)
function tick() {
  document.querySelector('time').textContent = time(Date.now()) + ' (UTC+8)'
}
tick()
setInterval(tick, 1000)
const names = {
  '1m': '1分',
  '5m': '5分',
  '15m': '15分',
  '30m': '30分',
  '1H': '1小时',
  '4H': '4小时',
  '1Dutc': '日线',
}
let configure
const chart = graph({ onStudies: () => configure?.() })
const dialog = document.querySelector('dialog')
function modal(title) {
  $('title').textContent = title
  $('body').replaceChildren()
  dialog.showModal()
}
dialog.onclick = (e) => {
  if (e.target === dialog) dialog.close()
}
$('close').onclick = () => dialog.close()
for (const [id, item] of Object.entries({
  settings: Settings,
  fullscreen: Maximize,
  mobile: PanelRight,
  search: Search,
  shot: Camera,
  kind: ChartCandlestick,
  reset: RotateCcw,
  expand: Expand,
  close: X,
}))
  icon(id, item)
$('ind').prepend(createElement(ChartSpline))
$('kind').onclick = () =>
  icon('kind', chart.switchKind() ? ChartLine : ChartCandlestick)
$('reset').onclick = chart.reset
$('shot').onclick = chart.save
$('expand').onclick = () => document.body.classList.toggle('focus')
$('mobile').onclick = () => document.body.classList.toggle('show')
$('fullscreen').onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen()
document.onfullscreenchange = () =>
  icon('fullscreen', document.fullscreenElement ? Minimize : Maximize)
for (const id of ['settings', 'ind'])
  $(id).onclick = () => {
    modal(id === 'settings' ? '图表设置' : '技术指标')
    indicatorPanel($('body'), chart, id === 'settings')
  }
async function run() {
  const requested = new URLSearchParams(location.search).get('market') === 'tq'
  const config = await fetch(requested ? '/config?tq' : '/config').then((r) =>
    r.json(),
  )
  assets = config.assets
  tq = config.tq
  setupTianqin(config, modal)
  const starKey = tq ? 'tq-stars' : 'stars'
  const frames = [...new Set(Object.values(assets).flatMap((a) => a.frames))]
  const multiple = new Set(Object.values(assets).map((a) => a.feed)).size > 1
  const symbols = Object.keys(assets),
    quotes = {},
    nodes = {},
    format = {}
  const market = $('market')
  const feeds = new Map(Object.values(assets).map((a) => [a.feed, a.label]))
  for (const [id, label] of feeds) market.add(new Option(label, id))
  market.hidden = !multiple
  const requestedSymbol = new URLSearchParams(location.search).get('contract')
  const initial = tq
    ? symbols.find((k) => assets[k].symbol === requestedSymbol)
    : localStorage.getItem('lastPublicInstrument')
  const savedPoint = !tq && localStorage.getItem('lastPublicPoint')
  let symbol = symbols.includes(initial) ? initial : symbols[0],
    frame =
      points(savedPoint) && acceptsFrame(assets[symbol], savedPoint)
        ? savedPoint
        : assets[symbol].frames.includes('1H')
          ? '1H'
          : assets[symbol].frames[0],
    socket,
    book,
    trades = [],
    tab = 'book',
    favorites = false,
    sort = '',
    direction = -1
  market.onchange = () => {
    const next = symbols.filter((k) => assets[k].feed === market.value)
    favorites = false
    connect(
      next.find((k) => assets[k].symbol === assets[symbol].symbol) || next[0],
      frame,
    )
  }
  const saved =
    JSON.parse(localStorage.getItem(starKey) || 'null') ?? symbols.slice(0, 3)
  const stars = new Set(
    saved
      .map((id) =>
        assets[id] ? id : symbols.find((k) => assets[k].symbol === id),
      )
      .filter(Boolean),
  )
  for (const s of symbols) {
    format[s] = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: assets[s].precision,
      maximumFractionDigits: assets[s].precision,
    })
    const row = document.createElement('div')
    row.className = 'row'
    row.title = s
    row.innerHTML =
      '<div class="coin">' +
      img(s) +
      base(s) +
      '<small>' +
      (tq ? tqLabel(s) : '/' + assets[s].quote) +
      '</small><svg viewBox="0 0 94 26"><polyline stroke-width="2.4" fill="none" stroke="currentColor"/></svg></div><span>—</span><span>—</span>'
    row.onclick = () => connect(s, frame)
    nodes[s] = row
  }
  function list() {
    const ordered = symbols.filter(
      (s) =>
        assets[s].feed === assets[symbol].feed && (!favorites || stars.has(s)),
    )
    if (sort)
      ordered.sort(
        (a, b) =>
          direction *
          (sort === 'symbol'
            ? a.localeCompare(b)
            : (quotes[a]?.[sort] || 0) - (quotes[b]?.[sort] || 0)),
      )
    $('list').replaceChildren(...ordered.map((s) => nodes[s]))
    if (!ordered.length)
      $('list').innerHTML = '<button id="add">+ 添加自选</button>'
    if ($('add')) $('add').onclick = search
    $('all').classList.toggle('active', !favorites)
    $('fav').classList.toggle('active', favorites)
  }
  list()
  for (const id of ['all', 'fav'])
    $(id).onclick = () => {
      favorites = id === 'fav'
      list()
    }
  for (const id of ['Symbol', 'Price', 'Change'])
    $('sort' + id).onclick = () => {
      const key = id.toLowerCase()
      direction = sort === key ? -direction : -1
      sort = key
      list()
    }
  function search() {
    modal(tq ? '搜索合约' : '搜索交易对')
    const input = document.createElement('input')
    input.type = 'search'
    input.placeholder = tq ? '搜索合约或交易所' : '搜索币种或交易对'
    const box = document.createElement('div')
    $('body').append(input, box)
    input.focus()
    input.oninput = () => {
      box.replaceChildren()
      for (const s of symbols.filter((s) =>
        (s + ' ' + assets[s].label)
          .toUpperCase()
          .includes(input.value.trim().toUpperCase().replace('/', '')),
      )) {
        const row = document.createElement('div')
        row.className = 'result'
        row.innerHTML =
          '<button>' +
          img(s) +
          pair(s) +
          (multiple ? ' · ' + assets[s].label : '') +
          '</button><button title="切换自选"></button>'
        row.firstChild.onclick = () => {
          dialog.close()
          connect(s, frame)
        }
        const b = row.lastChild
        b.append(createElement(Star))
        b.classList.toggle('star', stars.has(s))
        b.onclick = () => {
          if (stars.has(s)) stars.delete(s)
          else stars.add(s)
          localStorage.setItem(starKey, JSON.stringify([...stars]))
          b.classList.toggle('star', stars.has(s))
          list()
        }
        box.append(row)
      }
      if (!box.children.length) box.textContent = '无匹配的交易对'
    }
    input.oninput()
  }
  $('search').onclick = $('pair').onclick = search
  function display(s) {
    const q = quotes[s],
      row = nodes[s],
      cls = color(q?.change)
    if (!q) return
    row.children[1].textContent = format[s].format(q.price)
    row.children[2].textContent = pct(q.change)
    row.children[2].className = cls
    const curve = row.querySelector('svg')
    curve.setAttribute('class', cls)
    if (q.line && curve.firstChild.getAttribute('points') !== q.line)
      curve.firstChild.setAttribute('points', q.line)
    if (s !== symbol) return
    $('mark').textContent = q.mark == null ? '—' : format[s].format(q.mark)
    $('funding').textContent =
      q.funding == null ? '—' : q.funding.toFixed(4) + '%'
    $('last').textContent = format[s].format(q.price)
    $('last').className = $('change').className = cls
    $('change').textContent = pct(q.change)
    $('high').textContent = q.high == null ? '—' : format[s].format(q.high)
    $('low').textContent = q.low == null ? '—' : format[s].format(q.low)
    $('amount').textContent =
      q.volume == null
        ? '—'
        : q.volume.toLocaleString('en-US', {
            maximumFractionDigits: 0,
          })
    document.title = $('last').textContent + ' ' + s + ' · Pulse'
  }
  const detail = $('detail')
  function renderBook() {
    const fmt = format[symbol].format
    if (tab === 'trades') {
      detail.innerHTML = trades
        .map(
          (t) =>
            '<div class="depth"><span class="' +
            (t.buy ? 'up' : 'down') +
            '">' +
            fmt(t.price) +
            '</span><span>' +
            t.size +
            '</span><span>' +
            time(t.ts) +
            '</span></div>',
        )
        .join('')
      return
    }
    if (!book) {
      detail.replaceChildren()
      return
    }
    if (!detail.querySelector('.middle')) {
      const row =
        '<div class="depth"><span></span><span></span><span></span></div>'
      detail.innerHTML =
        row.repeat(5) +
        '<div class="middle"><span></span><small>' +
        assets[symbol].quote +
        '</small></div>' +
        row.repeat(5)
    }
    function write(node, value) {
      if (node.textContent !== value) node.textContent = value
    }
    const levels = (rows, offset, cls) => {
      for (let i = 0; i < 5; i++) {
        const node = detail.children[offset + i],
          r = rows[i]
        node.hidden = !r
        if (!r) continue
        node.style.setProperty('--w', r.width + '%')
        node.style.setProperty(
          '--tint',
          cls === 'up' ? '#21c6a021' : '#ff576e21',
        )
        node.children[0].className = cls
        write(node.children[0], fmt(r.price))
        write(node.children[1], r.size.toFixed(tq ? 0 : 6))
        write(node.children[2], r.total.toFixed(tq ? 0 : 6))
      }
    }
    levels(book.asks, 0, 'down')
    levels(book.bids, 6, 'up')
    const q = quotes[symbol],
      mid = detail.children[5]
    mid.className = 'middle ' + color(q?.change)
    write(mid.firstChild, q ? fmt(q.price) : '—')
  }
  function switchTab(id) {
    tab = id
    if (!assets[symbol].channels.length) {
      $('labels').textContent = '该行情源仅提供价格和 K 线'
      detail.replaceChildren()
      return
    }
    if (socket?.readyState === 1) socket.send(tab)
    for (const k of ['book', 'trades'])
      $(k).classList.toggle('active', tab === k)
    $('labels').innerHTML =
      '<span>价格 (' +
      assets[symbol].quote +
      ')</span><span>数量 (' +
      (tq ? '手' : base(symbol)) +
      ')</span><span>' +
      (tab === 'book' ? '累计 (' + (tq ? '手' : base(symbol)) + ')' : '时间') +
      '</span>'
    renderBook()
  }
  for (const id of ['book', 'trades']) $(id).onclick = () => switchTab(id)
  for (const f of frames) {
    const button = document.createElement('button')
    button.textContent = names[f]
    button.id = f
    button.onclick = () => connect(symbol, f)
    $('frames').append(button)
  }
  const updatePoint = pointControl($('frames'), (f) =>
    connect(symbol, f, socket?.readyState === WebSocket.CLOSED),
  )
  function status(online) {
    $('state').className = online ? 'up' : 'down'
    $('state').textContent = online
      ? tq
        ? '天勤已连接'
        : '实时行情'
      : '连接中 · 数据可能延迟'
  }
  function connect(s, f, force = false) {
    document.body.classList.remove('show')
    const a = assets[s]
    if (!acceptsFrame(a, f)) f = a.frames[0]
    if (!force && socket && symbol === s && frame === f) return
    socket?.close()
    nodes[symbol].classList.remove('selected')
    $(frame)?.classList.remove('active')
    symbol = s
    frame = f
    if (!tq) {
      localStorage.setItem('lastPublicInstrument', s)
      if (points(f)) localStorage.setItem('lastPublicPoint', f)
      else localStorage.removeItem('lastPublicPoint')
    }
    market.value = a.feed
    if (!stars.has(s)) favorites = false
    list()
    const perpetual = a.feed.endsWith(':PERP')
    $('contractInfo').hidden = !perpetual
    $('mark').parentNode.hidden = $('funding').parentNode.hidden = !perpetual
    $('notice').hidden = true
    $('notice').textContent = ''
    $('sortSymbol').textContent =
      tq || a.feed.endsWith(':PERP') ? '合约' : '交易对'
    nodes[s].classList.add('selected')
    $(f)?.classList.add('active')
    updatePoint(a, f)
    for (const key of frames) $(key).hidden = !a.frames.includes(key)
    $('source').textContent = a.label
    $('currency').textContent = a.quote
    $('book').hidden = !a.channels.includes('book')
    $('trades').hidden = !a.channels.includes('trade')
    $('trades').textContent = a.feed.startsWith('BINANCE:')
      ? '聚合成交'
      : '最新成交'
    if ($(tab).hidden) tab = a.channels.includes('trade') ? 'trades' : 'book'
    $('pair').innerHTML = img(s) + pair(s)
    $('pair').append(createElement(ChevronDown))
    for (const id of [
      'last',
      'change',
      'high',
      'low',
      'amount',
      'mark',
      'funding',
    ])
      $(id).textContent = '—'
    display(s)
    book = null
    trades = []
    switchTab(tab)
    chart.change(
      a.symbol,
      names[f] ?? points(f) + '点',
      a.precision,
      seconds[f] ?? 0,
    )
    status(false)
    const ws = (socket = new WebSocket(
      (location.protocol === 'https:' ? 'wss://' : 'ws://') +
        location.host +
        '/stream?symbol=' +
        encodeURIComponent(s) +
        '&frame=' +
        f,
    ))
    configure = () => {
      if (ws.readyState === 1)
        ws.send(JSON.stringify({ studies: chart.params() }))
    }
    ws.onopen = () => {
      if (chart.profile()) configure()
      if (tab === 'trades') ws.send(tab)
    }
    let queued = false,
      dirty = false,
      full = false
    const bars = new Map(),
      changed = new Set()
    function draw() {
      queued = false
      if (socket !== ws) return
      if (bars.size || full) {
        chart.apply([...bars.values()], full)
        bars.clear()
        full = false
      }
      for (const key of changed) display(key)
      if (sort && changed.size) list()
      changed.clear()
      if (dirty) renderBook()
      dirty = false
    }
    ws.onmessage = (e) => {
      if (socket !== ws) return
      const d = JSON.parse(e.data)
      if ((d.bars || d.patch) && (d.profile || '') !== chart.profile()) return
      if (d.online !== undefined && d.online !== ws.live) {
        ws.live = d.online
        status(d.online)
      }
      if (d.notice) {
        $('notice').textContent = d.notice
        $('notice').hidden = false
        $('contractInfo').hidden = false
      }
      if (d.error) {
        $('loading').hidden = false
        $('loading').textContent = d.error
      }
      if (d.bars) {
        bars.clear()
        full = true
      }
      for (const b of d.bars || d.patch || []) bars.set(b.time, b)
      if (d.book) book = d.book
      if (d.trades) trades = d.trades
      if (tab === 'book' ? d.book || d.quotes?.[symbol] : d.trades) dirty = true
      for (const [key, v] of Object.entries(d.quotes || {})) {
        if (!assets[key]) continue
        Object.assign((quotes[key] ??= {}), v)
        changed.add(key)
      }
      if (!queued) {
        queued = true
        requestAnimationFrame(draw)
      }
    }
    ws.onclose = (event) => {
      if (socket !== ws) return
      status(false)
      if (event.code === 4429) {
        localStorage.removeItem('lastPublicPoint')
        $('state').textContent = '点数订阅已满'
        $('loading').textContent =
          '服务器常驻点数图已达上限，请选择已有点数或时间周期'
        $('loading').hidden = false
        return
      }
      if (event.code === 4401) {
        if (!changingSession) location.replace('/')
        return
      }
      setTimeout(() => {
        if (socket === ws) connect(s, f, true)
      }, 1500)
    }
  }
  connect(symbol, frame)
}
run()
