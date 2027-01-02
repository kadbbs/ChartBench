import {
  decimal,
  describe,
  orderDraft,
  checkIntent,
  positionFor,
  fractionInput,
  openingSize,
  verifyLeverage,
} from './trading.js'
import { streams } from './streams.js'

function format(n) {
  const s = n.toString().padStart(19, '0')
  return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '')
}
function validate(market, input) {
  const { seconds, interval, ticks, cap, taker } = input.strategy || {}
  const inRange = (x, min, max) => Number.isInteger(x) && x >= min && x <= max
  if (
    market.category !== 'USDT-FUTURES' ||
    !['BTCUSDT', 'ETHUSDT'].includes(market.symbol)
  )
    throw Error('追单仅支持 BTC、ETH USDT 永续')
  if (
    !inRange(seconds, 1, 300) ||
    !inRange(interval, 250, 10000) ||
    !inRange(ticks, 1, 1000) ||
    typeof taker !== 'boolean' ||
    (taker && input.reduce !== true) ||
    !decimal(cap, 4) ||
    decimal(cap) > decimal('5')
  )
    throw Error('请检查追单设置，只有平仓可超时转市价')
}

// One serial writer. WebSocket pushes only advance observations, including
// fills that arrive before REST acknowledgement or while cancelling.
export class Chase {
  constructor(account, market, input, notify, connect = streams) {
    validate(market, input)
    Object.assign(this, {
      account,
      market,
      input,
      notify,
      connect,
      config: input.strategy,
    })
    this.buy = input.side === 'buy'
    if (input.activation) {
      if (input.reduce !== true || !decimal(input.activation))
        throw Error('到价追单仅用于平仓')
      this.activation = decimal(input.activation)
    }
    this.remaining = input.anchor ? 0n : decimal(input.qty)
    this.count = 0
    this.last = 0
    this.ts = 0
  }
  report(state, done = false) {
    this.notify({
      state,
      done,
      symbol: this.market.symbol,
      side: this.input.side,
      reduce: this.input.reduce,
      count: this.count,
      qty: this.input.qty,
      filled: format(
        decimal(this.input.qty) - this.remaining + (this.current?.filled ?? 0n),
      ),
      clientOid: this.current?.order.clientOid ?? this.lastId,
      price: this.current?.order.price,
      activation: this.waiting ? this.input.activation : undefined,
    })
  }
  stop(reason = '手动停止') {
    this.reason ||= reason
    this.wake?.()
  }
  wait(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.wake(), Math.max(1, ms))
      this.wake = () => {
        clearTimeout(timer)
        this.wake = null
        resolve()
      }
    })
  }
  ready() {
    this.subscribed = true
    this.wake?.()
  }
  book(bid, ask, ts) {
    if (!Number.isFinite(ts) || ts < this.ts) return
    if (!decimal(bid) || decimal(bid) >= decimal(ask))
      return this.stop('盘口无效')
    this.ts = ts
    this.counter = this.buy ? ask : bid
    const next = this.buy ? bid : ask
    const changed = next !== this.price
    this.price = next
    if (this.end && !this.reason) this.check()
    if (
      !this.end ||
      (this.current && !this.current.cancelling && changed && this.behind())
    )
      this.wake?.()
  }
  behind() {
    const px = this.current?.order.price
    return (
      px &&
      (decimal(this.price) - decimal(px)) * (this.buy ? 1n : -1n) >=
        this.threshold
    )
  }
  update(row) {
    const c = this.current
    if (!c || c.terminal || row.clientOid !== c.order.clientOid) return
    if (
      row.symbol !== this.market.symbol ||
      row.category?.toUpperCase() !== this.market.category ||
      (row.side && row.side !== this.input.side)
    )
      return this.stop('订单信息不匹配')
    const status = row.orderStatus ?? row.status
    const cancelled = ['cancelled', 'canceled'].includes(status)
    if (
      !cancelled &&
      !['new', 'live', 'partially_filled', 'filled'].includes(status)
    )
      return this.stop('未知订单状态')
    if (
      (row.qty && decimal(row.qty) !== this.remaining) ||
      (row.price &&
        c.order.price &&
        decimal(row.price) !== decimal(c.order.price))
    ) {
      this.stop('委托被修改，请核对订单')
    }
    const filled = decimal(row.cumExecQty)
    if (
      filled > this.remaining ||
      filled < c.filled ||
      (status === 'filled' && filled !== this.remaining)
    )
      return this.stop('成交数量异常')
    if (this.plan) this.account.guard.event(row)
    c.filled = filled
    if (cancelled || status === 'filled')
      c.terminal = { status, reason: row.cancelReason }
    this.report(
      c.terminal
        ? '核对成交'
        : c.cancelling
          ? '撤单中'
          : filled
            ? '部分成交'
            : '等待成交',
    )
    this.wake?.()
  }
  async reconcile() {
    const c = this.current
    if (!c.terminal) {
      try {
        this.update(await this.account.lookup(c.order.clientOid))
      } catch {}
    }
    if (!c.terminal) throw Error('订单状态未确认，可能仍有挂单，请立即查单')
  }
  async cancel() {
    const c = this.current
    c.cancelling = true
    this.report('撤单中')
    try {
      const ack = await this.account.call(
        'POST',
        '/api/v3/trade/cancel-order',
        {
          category: this.market.category,
          clientOid: c.order.clientOid,
        },
      )
      if (
        !ack?.orderId ||
        (ack.clientOid && ack.clientOid !== c.order.clientOid)
      )
        throw Error()
    } catch {
      this.stop('撤单请求异常，请核对委托')
    }
    const until = Date.now() + 1500
    while (!c.terminal && Date.now() < until)
      await this.wait(until - Date.now())
    await this.reconcile()
  }
  async place(market = false) {
    if (this.input.anchor) {
      const anchor = this.input.anchor
      if (!this.count) await positionFor(this.account, this.market, anchor)
      else {
        const row = (await this.account.guard.positions(this.market)).find(
          (p) => p.posSide === anchor.posSide,
        )
        if (
          !row ||
          ['positionId', 'createdTime', 'holdMode'].some(
            (k) => row[k] !== anchor[k],
          ) ||
          decimal(row.available) < this.remaining
        )
          throw Error('追单仓位已变化，停止平仓')
      }
    }
    if (
      !this.count ||
      this.input.positionMode === 'one' ||
      this.input.reduce ||
      this.input.anchor
    ) {
      if (!this.input.anchor)
        await checkIntent(
          this.account,
          this.market,
          this.input,
          format(this.remaining),
        )
      this.check()
      if (this.reason || (!market && Date.now() >= this.end)) return
      if (market && Date.now() > this.end + 5000)
        throw Error('仓位核对超时，未转市价')
    }
    const order = orderDraft(
      this.market,
      {
        ...this.input,
        qty: format(this.remaining),
        price: this.price,
        orderType: market ? 'market' : 'limit',
        postOnly: !market,
      },
      this.spec,
    )
    if (this.plan) this.account.guard.arm(this.plan, order)
    this.current = { order, filled: 0n }
    this.lastId = order.clientOid
    this.count++
    this.last = Date.now()
    this.report(market ? '提交剩余市价平仓' : '提交 Post Only')
    try {
      const ack = await this.account.call(
        'POST',
        '/api/v3/trade/place-order',
        order,
      )
      if (!ack?.orderId || (ack.clientOid && ack.clientOid !== order.clientOid))
        throw Error('下单回执不完整')
    } catch (err) {
      this.stop(err.message)
      if (!this.current.terminal && !market) await this.cancel()
      else await this.reconcile()
    }
    if (market) {
      const until = Date.now() + 3000
      while (!this.current.terminal && Date.now() < until)
        await this.wait(until - Date.now())
      await this.reconcile()
    }
  }
  check() {
    if (Math.abs(Date.now() - this.ts) > 4000) this.stop('盘口过期')
    const delta = (decimal(this.price) - this.anchor) * (this.buy ? 1n : -1n)
    if (delta * decimal('100') > this.anchor * decimal(this.config.cap))
      this.stop('超出追价上限')
  }
  async execute() {
    const { seconds, interval, taker } = this.config
    const end = (this.end = Date.now() + seconds * 1000)
    while (this.remaining) {
      this.check()
      const c = this.current
      if (c) {
        if (!c.terminal) {
          const delay = this.last + interval - Date.now()
          if (this.reason || Date.now() >= end || (this.behind() && delay <= 0))
            await this.cancel()
          else {
            await this.wait(
              Math.min(
                end - Date.now(),
                this.ts + 4001 - Date.now(),
                this.behind() ? delay : Infinity,
              ),
            )
            continue
          }
        }
        this.remaining -= c.filled
        this.current = null
        if (!this.remaining) return '全部成交'
        if (c.order.orderType === 'market') return '市价未完全成交，请核对仓位'
        const reason = c.terminal.reason
        if (
          !(c.cancelling && reason === 'normal_cancel') &&
          reason !== 'post_only_fill_cancel'
        )
          this.stop('外部撤单或其他撤销，已停止')
        continue
      }
      if (this.reason) return this.reason
      if (Date.now() >= end) {
        if (!taker || !this.count || Date.now() - end > 5000) return '超时停止'
        await this.place(true)
        continue
      }
      const delay = this.last + interval - Date.now()
      if (delay > 0) {
        await this.wait(Math.min(delay, end - Date.now()))
        continue
      }
      await this.place()
    }
  }
  async closingPosition() {
    const rows = await this.account.guard.positions(this.market)
    const row = rows.find((p) => p.posSide === (this.buy ? 'short' : 'long'))
    if (
      !row?.createdTime ||
      row.holdMode !==
        (this.input.positionMode === 'one' ? 'one_way_mode' : 'hedge_mode') ||
      decimal(row.available) < this.remaining
    )
      throw Error('请核对持仓模式、方向和可平数量')
    return row
  }
  async activate(position) {
    const expires = Date.now() + 15 * 60 * 1000
    this.waiting = true
    this.report('等待止盈触发 ' + this.input.activation)
    try {
      while (!this.reason) {
        if (Date.now() >= expires) throw Error('等待触发超时，已停止')
        if (Math.abs(Date.now() - this.ts) > 4000)
          throw Error('盘口过期，已停止')
        if (
          (decimal(this.counter) - this.activation) * (this.buy ? -1n : 1n) >=
          0n
        ) {
          const current = await this.closingPosition()
          if (current.createdTime !== position.createdTime)
            throw Error('持仓已变化，停止追单')
          this.anchor = this.activation
          return
        }
        await this.wait(Math.min(this.ts + 4001, expires) - Date.now())
      }
    } finally {
      this.waiting = false
    }
  }
  async run(confirm, env) {
    this.spec = await this.account.rules(this.market)
    if (this.input.anchor) {
      const anchor = await positionFor(
        this.account,
        this.market,
        this.input.anchor,
      )
      const { percent, strategy } = this.input
      this.input = {
        anchor,
        percent,
        strategy,
        ...fractionInput(anchor, percent, this.spec),
      }
      this.buy = this.input.side === 'buy'
      this.remaining = decimal(this.input.qty)
    }
    if (this.reason) throw Error(this.reason)
    const { ticks, seconds, cap, interval, taker } = this.config
    const step =
      decimal(this.spec.priceMultiplier || '0') ||
      10n ** BigInt(18 - Number(this.spec.pricePrecision))
    this.threshold = step * BigInt(ticks)
    let position
    if (this.activation) {
      if (this.activation % step) throw Error('触发价不符合最小变动单位')
      position = await this.closingPosition()
      if (
        (this.activation - decimal(position.avgPrice)) *
          (this.buy ? -1n : 1n) <=
        0n
      )
        throw Error('止盈触发价须位于持仓均价的盈利方向')
    }
    const close = this.connect(this.account, this.market.symbol, this)
    let state = '已取消'
    try {
      const until = Date.now() + 10000
      while (
        !this.reason &&
        (!this.subscribed || !this.price) &&
        Date.now() < until
      )
        await this.wait(until - Date.now())
      if (this.reason || !this.subscribed || !this.price)
        throw Error(this.reason || '交易通道连接超时')
      this.anchor = decimal(this.price)
      this.check()
      if (this.reason) throw Error(this.reason)
      const sized = openingSize(this.market, this.input, this.spec, this.price)
      this.input = sized.input
      this.remaining = decimal(this.input.qty)
      const draft = orderDraft(
        this.market,
        {
          ...this.input,
          orderType: 'limit',
          price: this.price,
          postOnly: true,
        },
        this.spec,
      )
      if (this.input.protection)
        this.plan = await this.account.guard.prepare(
          this.market,
          this.input,
          this.spec,
          draft.price,
        )
      const detail = [
        ...(this.input.anchor
          ? [
              '可平数量 ' +
                this.input.anchor.available +
                ' × ' +
                this.input.percent +
                '%',
            ]
          : []),
        describe(draft) + sized.detail + (this.plan?.detail || ''),
        this.activation
          ? '本机等待最多 15 分钟。' +
            (this.buy ? '卖一 ≤ ' : '买一 ≥ ') +
            this.input.activation +
            ' 时开始追单，已满足则立即启动。偏离上限以触发价为准，计时从启动追单开始。'
          : '以上为参考价。确认后按最新同向一价追单。',
        '落后 ' +
          ticks +
          ' 跳改价 · 最小间隔 ' +
          interval +
          ' ms · 最大偏离 ' +
          cap +
          '%',
        seconds +
          ' 秒后' +
          (taker
            ? '自动市价平掉剩余数量，可能滑点，市价不受追价上限保护！'
            : '撤销剩余委托，不转市价'),
        '断线或异常时停止，请自行核对交易所委托。',
      ].join('\n')
      if (!(await confirm(env + ' · 确认追单', detail))) return
      await verifyLeverage(this.account, this.market, this.input)
      if (this.plan) await this.account.guard.checkStart(this.plan)
      if (this.activation) await this.activate(position)
      state = await this.execute()
    } catch (err) {
      state = err.message
      throw err
    } finally {
      close()
      this.report(state, true)
    }
  }
}
