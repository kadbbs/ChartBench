import { createHmac, randomUUID } from 'node:crypto'

export const categories = { SPOT: 'SPOT', PERP: 'USDT-FUTURES' }
const errors = {
  40006: '请核对 Passphrase',
  40009: '签名验证失败，请检查密钥',
  40014: 'API 权限不足',
  40037: 'API Key 无效',
  40078: '请检查账号 IP 白名单',
  40005: '请校准系统时间',
  40008: '请校准系统时间',
  40762: '订单超过可用余额',
}
export function sign(secret, timestamp, method, path, body = '') {
  return createHmac('sha256', secret)
    .update(timestamp + method + path + body)
    .digest('base64')
}

export class BitgetAccount {
  constructor({ key, secret, passphrase, mode }, request = fetch) {
    if (
      !['demo', 'live'].includes(mode) ||
      [key, secret, passphrase].some(
        (s) =>
          typeof s !== 'string' ||
          !s.trim() ||
          s.length > 256 ||
          /[\r\n]/.test(s),
      )
    )
      throw Error('请填写完整的 API 信息')
    this.mode = mode
    this.credentials = { key: key.trim(), secret: secret.trim(), passphrase }
    this.request = request
  }
  async call(method, path, data = {}, auth = true) {
    const post = method === 'POST'
    const query = post
      ? ''
      : new URLSearchParams(
          Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)),
        ).toString()
    const endpoint = path + (query ? '?' + query : '')
    const body = post ? JSON.stringify(data) : ''
    const timestamp = String(Date.now())
    const headers = { 'Content-Type': 'application/json', locale: 'zh-CN' }
    if (this.mode === 'demo') headers.paptrading = '1'
    if (auth) {
      const { key, secret, passphrase } = this.credentials
      Object.assign(headers, {
        'ACCESS-KEY': key,
        'ACCESS-PASSPHRASE': passphrase,
        'ACCESS-TIMESTAMP': timestamp,
        'ACCESS-SIGN': sign(secret, timestamp, method, endpoint, body),
      })
    }
    let result
    try {
      const response = await this.request('https://api.bitget.com' + endpoint, {
        method,
        headers,
        body: body || undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      result = await response.json()
      if (
        response.status >= 500 ||
        !result?.code ||
        ['40010', '40725', '45001'].includes(result.code)
      )
        throw Error()
    } catch {
      throw Error(
        post
          ? '请求结果未知，请先查询订单，勿重复提交。'
          : '请求失败，请检查网络和 Bitget 服务。',
      )
    }
    if (result.code !== '00000') {
      const code = /^\d+$/.test(result.code) ? result.code : '未知'
      throw Error(
        'Bitget ' +
          code +
          ' · ' +
          (errors[code] || '请求被拒绝，请核对账户类型、环境和交易参数'),
      )
    }
    return result.data
  }
  async pending(market) {
    const data = await this.call('GET', '/api/v3/trade/unfilled-orders', market)
    if (!Array.isArray(data?.list)) throw Error('未能读取当前委托')
    return data.list
      .filter(
        (row) =>
          row.symbol === market.symbol && row.category === market.category,
      )
      .map(summary)
  }
  async rules(market) {
    const data = await this.call(
      'GET',
      '/api/v3/market/instruments',
      market,
      false,
    )
    const spec = data.find(
      (s) => s.symbol === market.symbol && s.category === market.category,
    )
    if (!spec || spec.status !== 'online')
      throw Error('当前环境不支持该品种或已暂停交易')
    return spec
  }
  async lookup(id) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw Error('客户订单号格式错误')
    return summary(
      await this.call('GET', '/api/v3/trade/order-info', { clientOid: id }),
    )
  }
}
function summary(row) {
  const {
    orderId,
    clientOid,
    symbol,
    category,
    side,
    qty,
    price,
    orderType,
    orderStatus,
    status,
    cumExecQty,
    cancelReason,
    posSide,
    reduceOnly,
  } = row
  return {
    orderId,
    clientOid,
    symbol,
    category,
    side,
    qty,
    price,
    orderType,
    status: orderStatus ?? status,
    cumExecQty,
    cancelReason,
    posSide,
    reduceOnly,
  }
}

