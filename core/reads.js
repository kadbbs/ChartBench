import { z } from 'zod'
import { Series } from '../market/indicators.js'
import { studies, settingsFor } from '../market/studies.js'
import { seconds } from '../market/frames.js'
import { Failure } from './access.js'
import { accountLeverage, categories } from './trading.js'
import { readReview } from './review.js'

const id = z
  .string()
  .max(80)
  .describe('从 market.list 获取完整品种 ID，如 BITGET:PERP:BTCUSDT')
const frame = z.enum(Object.keys(seconds))
const limit = z.int().min(1).max(200).optional()
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]))
const candleKeys = ['time', 'open', 'high', 'low', 'close', 'volume']
const defaults = Object.fromEntries(
  Object.entries(studies).map(([k, v]) => [k, v[1]]),
)

// The engine owns subscriptions. Wait for the first matching push, never poll.
async function read(engine, id, kind) {
  const state = engine.states.get(id)
  const bars = state.feed.frames.includes(kind)
  if (
    kind !== 'quote' &&
    !bars &&
    !engine.instruments.get(id).channels.includes(kind)
  )
    throw new Failure('UNSUPPORTED_CHANNEL')
  engine.activate(state.feed.key)
  const release = kind === 'quote' ? null : engine.retain(id, kind)
  function current() {
    if (kind === 'quote') return state.quote
    if (kind === 'book') return state.book
    if (kind === 'trade') return state.trades.length ? state.trades : null
    const group = state.groups.get(kind)
    if (!group.loading && group.series.rows.length)
      return engine.snapshot(id, kind)
  }
  const names = bars ? ['snapshot', 'bar', 'unavailable'] : [kind]
  let timer
  function match(symbol, f) {
    return symbol === id && (!bars || f === kind)
  }
  const listeners = []
  try {
    const cached = current()
    if (cached) return cached
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Failure('DATA_NOT_READY'))
      timer = setTimeout(fail, 8000)
      for (const event of names) {
        const listener = (symbol, f) => {
          if (!match(symbol, f)) return
          if (event === 'unavailable') return fail()
          const value = bars ? engine.snapshot(id, kind) : current()
          if (value?.length === 0 || !value) return
          resolve(value)
        }
        listeners.push([event, listener])
        engine.on(event, listener)
      }
    })
  } finally {
    clearTimeout(timer)
    for (const [event, listener] of listeners) engine.off(event, listener)
    release?.()
  }
}
function calculate(rows, params) {
  const series = new Series(params)
  return rows.map((row) => series.update(pick(row, candleKeys)))
}

export function registerReads(access, { markets, instruments, gateways }) {
  const add = access.register.bind(access)
  function market(key, perp = false) {
    const value = markets.get(key)
    if (!value || (perp && value.category !== categories.PERP))
      throw new Failure('INVALID_INSTRUMENT')
    return value
  }
  async function load(key, kind) {
    market(key)
    const engine = gateways.get(key).engine
    const value = await read(engine, key, kind)
    return {
      id: key,
      online: engine.isOnline(instruments.get(key).feed),
      value,
    }
  }
  add(
    'market.list',
    'market',
    '查询可用行情品种、数据源与支持的周期',
    {},
    () => [...instruments.values()],
  )
  for (const [name, kind, desc] of [
    ['ticker', 'quote', '最新报价、标记价格及资金费率（如有），ts 为毫秒'],
    ['depth', 'book', '五档买卖盘'],
    ['trades', 'trade', '最近公开成交'],
  ]) {
    add(
      'market.' + name,
      'market',
      desc + '。online=false 时可能为过期缓存。',
      { id },
      ({ id }) => load(id, kind),
    )
  }
  add(
    'market.candles',
    'market',
    '查询 OHLCV，时间为 Unix 秒，最后一根可能未收盘',
    { id, frame, limit },
    async ({ id, frame, limit = 60 }) => {
      const { online, value } = await load(id, frame)
      return {
        id,
        frame,
        online,
        bars: value.slice(-limit).map((r) => pick(r, candleKeys)),
      }
    },
  )
  add('indicator.list', 'market', '查询指标参数默认值和输出字段', {}, () =>
    Object.entries(studies).map(([key, [name, params, outputs]]) => ({
      key,
      name,
      params,
      outputs,
    })),
  )
  add(
    'indicator.calculate',
    'market',
    '计算指定指标，params 按 indicator.list 顺序提供，预热不足的值为空',
    {
      id,
      frame,
      limit,
      key: z.enum(Object.keys(studies)),
      params: z.array(z.number()).max(6).optional(),
    },
    async ({ id, frame, key, params = defaults[key], limit = 20 }) => {
      const checked = settingsFor(key, { params }).params
      if (
        checked.length !== params.length ||
        checked.some((v, i) => v !== params[i])
      )
        throw new Failure('INVALID_ARGUMENTS')
      const { online, value } = await load(id, frame)
      return {
        id,
        frame,
        online,
        key,
        params,
        bars: calculate(value, { [key]: params })
          .slice(-limit)
          .map((r) => pick(r, ['time', ...studies[key][2]])),
      }
    },
  )
  add(
    'market.snapshot',
    'market',
    '多周期最新 K 线和默认指标快照，最后一根可能未收盘，各周期独立更新',
    { id, frames: z.array(frame).min(1).max(4) },
    async ({ id, frames }) => {
      const snapshots = await Promise.all(
        [...new Set(frames)].map(async (frame) => {
          const { online, value } = await load(id, frame)
          return { frame, online, last: calculate(value, defaults).at(-1) }
        }),
      )
      return { id, snapshots }
    },
  )
  add(
    'account.balance',
    'account',
    '当前账户权益与分币种余额',
    {},
    async (_, { account }) => {
      const data = await account.call('GET', '/api/v3/account/assets')
      return {
        accountEquity: data.accountEquity,
        usdtEquity: data.usdtEquity,
        assets: data.assets.map((r) =>
          pick(r, ['coin', 'balance', 'available', 'locked', 'equity', 'debt']),
        ),
      }
    },
  )
  add(
    'account.positions',
    'account',
    '当前永续持仓及未实现盈亏',
    { id },
    async ({ id }, { account }) => {
      const rows = await account.guard.positions(market(id, true))
      return rows.map((r) =>
        pick(r, [
          'symbol',
          'posSide',
          'total',
          'available',
          'avgPrice',
          'markPrice',
          'leverage',
          'unrealisedPnl',
          'liquidationPrice',
          'marginMode',
        ]),
      )
    },
  )
  add(
    'account.orders',
    'account',
    '当前品种的普通未成交订单，不含策略单',
    { id },
    ({ id }, { account }) => account.pending(market(id)),
  )
  add(
    'account.leverage',
    'account',
    '查询永续合约的全仓杠杆',
    { id },
    ({ id }, { account }) => accountLeverage(account, market(id, true)),
  )
  add(
    'review.month',
    'review',
    '按 UTC+8 查询近 90 天内指定月份的成交、平仓盈亏、交易日历和资金曲线。limit 限制各列表末尾长度，统计覆盖整个可查期间',
    { id, month: z.string().regex(/^\d{4}-(0[1-9]|1[012])$/), limit },
    async ({ id, month, limit = 50 }, { account, active }) => {
      const data = await readReview(account, market(id), month, active)
      function trim({ fills, curve, ...summary }) {
        return {
          ...summary,
          totalRows: fills.length,
          fills: fills.slice(-limit),
          curve: curve.slice(-limit),
        }
      }
      return {
        ...trim(data),
        balance: data.balance.slice(-limit),
        positions: data.positions && trim(data.positions),
      }
    },
  )
}
