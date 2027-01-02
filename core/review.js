import { setTimeout as wait } from 'node:timers/promises'
import { decimal, categories } from './trading.js'

const day = 86400000,
  offset = 8 * 3600000
export const localDate = (ms) =>
  new Date(ms + offset).toISOString().slice(0, 10)
function amount(x) {
  return x.startsWith('-') ? -decimal(x.slice(1)) : decimal(x)
}
const units = (x) => Number(x) / 1e18
function timeline(rows, time, id) {
  return rows.sort(
    (a, b) =>
      Number(a[time]) - Number(b[time]) ||
      String(a[id]).localeCompare(String(b[id]), 'en', { numeric: true }),
  )
}
async function pages(account, market, from, to, source, active) {
  const ledger = source === 'balance',
    positions = source === 'positions'

  const path = ledger
    ? '/api/v3/account/financial-records'
    : positions
      ? '/api/v3/position/history-position'
      : '/api/v3/trade/fills'
  const result = new Map()
  let calls = 0
  for (let start = from; start <= to; start += 30 * day) {
    const query = {
      category: market.category,
      startTime: String(start),
      endTime: String(Math.min(to, start + 30 * day - 1)),
      limit: '100',
    }
    if (positions) query.symbol = market.symbol
    if (ledger) query.coin = 'USDT'
    const seen = new Set()
    while (true) {
      if (calls >= 200) throw Error('本月记录过多，未展示不完整统计')
      if (calls++) await wait(60)
      if (!active()) throw Error('账户已断开')
      const data = await account.call('GET', path, query)
      if (!Array.isArray(data?.list)) throw Error('交易记录返回格式异常')
      for (const row of data.list) {
        if (row.category?.toUpperCase() !== market.category) continue
        if (ledger ? row.coin !== 'USDT' : row.symbol !== market.symbol)
          continue
        const t = Number(
          ledger ? row.ts : positions ? row.updatedTime : row.createdTime,
        )
        if (!Number.isSafeInteger(t)) throw Error('成交时间无效')
        if (t < from || t > to) continue
        const id = ledger ? row.id : positions ? row.positionId : row.execId
        if (!id) throw Error('交易记录缺少编号')
        result.set(id, row)
      }
      if (!data.list.length || !data.cursor) break
      if (seen.has(data.cursor)) throw Error('分页未完成，请稍后重试')
      seen.add(data.cursor)
      query.cursor = data.cursor
    }
  }
  return [...result.values()]
}
export function summarize(market, records, positions = false) {
  const days = new Map(),
    fills = [],
    curve = []
  let sum = 0n,
    wins = 0,
    count = 0,
    missing = 0
  for (const r of timeline(
    records,
    positions ? 'updatedTime' : 'createdTime',
    positions ? 'positionId' : 'execId',
  )) {
    const buy = positions ? r.posSide === 'long' : r.side === 'buy',
      spot = market.category === categories.SPOT
    const action = positions
      ? buy
        ? '多仓'
        : '空仓'
      : spot
        ? buy
          ? '买入'
          : '卖出'
        : r.tradeSide === 'open'
          ? buy
            ? '开多'
            : '开空'
          : r.tradeSide === 'close'
            ? buy
              ? '平空'
              : '平多'
            : buy
              ? '买入'
              : '卖出'
    const time = Number(positions ? r.updatedTime : r.createdTime),
      date = localDate(time)
    const group = days.get(date) ?? { sum: 0n, count: 0, closed: 0, missing: 0 }
    days.set(date, group)
    group.count++
    let pnl = null
    const profit = positions ? r.netProfit : r.execPnl
    if (!spot && profit != null && profit !== '') {
      const value = amount(profit)
      if (positions || r.tradeSide === 'close' || value !== 0n) {
        pnl = units(value)
        sum += value
        group.sum += value
        group.closed++
        count++
        if (value > 0n) wins++
        curve.push({ time, value: units(sum) })
      }
    } else if (!spot && (positions || r.tradeSide === 'close')) {
      missing++
      group.missing++
    }
    fills.push({
      time,
      date,
      buy,
      action,
      ...(positions
        ? {
            openTime: Number(r.createdTime),
            open: r.openPriceAvg,
            close: r.closePriceAvg,
            funding: r.totalFunding,
            qty: r.closeTotalPos,
            fee: [r.openFeeTotal, r.closeFeeTotal].join(' / '),
          }
        : {
            price: r.execPrice,
            qty: r.execQty,
            pnl,
            fee:
              r.feeDetail?.map((x) => x.fee + ' ' + x.feeCoin).join(' / ') ||
              '—',
            scope: r.tradeScope,
          }),
    })
  }
  return {
    fills,
    curve,
    sum: units(sum),
    wins,
    rate: count ? ((wins / count) * 100).toFixed(1) + '%' : '—',
    count,
    missing,
    days: Object.fromEntries(
      [...days].map(([date, g]) => [date, { ...g, sum: units(g.sum) }]),
    ),
  }
}
export async function review(
  account,
  market,
  month,
  active = () => true,
  now = Date.now(),
) {
  if (!/^\d{4}-\d\d$/.test(month)) throw Error('请选择月份')
  const [year, m] = month.split('-').map(Number)
  const first = Date.UTC(year, m - 1, 1) - offset
  const from = Math.max(first, now - 90 * day + 60000)
  const to = Math.min(now, Date.UTC(year, m, 1) - offset - 1)
  if (!m || m > 12 || from > to) throw Error('只可查询最近 90 天')
  const fills = await pages(account, market, from, to, 'fills', active)
  const data = summarize(market, fills)
  let positions,
    positionWarning = ''
  if (market.category === categories.PERP) {
    try {
      positions = summarize(
        market,
        await pages(account, market, from, to, 'positions', active),
        true,
      )
    } catch (err) {
      positionWarning = '历史仓位不可用 · ' + err.message
    }
  }
  let balance = [],
    warning = ''
  try {
    const ledger = await pages(account, market, from, to, 'balance', active)
    balance = timeline(ledger, 'ts', 'id')
      .filter(
        (r) =>
          r.balance !== '' && r.balance != null && Number.isFinite(+r.balance),
      )
      .map((r) => ({ time: +r.ts, value: +r.balance }))
  } catch (err) {
    warning = '资金流水不可用 · ' + err.message
  }
  if (!active()) throw Error('账户已断开')
  return {
    ...data,
    positions,
    positionWarning,
    balance,
    warning,
    from: localDate(from),
    to: localDate(to),
    month,
  }
}

export async function readReview(account, market, month, active) {
  if (account.reviewing) throw Error('成交记录正在加载')
  account.reviewing = true
  try {
    return await review(account, market, month, active)
  } finally {
    account.reviewing = false
  }
}
