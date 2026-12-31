import { PositionView } from './position-view.js'
import { decimal, orderDraft } from './trading.js'
import { streams } from './streams.js'

const unit = decimal('1')
const percent = 100n * unit
const future = 'USDT-FUTURES'
const native = ['limit', 'market']
const enabled = (x) => x && x.mode !== 'off'
function str(n) {
  const s = n.toString().padStart(19, '0')
  return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '')
}
function positive(value) {
  const n = decimal(value)
  if (n === 0n) throw Error('保护参数必须大于零')
  return n
}
export function atr14(rows) {
  const bars = rows?.slice(-16, -1).map((x) => x.out) ?? []
  if (bars.length !== 15) throw Error('当前周期 K 线不足，无法计算 ATR')
  let sum = 0
  for (let i = 1; i < bars.length; i++) {
    const { high, low } = bars[i],
      prev = bars[i - 1].close
    sum += Math.max(high, prev) - Math.min(low, prev)
  }
  return (sum / 14).toFixed(10)
}

// Freeze all absolute levels in the native confirmation, including chase replacements.
export function protectionPlan(market, input, spec, reference, atr) {
  const { tp, sl } = input.protection
  if (
    input.reduce !== false ||
    market.category !== future ||
    !['BTCUSDT', 'ETHUSDT'].includes(market.symbol)
  )
    throw Error('保护预设仅用于 BTC / ETH 永续开仓')
  if (!enabled(tp) && !enabled(sl)) throw Error('请选择止盈或止损')
  const anchor = positive(reference),
    qty = positive(input.qty)
  const tick = positive(
    spec.priceMultiplier ||
      str(10n ** BigInt(18 - Number(spec.pricePrecision))),
  )
  const direction = input.side === 'buy' ? 1n : -1n
  const preset = {},
    levels = [],
    detail = ['保护参考价 ' + reference + ' · 确认后价位固定，不随成交均价变化']
  let risk = 0n
  function price(leg, sign) {
    const v = positive(leg.value)
    let delta
    switch (leg.unit) {
      case 'price':
        if (v % tick) throw Error('指定价格须符合最小变动单位 ' + str(tick))
        delta = (v - anchor) * sign
        break
      case 'percent':
        delta = (anchor * v) / percent
        break
      case 'distance':
        delta = v
        break
      case 'amount':
        delta = (v * unit) / qty
        break
      case 'risk':
        if (!risk) throw Error('R 倍数需要先设置止损')
        delta = (risk * v) / unit
        break
      case 'atr':
        delta = (positive(atr()) * v) / unit
        break
      default:
        throw Error('无效保护单位')
    }
    if (delta <= 0n) throw Error('止盈或止损方向错误')
    const p = ((anchor + sign * delta + tick / 2n) / tick) * tick
    if (p <= 0n || (p - anchor) * sign <= 0n)
      throw Error('保护价无效或距离小于一跳')
    return p
  }
  for (const [key, leg, sign, title] of [
    ['sl', sl, -direction, '止损'],
    ['tp', tp, direction, '止盈'],
  ]) {
    if (!enabled(leg)) continue
    const p = price(leg, sign)
    if (key === 'sl') risk = (anchor - p) * direction
    if (key === 'tp' && leg.mode === 'trailing') {
      const trail = positive(leg.trail)
      if (
        !['market', 'mark'].includes(leg.trigger) ||
        trail < decimal('0.1') ||
        trail > decimal('10')
      )
        throw Error('追踪回撤比例须为 0.1% 至 10%')
      levels.push({
        price: str(p),
        share: 100,
        trailing: {
          activationPrice: str(p),
          activationType: leg.trigger,
          trailType: 'ratio',
          trailVariance: leg.trail,
          preOrderType: 'market',
        },
      })
      detail.push(
        '成交后本机提交交易所追踪止盈 · ' +
          (leg.trigger === 'market' ? '最新价' : '标记价') +
          ' ' +
          str(p) +
          ' 激活，回撤 ' +
          leg.trail +
          '% 市价平仓（可能滑点）',
        '保持客户端在线直至委托生效。平仓联动撤单并非原子操作。',
      )
      continue
    }
    if (key === 'tp' && leg.mode === 'maker') {
      const batch = [leg, ...(leg.extra ?? [])]
      if (batch.length > 3) throw Error('最多三档止盈')
      let total = 0
      for (const part of batch) {
        const share = part.share
        const target = price(part, direction)
        if (
          !Number.isInteger(share) ||
          share <= 0 ||
          (total += share) > 100 ||
          (levels.length &&
            (target - decimal(levels.at(-1).price)) * direction <= 0n)
        )
          throw Error('止盈距离需递增，比例合计不能超过 100%')
        levels.push({ price: str(target), share })
        detail.push(
          '成交后 Post Only 止盈 ' + str(target) + ' × ' + share + '%',
        )
      }
      detail.push(
        '由本机按已成交量挂平仓单。断线、拒单或数量过小可能漏挂。平仓时联动撤单，非原子操作。',
      )
      continue
    }
    if (!native.includes(leg.mode) || !['mark', 'market'].includes(leg.trigger))
      throw Error('无效触发方式')
    preset[key === 'tp' ? 'takeProfit' : 'stopLoss'] = str(p)
    preset[key + 'TriggerBy'] = leg.trigger
    preset[key + 'OrderType'] = leg.mode
    let action = '市价（可能滑点）'
    if (leg.mode === 'limit') {
      const limit = positive(leg.limit)
      if (key === 'tp' && (limit - anchor) * direction <= 0n)
        throw Error('止盈执行价须位于盈利方向')
      if (limit % tick) throw Error('执行价须符合最小变动单位 ' + str(tick))
      preset[key + 'LimitPrice'] = leg.limit
      action = '限价 ' + leg.limit + '（可能不成交）'
    }
    detail.push(
      title +
        ' · ' +
        (leg.trigger === 'mark' ? '标记价' : '最新价') +
        ' ' +
        str(p) +
        ' 触发 ' +
        action,
    )
  }
  detail.push('仓位减少或保护触发时，客户端会尝试撤销本次剩余开仓委托。')
  const plan = {
    market,
    input,
    spec,
    direction,
    preset,
    levels,
    detail: '\n' + detail.join('\n'),
    filled: 0n,
    entries: new Map(),
    exits: new Map(),
    trailing: new Set(),
    queue: Promise.resolve(),
  }
  for (const level of levels) {
    level.sent = 0n
    exitOrder(plan, level, allocation(plan, level, qty))
  }
  return plan
}
function allocation(plan, level, size) {
  const step = positive(
    plan.spec.quantityMultiplier ||
      str(10n ** BigInt(18 - Number(plan.spec.quantityPrecision))),
  )
  return ((size * BigInt(level.share)) / 100n / step) * step
}
function exitOrder(plan, level, qty) {
  const { market, spec, input } = plan
  if (level.trailing) {
    const { category, symbol, side, posSide, reduceOnly } = orderDraft(
      market,
      {
        reduce: true,
        positionMode: input.positionMode,
        side: input.side === 'buy' ? 'sell' : 'buy',
        qty: str(qty),
        orderType: 'market',
      },
      spec,
    )
    return {
      category,
      symbol,
      side,
      posSide,
      reduceOnly,
      qty: str(qty),
      type: 'trailing_stop',
      trailingStopParams: [level.trailing],
    }
  }
  return orderDraft(
    market,
    {
      reduce: true,
      positionMode: input.positionMode,
      side: input.side === 'buy' ? 'sell' : 'buy',
      qty: str(qty),
      price: level.price,
      orderType: 'limit',
      postOnly: true,
    },
    spec,
  )
}
const terminal = (s) => ['cancelled', 'canceled', 'filled'].includes(s)
export class Protection {
  entries = new Map()
  exits = new Map()
  plans = new Set()
  views = new Map()
  view(symbol) {
    if (!this.views.has(symbol)) this.views.set(symbol, new PositionView())
    return this.views.get(symbol)
  }
  constructor(account, notify, atr, stopChase, connect = streams) {
    Object.assign(this, { account, notify, atr, stopChase })
    let delay = 1500
    const start = () => {
      this.closeStream = connect(account, null, {
        ready: () => {
          if (this.closed || this.retry) return
          delay = 1500
          this.online = true
          notify({ refresh: true, online: true })
        },
        update: (row, topic) => {
          if (!this.retry) this.event(row, topic)
        },
        stop: () => {
          if (this.closed || this.retry) return
          this.online = false
          this.retry = setTimeout(() => {
            this.closeStream()
            this.retry = null
            if (!this.closed) start()
          }, delay)
          delay = Math.min(delay * 2, 30000)
          for (const p of this.plans)
            this.halt(p, '私有通道断开，停止追加止盈，请核对持仓')
          notify({
            online: false,
            warning: '私有通道异常，正在重连，请核对委托及保护单',
          })
        },
      })
    }
    start()
  }
  close() {
    this.closed = true
    this.online = false
    clearTimeout(this.retry)
    clearTimeout(this.timer)
    this.closeStream()
  }
  refresh() {
    if (this.closed || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.notify({ refresh: true })
    }, 250)
  }
  async positions(market) {
    const path = '/api/v3/position/current-position'
    const read = async (query) => {
      const data = await this.account.call('GET', path, query)
      return Array.isArray(data) ? data : data?.list
    }
    let rows = await read(market)
    // An absent list is ambiguous. Verify with the category-wide snapshot.
    if (!Array.isArray(rows))
      rows = await read({ category: market.category })
    if (!Array.isArray(rows))
      throw Error('未能读取持仓：单合约和全品类查询均未返回持仓列表')
    return rows.filter((x) => {
      if (
        typeof x?.symbol !== 'string' ||
        !x.symbol.trim() ||
        typeof x.category !== 'string' ||
        x.category.toUpperCase() !== market.category
      )
        throw Error('未能读取持仓：合约信息异常')
      return x.symbol.toUpperCase() === market.symbol && decimal(x.total) > 0n
    })
  }
  // Some UTA responses omit tpslMode. Only infer it for our acknowledged full orders.
  fullOrders = new Set()
  async strategies(market) {
    const rows = await this.account.call(
      'GET',
      '/api/v3/trade/unfilled-strategy-orders',
      { category: market.category },
    )
    if (!Array.isArray(rows)) throw Error('未能读取止盈止损')
    return rows
      .filter(
        (x) =>
          x.symbol === market.symbol &&
          x.category.toUpperCase() === market.category &&
          ['tpsl', 'trailing_stop'].includes(x.type ?? 'tpsl'),
      )
      .map((x) =>
        !x.tpslMode && this.fullOrders.has(x.orderId)
          ? { ...x, tpslMode: 'full' }
          : x,
      )
  }
  async snapshot(market) {
    if (market.category !== future) return {}
    const [positions, strategies] = await Promise.all([
      this.positions(market),
      this.strategies(market),
    ])
    return { positions, strategies }
  }
  recordAmend(row, field, price) {
    for (const p of this.plans) {
      if (
        p.market.symbol !== row.symbol ||
        !p.filled ||
        p.cleaning ||
        !p.preset[field]
      )
        continue
      const side = p.direction === 1n ? 'long' : 'short'
      if (row.posSide && row.posSide !== side) continue
      if (row.side && row.side !== (side === 'long' ? 'sell' : 'buy')) continue
      if (decimal(row[field]) === decimal(p.preset[field]))
        p.preset[field] = price
    }
  }
  audit(market, { positions, strategies }) {
    for (const p of this.plans) {
      if (
        p.market.symbol !== market.symbol ||
        p.cleaning ||
        !p.filled ||
        !p.preset.stopLoss
      )
        continue
      const side = p.direction === 1n ? 'long' : 'short'
      const pos = positions.find((row) => row.posSide === side)
      if (!pos) return '未查到对应仓位，请核对成交和止损状态'
      let covered = 0n
      for (const row of strategies) {
        if (row.posSide && row.posSide !== side) continue
        if (row.side && row.side !== (side === 'long' ? 'sell' : 'buy'))
          continue
        if (
          !row.stopLoss ||
          decimal(row.stopLoss) !== decimal(p.preset.stopLoss)
        )
          continue
        if (
          row.slTriggerBy !== p.preset.slTriggerBy ||
          row.slOrderType !== p.preset.slOrderType
        )
          continue
        if (
          row.slOrderType === 'limit' &&
          decimal(row.slLimitPrice) !== decimal(p.preset.slLimitPrice)
        )
          continue
        if (row.tpslMode === 'full') {
          covered = decimal(pos.total)
          break
        }
        covered += decimal(row.qty || '0')
      }
      if (covered < decimal(pos.total))
        return '尚未核实预设止损覆盖全部持仓，请立即检查交易所保护单'
    }
  }
  async prepare(market, input, spec, price) {
    if (!price) {
      const rows = await this.account.call(
        'GET',
        '/api/v3/market/tickers',
        market,
        false,
      )
      const quote = rows.find((q) => q.symbol === market.symbol)
      if (!(Math.abs(Date.now() - Number(quote?.ts)) < 5000))
        throw Error('市价参考行情过期')
      price = quote.lastPrice
    }
    const p = protectionPlan(market, input, spec, price, () =>
      this.atr(input.id, input.frame),
    )
    if (!this.online) throw Error('私有订单通道尚未就绪，无法自动挂止盈')
    return p
  }
  async checkStart(p) {
    const { positions, strategies } = await this.snapshot(p.market)
    if (
      positions.length ||
      strategies.length ||
      (await this.account.pending(p.market)).length
    )
      throw Error('保护开仓需该合约空仓且无已有委托，请先核对')
    if (this.closed || !this.online) throw Error('私有通道未连接')
  }
  arm(p, order) {
    if (this.closed || p.halted || !this.online) throw Error('保护任务已停止')
    const price = decimal(order.price || '0')
    if (price) {
      for (const level of [
        p.preset.takeProfit,
        ...p.levels.map((x) => x.price),
      ].filter(Boolean))
        if ((decimal(level) - price) * p.direction <= 0n)
          throw Error('追价已越过止盈价')
      if (
        p.preset.stopLoss &&
        (price - decimal(p.preset.stopLoss)) * p.direction <= 0n
      )
        throw Error('追价已越过止损价')
    }
    Object.assign(order, p.preset)
    this.plans.add(p)
    this.entries.set(order.clientOid, p)
    p.entries.set(order.clientOid, { order, filled: 0n })
  }
  halt(p, reason) {
    if (p.halted || this.closed) return
    p.halted = true
    this.stopChase(p, reason)
    this.notify({ warning: p.market.symbol + ' · ' + reason })
  }
  event(row, topic = 'order') {
    if (this.closed) return
    const manual = this.account.manual
    if (topic === 'order' && manual && manual.clientOid === row.clientOid) {
      const status = row.orderStatus ?? row.status
      if (status && status !== 'new' && !terminal(manual.status)) {
        manual.status = status
        this.notify({ manual: { ...manual } })
      }
    }
    if (topic !== 'position') this.refresh()
    // Position pushes can omit category. BTCUSDT and ETHUSDT here are USDT perpetual positions.
    if (
      row.category?.toUpperCase() !== future &&
      !(topic === 'position' && !row.category)
    )
      return
    if (topic === 'strategy-order') {
      if (['success', 'failed', 'cancelled'].includes(row.status))
        this.fullOrders.delete(row.orderId)
      for (const p of this.plans) {
        if (row.symbol !== p.market.symbol || !p.filled) continue
        if (
          row.posSide &&
          ['long', 'short'].includes(row.posSide) &&
          row.posSide !== (p.direction === 1n ? 'long' : 'short')
        )
          continue
        if (row.status === 'success') {
          p.trailing.delete(row.orderId)
          this.halt(p, '策略已触发，停止继续开仓，请核对持仓')
          this.cancelEntries(p)
        }
        if (row.status === 'cancelled' && p.trailing.delete(row.orderId))
          this.halt(p, '追踪止盈已撤销，请核对持仓')
      }
      return
    }
    if (topic === 'position') {
      const view = this.view(row.symbol)
      const previous = view.positions.find((p) => p.posSide === row.posSide)
      const accepted = view.push(row)
      const current = view.positions.find((p) => p.posSide === row.posSide)
      const changed =
        accepted &&
        (!previous ||
          !current ||
          [
            'positionId',
            'createdTime',
            'holdMode',
            'marginMode',
            'avgPrice',
            'available',
            'total',
          ].some((k) => previous[k] !== current[k]))
      if (changed) {
        this.notify({
          symbol: row.symbol,
          detail: { positions: view.positions, strategies: view.strategies },
        })
        this.refresh()
      } else if (
        current &&
        row.unrealisedPnl != null &&
        Number.isFinite(+row.unrealisedPnl) &&
        (accepted ||
          (row.size == null &&
            row.total == null &&
            !(+row.updatedTime < +current.updatedTime)))
      ) {
        this.notify({
          pnl: {
            symbol: row.symbol,
            posSide: row.posSide,
            value: row.unrealisedPnl,
          },
        })
      } else if (!accepted) {
        this.refresh()
      }
      for (const p of this.plans) {
        if (
          p.market.symbol !== row.symbol ||
          row.posSide !== (p.direction === 1n ? 'long' : 'short')
        )
          continue
        if (Number(row.updatedTime) < p.updated) continue
        if (row.updatedTime) p.updated = Number(row.updatedTime)
        const quantity =
          row.positionStatus === 'ended' ? '0' : (row.size ?? row.total)
        if (quantity == null) continue
        const size = decimal(quantity)
        if (size === 0n && (p.filled || p.size)) {
          this.halt(p, '持仓已平，正在清理相关委托')
          this.cleanup(p)
        } else if (p.size > size) {
          this.halt(p, '仓位已减少，暂停新增止盈，请核对余量')
          this.cancelEntries(p)
        }
        p.size = size
      }
      return
    }
    if (topic !== 'order') return
    const id = row.clientOid,
      status = row.orderStatus ?? row.status
    const exit = this.exits.get(id)
    if (exit) {
      if (terminal(status)) {
        exit.exits.delete(id)
        this.exits.delete(id)
        if (status !== 'filled')
          this.halt(exit, '止盈已撤销或未挂上，请核对剩余仓位')
      }
      if (decimal(row.cumExecQty) > 0n) {
        this.halt(exit, '止盈已成交，停止继续开仓')
        this.cancelEntries(exit)
      }
      return
    }
    const p = this.entries.get(id)
    if (!p) return
    const entry = p.entries.get(id)
    if (
      row.symbol !== p.market.symbol ||
      row.side !== entry.order.side ||
      decimal(row.qty) !== decimal(entry.order.qty)
    )
      return this.halt(p, '开仓委托被修改，停止追加止盈')
    const total = decimal(row.cumExecQty)
    if (total > decimal(row.qty)) return this.halt(p, '成交数量异常')
    if (terminal(status)) {
      p.entries.delete(id)
      this.entries.delete(id)
      if (!total && !p.filled && !p.entries.size) this.plans.delete(p)
    }
    if (total <= entry.filled) return
    p.filled += total - entry.filled
    entry.filled = total
    if (p.filled > decimal(p.input.qty)) return this.halt(p, '成交超出目标数量')
    p.size = p.size ?? p.filled
    if (!p.levels.length) return
    p.queue = p.queue
      .then(() => this.placeTargets(p))
      .catch((err) => this.halt(p, '止盈挂单异常，请查单 · ' + err.message))
  }
  async placeTargets(p) {
    if (this.closed || p.halted || !this.online) return
    const filled = p.filled
    if (!p.levels.some((level) => allocation(p, level, filled) > level.sent)) {
      if (!p.levels.some((level) => level.sent > 0n))
        this.notify({ warning: '成交不足分档最小数量，请核对止盈单' })
      return
    }
    const positions = await this.positions(p.market)
    const pos = positions.find(
      (x) => x.posSide === (p.direction === 1n ? 'long' : 'short'),
    )
    if (this.closed || p.halted || p.filled !== filled) return
    if (
      !pos ||
      decimal(pos.total) !== filled ||
      (pos.holdMode &&
        pos.holdMode !==
          (p.input.positionMode === 'one' ? 'one_way_mode' : 'hedge_mode'))
    )
      throw Error('无法确认持仓数量')
    let available = decimal(pos.available)
    for (const level of p.levels) {
      if (this.closed || p.halted || !this.online) return
      const delta = allocation(p, level, filled) - level.sent
      if (delta <= 0n) continue
      if (delta > available) throw Error('可平数量不足')
      let order
      try {
        order = exitOrder(p, level, delta)
      } catch (err) {
        if (filled === decimal(p.input.qty)) throw err
        this.notify({ warning: '部分成交不足最小止盈量，等待新的成交' })
        continue
      }
      available -= delta
      level.sent += delta
      if (level.trailing) {
        const ack = await this.account.call(
          'POST',
          '/api/v3/trade/place-strategy-order',
          order,
        )
        if (!ack?.orderId) throw Error('追踪止盈回执缺失')
        p.trailing.add(ack.orderId)
        this.refresh()
        continue
      }
      p.exits.set(order.clientOid, order)
      this.exits.set(order.clientOid, p)
      const ack = await this.account.call(
        'POST',
        '/api/v3/trade/place-order',
        order,
      )
      if (!ack?.orderId) throw Error('回执缺失')
      this.refresh()
    }
  }
  async cancelEntries(p) {
    if (p.input.orderType === 'chase' || p.cancelling) return
    p.cancelling = true
    for (const clientOid of p.entries.keys()) {
      if (this.closed) return
      try {
        await this.account.call('POST', '/api/v3/trade/cancel-order', {
          category: future,
          clientOid,
        })
      } catch {
        this.notify({ warning: '剩余开仓撤销未确认，请查单 ' + clientOid })
      }
    }
  }
  async cleanup(p) {
    if (p.cleaning) return
    p.cleaning = true
    await Promise.all([p.queue, this.cancelEntries(p)])
    for (const orderId of p.trailing) {
      if (this.closed) return
      try {
        await this.account.call('POST', '/api/v3/trade/cancel-strategy-order', {
          orderId,
        })
      } catch {
        this.notify({ warning: '追踪止盈撤销未确认，请查单 ' + orderId })
      }
    }
    for (const clientOid of p.exits.keys()) {
      if (this.closed) return
      try {
        await this.account.call('POST', '/api/v3/trade/cancel-order', {
          category: future,
          clientOid,
        })
      } catch {
        this.notify({
          warning: '联动撤单未确认，请检查交易所委托 ' + clientOid,
        })
      }
    }
    for (const id of p.entries.keys()) this.entries.delete(id)
    for (const id of p.exits.keys()) this.exits.delete(id)
    this.plans.delete(p)
    this.refresh()
  }
}
