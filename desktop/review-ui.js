import { createChart, AreaSeries } from 'lightweight-charts'
const $ = (id) => document.getElementById(id)
const stamp = (t) =>
  new Date(t + 28800000).toISOString().slice(0, 19).replace('T', ' ')
const num = (x) =>
  x == null ? '—' : x.toLocaleString('en-US', { maximumFractionDigits: 6 })
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '')
function add(parent, type, text, cls = '') {
  const el = document.createElement(type)
  el.textContent = text
  el.className = cls
  parent.append(el)
  return el
}
export function reviewPanel(chart, invoke, context, message) {
  const dialog = $('reviewDialog'),
    month = $('reviewMonth'),
    status = $('reviewStatus'),
    marks = $('fillMarks')
  let data,
    report,
    net,
    id,
    day,
    page,
    graph,
    series,
    revision = 0,
    visible = true
  function display() {
    chart.fills(id, visible && marks.checked && report ? report.fills : [])
  }
  function clear() {
    revision++
    id = data = report = null
    display()
    $('reviewContent').hidden = true
    $('fillList').replaceChildren()
    $('reviewStats').replaceChildren()
    $('calendar').replaceChildren()
    status.textContent =
      $('curveLabel').textContent =
      $('fillTitle').textContent =
        ''
    graph?.remove()
    graph = series = null
  }
  function plot() {
    const kind = $('curveType').value,
      points = kind === 'balance' ? report.balance : data.curve,
      label = $('curveLabel')
    if (!graph) {
      graph = createChart($('curvePlot'), {
        autoSize: true,
        layout: {
          background: { color: '#101620' },
          textColor: '#94a6c1',
          fontSize: 11,
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { color: '#222e3f' },
        },
        timeScale: {
          timeVisible: true,
          tickMarkFormatter: (t) => stamp(t * 1000).slice(5, 16),
        },
        localization: { timeFormatter: (t) => stamp(t * 1000) },
      })
      series = graph.addSeries(AreaSeries, {
        lineColor: '#609dff',
        topColor: '#3987ec66',
        bottomColor: '#3987ec05',
        lineWidth: 2,
        priceLineVisible: false,
        pointMarkersVisible: true,
        pointMarkersRadius: 2,
      })
      graph.subscribeCrosshairMove((e) => {
        const value = e.seriesData.get(series)?.value
        label.textContent =
          value != null
            ? stamp(e.time * 1000) + '  ·  ' + num(value) + ' USDT'
            : label.dataset.note
      })
    }
    const note =
      kind === 'balance'
        ? '账户该市场 USDT 流水余额，含其他品种，未计浮盈亏'
        : net
          ? '按仓位平仓时间累加，含手续费和资金费'
          : '按成交累加，仅本月本品种，不含手续费、资金费'
    label.textContent = label.dataset.note = points.length
      ? note
      : '所选月份暂无对应流水'
    const byTime = new Map()
    for (const p of points) byTime.set(Math.floor(p.time / 1000), p.value)
    series.setData([...byTime].map(([time, value]) => ({ time, value })))
    graph.timeScale().fitContent()
  }
  function list() {
    const rows = day ? data.fills.filter((x) => x.date === day) : data.fills
    const total = Math.max(1, Math.ceil(rows.length / 50))
    $('fillTitle').textContent =
      (day || report.month) +
      ' · ' +
      rows.length +
      (net ? ' 笔仓位' : ' 笔成交')
    $('fillPage').textContent = page + 1 + ' / ' + total
    $('prevFills').disabled = !page
    $('nextFills').disabled = page + 1 >= total
    const body = $('fillList')
    body.replaceChildren()
    body.scrollTop = 0
    for (let i = page * 50; i < Math.min(rows.length, (page + 1) * 50); i++) {
      const r = rows[rows.length - 1 - i],
        row = add(body, 'div', '', 'fillRow')
      add(row, 'span', stamp(r.time).slice(5)).title = net
        ? '开仓 ' + stamp(r.openTime)
        : stamp(r.time)
      add(row, 'span', r.action, r.buy ? 'up' : 'down').title = '数量 ' + r.qty
      for (const x of net
        ? [r.open, r.close, r.funding, r.fee]
        : [r.price, r.qty, r.scope || '—', r.fee])
        add(row, 'span', x).title = x
      add(row, 'span', num(r.pnl), tone(r.pnl))
      const daily =
        !chart.active().chart.containsTime(r.time) &&
        chart.active().frame !== '1Dutc'
      const locate = add(row, 'button', daily ? '日线' : '定位')
      locate.title = daily
        ? '仅切换当前图到日线并定位成交'
        : '定位当前周期的成交 K 线'
      locate.onclick = () => {
        if (!visible) {
          status.textContent = '请先在主窗口显示交易线'
          return
        }
        marks.checked = true
        display()
        if (chart.active().chart.locate(r.time)) dialog.close()
        else if (daily) {
          dialog.close()
          if (!chart.locateDaily(r.time))
            message('图表正在操作中，暂时无法切换日线', true)
        } else status.textContent = '当前图表缺少对应 K 线。'
      }
    }
    if (!rows.length) add(body, 'div', '暂无成交', 'empty')
  }
  function calendar() {
    const el = $('calendar')
    el.replaceChildren()
    for (const d of '一二三四五六日') add(el, 'span', d)
    const [y, m] = report.month.split('-').map(Number)
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate()
    for (let i = 1; i <= n; i++) {
      const date = report.month + '-' + String(i).padStart(2, '0')
      const entry = data.days[date],
        btn = add(el, 'button', String(i))
      if (i === 1) btn.style.gridColumnStart = new Date(date).getUTCDay() || 7
      btn.disabled = !entry
      if (entry) {
        btn.title =
          date +
          ' · ' +
          entry.count +
          (net ? ' 笔仓位 · 净盈亏 ' : ' 笔成交 · 已实现 ') +
          num(entry.sum)
        if (entry.closed) {
          btn.className = tone(entry.sum)
          add(btn, 'b', entry.sum.toFixed(2))
        } else add(btn, 'b', entry.count + ' 笔')
        btn.setAttribute('aria-pressed', date === day)
        btn.onclick = () => {
          day = day === date ? null : date
          page = 0
          calendar()
          list()
        }
      }
    }
  }
  function render() {
    net = $('reviewMode').value === 'positions'
    data = net ? report.positions : report
    const cols = $('reviewColumns')
    cols.replaceChildren()
    for (const name of net
      ? [
          '平仓时间',
          '方向',
          '开仓均价',
          '平仓均价',
          '资金费',
          '开 / 平手续费',
          '净盈亏',
          '图表',
        ]
      : [
          '成交时间',
          '方向',
          '价格',
          '数量',
          '流动性',
          '手续费',
          '已实现盈亏',
          '图表',
        ])
      add(cols, 'span', name)
    day = null
    page = 0
    const spot = context().asset.feed === 'BITGET:SPOT'
    status.textContent = [
      report.from + ' 至 ' + report.to,
      spot
        ? '现货按买卖展示，未推算持仓成本'
        : net
          ? '按仓位平仓时间统计，净盈亏含手续费和资金费'
          : '按成交明细统计，已实现盈亏未扣手续费及资金费',
      data.missing ? data.missing + ' 笔缺少盈亏，已排除' : '',
      report.warning,
      report.positionWarning,
    ]
      .filter(Boolean)
      .join(' · ')
    $('reviewContent').hidden = false
    const stats = $('reviewStats')
    stats.replaceChildren()
    for (const [k, v, c] of [
      [net ? '已平仓位' : '成交笔数', data.fills.length],
      ['有盈亏记录', data.count],
      ['盈利笔数', data.wins],
      ['盈利占比', data.rate],
      [
        net ? '净盈亏 · USDT' : '已实现盈亏 · USDT',
        data.count ? num(data.sum) : '—',
        tone(data.sum),
      ],
    ]) {
      const cell = add(stats, 'div', k)
      add(cell, 'b', v, c)
    }

    calendar()
    list()
    plot()
    display()
  }
  $('reviewMode').onchange = () => {
    if (report) render()
  }
  async function load() {
    clear()
    const token = revision,
      { asset, mode } = context()
    if (!mode) {
      status.textContent = '请先连接 Bitget API，再打开交易复盘。'
      return
    }
    $('reviewLoad').disabled = month.disabled = true
    status.textContent = '正在读取成交及资金流水…'
    try {
      const result = await invoke('review', { month: month.value })
      if (
        token !== revision ||
        context().asset.id !== asset.id ||
        context().mode !== mode
      )
        return
      report = result
      id = asset.id
      $('reviewMode').disabled = !report.positions
      if (!report.positions) $('reviewMode').value = 'fills'
      $('curveType').value =
        report.balance.length || asset.feed === 'BITGET:SPOT'
          ? 'balance'
          : 'curve'
      render()
      if (!dialog.open) message('已加载 ' + report.fills.length + ' 笔历史成交')
    } catch (e) {
      if (token === revision) status.textContent = e.message
    } finally {
      $('reviewLoad').disabled = month.disabled = false
    }
  }
  $('reviewOpen').onclick = () => {
    const { asset, mode } = context()
    $('reviewTitle').textContent =
      '交易复盘 · ' +
      asset.symbol +
      (asset.feed === 'BITGET:SPOT' ? ' 现货' : ' 永续') +
      (mode === 'live' ? ' · 实盘' : mode ? ' · 模拟盘' : '')
    const prev = month.value
    month.replaceChildren()
    const months = new Set()
    for (let i = 0; i <= 90; i++)
      months.add(stamp(Date.now() - i * 86400000).slice(0, 7))
    for (const m of months) add(month, 'option', m)
    if (months.has(prev)) month.value = prev
    dialog.showModal()
    if (!month.disabled) load()
  }
  $('reviewClose').onclick = () => dialog.close()
  $('reviewLoad').onclick = month.onchange = load
  $('curveType').onchange = plot
  marks.onchange = display
  $('allDays').onclick = () => {
    day = null
    page = 0
    calendar()
    list()
  }
  $('prevFills').onclick = () => {
    page--
    list()
  }
  $('nextFills').onclick = () => {
    page++
    list()
  }
  return {
    clear,
    visibility(value) {
      visible = value
      display()
    },
  }
}