// Fixed-point decimal checks keep the exact strings sent to the exchange.
export function decimal(value, precision = 18) {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,17})(\.\d{1,18})?$/.test(value)
  )
    throw Error('价格与数量须为普通正十进制数')
  const [whole, part = ''] = value.split('.')
  if (part.length > precision) throw Error('最多允许 ' + precision + ' 位小数')
  return BigInt(whole + part.padEnd(18, '0'))
}
const scale = 10n ** 18n
function checkStep(n, step) {
  if (step && decimal(step) && n % decimal(step))
    throw Error('输入必须为 ' + step + ' 的整数倍')
}
export function orderDraft(market, input, spec) {
  const { category, symbol } = market
  const { side, orderType, qty, price, positionMode, reduce } = input
  if (
    !['buy', 'sell'].includes(side) ||
    !['limit', 'market'].includes(orderType)
  )
    throw Error('无效委托')
  const spot = category === 'SPOT',
    limit = orderType === 'limit',
    amount = spot && !limit && side === 'buy'
  const order = {
    category,
    symbol,
    side,
    orderType,
    qty,
    clientOid: randomUUID().replaceAll('-', ''),
  }
  const size = decimal(
    qty,
    Number(amount ? spec.quotePrecision : spec.quantityPrecision),
  )
  if (!size) throw Error('请输入大于零的数量')
  if (!amount) {
    checkStep(size, spec.quantityMultiplier)
    if (size < decimal(spec.minOrderQty || '0'))
      throw Error('最小数量 ' + spec.minOrderQty)
  }
  const max = amount
    ? spec.maxMarketOrderAmount
    : (!limit && spec.maxMarketOrderQty) || spec.maxOrderQty
  if (max && decimal(max) && size > decimal(max))
    throw Error('超过单笔上限 ' + max)
  if (limit) {
    const px = decimal(price, Number(spec.pricePrecision))
    if (!px) throw Error('限价须大于零')
    checkStep(px, spec.priceMultiplier)
    order.price = price
    order.timeInForce = input.postOnly === true ? 'post_only' : 'gtc'
  }
  if (
    (limit || amount) &&
    size * (limit ? decimal(price) : scale) <
      decimal(spec.minOrderAmount || '0') * scale
  )
    throw Error('最小委托额 ' + spec.minOrderAmount + ' USDT')
  if (!spot) {
    if (!['hedge', 'one'].includes(positionMode) || typeof reduce !== 'boolean')
      throw Error('请选择账户持仓模式')
    if (positionMode === 'one') order.reduceOnly = reduce ? 'yes' : 'no'
    else order.posSide = (side === 'buy') !== reduce ? 'long' : 'short'
  }
  return order
}

function notional(price, qty) {
  const digits = (decimal(price) * decimal(qty)).toString().padStart(37, '0')
  const fraction = digits.slice(-36).replace(/0+$/, '')
  return digits.slice(0, -36) + (fraction ? '.' + fraction : '')
}
export function describe(order) {
  const perp = order.category === 'USDT-FUTURES'
  const amount = !perp && order.orderType === 'market' && order.side === 'buy'
  const side = order.side === 'buy' ? '买入' : '卖出'
  const intent = order.posSide
    ? ((order.side === 'buy') === (order.posSide === 'long') ? '开' : '平') +
      (order.posSide === 'long' ? '多' : '空')
    : order.reduceOnly === 'yes'
      ? (order.side === 'buy' ? '平空' : '平多') + ' · 单向只减仓'
      : perp
        ? (order.side === 'buy' ? '开多' : '开空') +
          ' · 单向净持仓，成交前仓位变化可能导致反手'
        : ''
  return [
    order.symbol + ' · ' + (perp ? 'USDT 永续' : '现货'),
    side + ' ' + intent,
    order.qty + ' ' + (amount ? 'USDT' : order.symbol.slice(0, -4)),
    order.orderType === 'limit'
      ? '限价 ' +
        order.price +
        (order.timeInForce === 'post_only'
          ? ' USDT · Post Only'
          : ' USDT · GTC') +
        '\n名义金额 ' +
        notional(order.price, order.qty) +
        ' USDT（不含费用）'
      : '市价 · 成交价格可能变化',
  ].join('\n')
}

// One-way opens are net orders. Bitget has no open-only flag.
export async function checkIntent(account, market, input, qty = input.qty) {
  if (market.category !== 'USDT-FUTURES') return
  const rows = await account.guard.positions(market)
  const mode = input.positionMode === 'one' ? 'one_way_mode' : 'hedge_mode'
  const actual = rows.length
    ? rows[0].holdMode
    : (await account.call('GET', '/api/v3/account/settings'))?.holdMode
  if (actual !== mode || rows.some((row) => row.holdMode !== mode))
    throw Error('持仓模式不一致，请核对 Bitget 账户与下单面板')
  if (mode !== 'one_way_mode') return
  const direction = (input.side === 'buy') !== input.reduce ? 'long' : 'short'
  if (!input.reduce) {
    if (rows.some((row) => row.posSide !== direction))
      throw Error('已有反向仓位，请先平仓后再开仓')
    return
  }
  const pos = rows.find((row) => row.posSide === direction)
  if (!pos)
    throw Error(direction === 'long' ? '没有可平的多仓' : '没有可平的空仓')
  if (decimal(qty) > decimal(pos.available))
    throw Error('超过可平数量 ' + pos.available + '，请检查已有平仓挂单')
}

export class Trading {
  constructor(markets, confirm, create = (keys) => new BitgetAccount(keys)) {
    this.markets = markets
    this.confirm = confirm
    this.create = create
  }
  async run(action, data = {}) {
    if (this.busy) throw Error('上次操作仍在处理中')
    this.busy = true
    try {
      if (action === 'disconnect') {
        this.account?.guard?.close()
        this.account = null
        return
      }
      const market = this.markets.get(data.id)
      if (!market) throw Error('仅支持 Bitget 现货和 USDT 永续')
      if (action === 'connect') {
        const next = this.create(data.keys)
        const orders = await next.pending(market)
        this.account?.guard?.close()
        this.account = next
        return { orders, mode: next.mode }
      }
      const a = this.account
      if (!a || data.mode !== a.mode) throw Error('请先连接对应的交易环境')
      if (action === 'pending') return a.pending(market)
      if (action === 'lookup') return a.lookup(data.clientOid)
      const env = a.mode === 'live' ? '实盘 · 真实资金' : '模拟盘'
      if (action === 'place') {
        const spec = await a.rules(market)
        const order = orderDraft(market, data, spec)
        const plan = data.protection
          ? await a.guard.prepare(market, data, spec, order.price)
          : null
        if (
          !(await this.confirm(
            env + ' · 确认下单',
            describe(order) + (plan?.detail || ''),
          ))
        )
          return { skipped: true }
        await checkIntent(a, market, data)
        if (this.account !== a) throw Error('交易会话已结束')
        if (plan) {
          await a.guard.checkStart(plan)
          a.guard.arm(plan, order)
        }
        try {
          const result = await a.call(
            'POST',
            '/api/v3/trade/place-order',
            order,
          )
          return { clientOid: order.clientOid, orderId: result?.orderId }
        } catch (err) {
          return { clientOid: order.clientOid, error: err.message }
        }
      }
      if (action === 'cancelProtection') {
        const row = (await a.guard.strategies(market)).find(
          (x) => x.orderId === data.orderId && x.orderId,
        )
        if (!row) throw Error('保护单已变化，请刷新')
        if (
          !(await this.confirm(
            env + ' · 保护单撤单',
            [
              market.symbol,
              '撤销整张策略单，仓位可能失去保护',
              '止盈 ' +
                (row.takeProfit || '—') +
                ' · 止损 ' +
                (row.stopLoss || '—'),
              row.orderId,
            ].join('\n'),
          ))
        )
          return { skipped: true }
        await a.call('POST', '/api/v3/trade/cancel-strategy-order', {
          orderId: row.orderId,
        })
        return { orderId: row.orderId }
      }
      if (action === 'cancel') {
        const order = (await a.pending(market)).find(
          (o) => o.orderId === data.orderId && o.orderId,
        )
        if (!order) throw Error('不在当前委托中，请刷新')
        if (
          !(await this.confirm(
            env + ' · 确认撤单',
            describe(order) + '\n订单号 ' + order.orderId,
          ))
        )
          return { skipped: true }
        await a.call('POST', '/api/v3/trade/cancel-order', {
          category: market.category,
          orderId: order.orderId,
        })
        return { orderId: order.orderId }
      }
      throw Error('不支持的操作')
    } finally {
      this.busy = false
    }
  }
}
