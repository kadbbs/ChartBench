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
    timeInForce,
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
    timeInForce,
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

function quantityString(value) {
  const digits = value.toString().padStart(19, '0')
  const fraction = digits.slice(-18).replace(/0+$/, '')
  return digits.slice(0, -18) + (fraction ? '.' + fraction : '')
}
export function leverageValue(raw, spec = {}) {
  if (
    typeof raw !== 'string' ||
    !/^\d{1,3}$/.test(raw) ||
    +raw < Number(spec.minLeverage || 1) ||
    +raw > Number(spec.maxLeverage || 999) ||
    +raw === 0
  )
    throw Error('杠杆须为合约允许的正整数')
  return String(+raw)
}

export async function accountLeverage(account, market) {
  if (market.category !== categories.PERP) throw Error('仅支持 USDT 永续')
  const settings = await account.call('GET', '/api/v3/account/settings')
  const config = settings?.symbolConfigList?.find(
    (row) =>
      row.category?.toUpperCase() === market.category &&
      row.symbol === market.symbol &&
      row.marginMode === 'crossed',
  )
  if (!config || !['number', 'string'].includes(typeof config.leverage))
    throw Error('无法读取该合约全仓杠杆，请在 Bitget 核实')
  return leverageValue(String(config.leverage))
}
export async function verifyLeverage(account, market, input) {
  if (input.sizeMode !== 'margin') return
  const current = await accountLeverage(account, market)
  if (current !== leverageValue(input.leverage))
    throw Error('当前全仓杠杆为 ' + current + '×，请核对倍数或先单独设置杠杆')
}

// Convert exactly once. The exchange, protection and replacement orders all use base units.
export function openingSize(market, input, spec, price) {
  const kind = input.sizeMode ?? 'base'
  if (kind === 'base') return { input, detail: '' }
  if (
    market.category !== categories.PERP ||
    input.reduce !== false ||
    !['quote', 'margin'].includes(kind)
  )
    throw Error('金额换算仅用于永续开仓')
  const multiplier =
    kind === 'margin' ? leverageValue(input.leverage, spec) : '1'
  const target = decimal(input.qty) * BigInt(multiplier)
  const px = decimal(price)
  if (!px || !target) throw Error('请输入有效的价格和金额')
  const step =
    decimal(spec.quantityMultiplier || '0') ||
    10n ** BigInt(18 - Number(spec.quantityPrecision))
  const units = ((target * scale) / px / step) * step
  if (!units || units < decimal(spec.minOrderQty || '0'))
    throw Error(
      '金额不足最小下单数量 ' + (spec.minOrderQty || quantityString(step)),
    )
  if (units * px < decimal(spec.minOrderAmount || '0') * scale)
    throw Error('换算后不足最小委托额 ' + spec.minOrderAmount + ' USDT')
  const qty = quantityString(units)
  const detail =
    '\n' +
    (kind === 'margin'
      ? '全仓保证金预算 ' + input.qty + ' USDT × ' + multiplier + ' 倍 · '
      : '') +
    '目标名义金额 ' +
    quantityString(target) +
    ' USDT\n参考价 ' +
    price +
    ' · 换算后约 ' +
    notional(price, qty) +
    ' USDT' +
    '\n按数量步长向下取整，币数固定。实际成交额和保证金受价格及费用影响。'
  return { input: { ...input, qty }, detail }
}

async function changeLeverage(account, market, input, confirm, env) {
  const current = await accountLeverage(account, market)
  const next = leverageValue(input.leverage, await account.rules(market))
  if (current === next) return { leverage: current }
  if (
    !(await confirm(
      env + ' · 调整杠杆',
      market.symbol +
        ' · 全仓 ' +
        current +
        '× → ' +
        next +
        '×\n修改交易所合约设置，会影响保证金和风险，后续订单也会使用新倍数。本次不会下单。',
    ))
  )
    return { skipped: true }
  const { positions, strategies } = await account.guard.snapshot(market)
  if (
    positions.length ||
    strategies.length ||
    (await account.pending(market)).length
  )
    throw Error('调整杠杆前请先核对并处理该合约持仓和委托')
  if (account.guard.closed) throw Error('交易会话已结束')
  try {
    await account.call('POST', '/api/v3/account/set-leverage', {
      ...market,
      marginMode: 'crossed',
      leverage: next,
    })
    if ((await accountLeverage(account, market)) !== next) throw Error()
  } catch {
    throw Error('杠杆修改未确认，请在 Bitget 核对全仓倍数和账户管理权限')
  }
  return { leverage: next }
}

// Retain the original order identity. Never reconstruct an order from a stale book snapshot.
const fieldsFor = {
  price: [
    'orderType',
    'side',
    'posSide',
    'qty',
    'cumExecQty',
    'timeInForce',
    'reduceOnly',
    'price',
  ],
  protection: [
    'side',
    'posSide',
    'type',
    'tpslMode',
    'qty',
    'takeProfit',
    'stopLoss',
    'tpTriggerBy',
    'slTriggerBy',
    'tpOrderType',
    'slOrderType',
    'tpLimitPrice',
    'slLimitPrice',
  ],
}
async function amend(a, market, data, confirm, env, stillActive) {
  const { orderId, field, price } = data
  const ordinary = field === 'price'
  if (!orderId || !['price', 'takeProfit', 'stopLoss'].includes(field))
    throw Error('无效改价')
  const spec = await a.rules(market)
  const target = decimal(price, Number(spec.pricePrecision))
  if (!target) throw Error('价格必须大于零')
  checkStep(target, spec.priceMultiplier)
  const fetchRow = async () => {
    const list = ordinary
      ? await a.pending(market)
      : await a.guard.strategies(market)
    return list.find(
      (r) =>
        r.orderId === orderId &&
        r.symbol === market.symbol &&
        r.category?.toUpperCase() === market.category,
    )
  }
  const row = await fetchRow()
  if (
    !row ||
    !row[field] ||
    !decimal(row[field]) ||
    decimal(row[field]) !== decimal(data.previous)
  )
    throw Error('原价已变化或委托已结束，请刷新')
  if (target === decimal(row[field])) throw Error('价格未变化')
  const body = { orderId }
  let note
  if (ordinary) {
    if (
      row.orderType !== 'limit' ||
      decimal(row.qty) <= decimal(row.cumExecQty || '0')
    )
      throw Error('当前委托不可改价')
    if (a.guard?.entries?.has(row.clientOid))
      throw Error('带联动保护的开仓单请先核对保护价，禁止直接改价')
    Object.assign(body, market, { price, autoCancel: 'no', pxAmendType: 'no' })
    note =
      (row.side === 'buy' ? '买入' : '卖出') +
      ' · 委托 ' +
      row.qty +
      ' · 已成交 ' +
      (row.cumExecQty || '0') +
      '\n只改未成交部分的价格。普通限价可能立即成交。'
  } else {
    if (
      market.category !== categories.PERP ||
      (row.type && row.type !== 'tpsl') ||
      !row.qty ||
      (!decimal(row.qty) && row.tpslMode !== 'full')
    )
      throw Error('保护单类型或数量无法核实')
    body.qty = row.qty
    for (const [name, prefix] of [
      ['takeProfit', 'tp'],
      ['stopLoss', 'sl'],
    ]) {
      if (!row[name] || !decimal(row[name])) continue
      const trigger = prefix + 'TriggerBy',
        type = prefix + 'OrderType',
        limit = prefix + 'LimitPrice'
      if (
        !['mark', 'market'].includes(row[trigger]) ||
        !['limit', 'market'].includes(row[type])
      )
        throw Error('保护单参数不完整，请刷新')
      Object.assign(body, {
        [name]: name === field ? price : row[name],
        [trigger]: row[trigger],
        [type]: row[type],
      })
      if (row[type] === 'limit') {
        if (!decimal(row[limit])) throw Error('保护单执行价无效')
        body[limit] = row[limit]
      }
    }
    note =
      (field === 'takeProfit' ? '止盈' : '止损') +
      '触发价 · ' +
      (row.tpslMode === 'full' ? '全部仓位' : row.qty) +
      '\n保留原执行方式和限价。检查触发方向，价格变化可能导致立即触发。'
  }
  const request = ordinary ? 'modify-order' : 'modify-strategy-order'
  if (
    !(await confirm(
      env + ' · 确认改价',
      [market.symbol, note, row[field] + ' → ' + price + ' USDT', orderId].join(
        '\n',
      ),
    ))
  )
    return { skipped: true }
  const current = await fetchRow()
  const fields = ordinary ? fieldsFor.price : fieldsFor.protection
  if (!stillActive() || !current || fields.some((k) => current[k] !== row[k]))
    throw Error('确认期间委托发生变化，未提交改价，请刷新')
  await a.call('POST', '/api/v3/trade/' + request, body)
  const updated = await fetchRow().catch(() => null)
  const verified = !!updated?.[field] && decimal(updated[field]) === target
  if (verified && !ordinary) a.guard.recordAmend?.(row, field, price)
  return { orderId, verified }
}

export function closeFraction(row, percent, spec) {
  if (![25, 50, 75, 100].includes(percent)) throw Error('不支持的平仓比例')
  const available = decimal(row.available)
  if (!available || available > decimal(row.total)) throw Error('可平仓位无效')
  const step = spec.quantityMultiplier
    ? decimal(spec.quantityMultiplier)
    : 10n ** BigInt(18 - Number(spec.quantityPrecision))
  if (!step) throw Error('无法读取数量步长')
  const size = ((available * BigInt(percent)) / 100n / step) * step
  if (!size) throw Error('可平数量不足一个步长')
  return quantityString(size)
}

export function estimates(price, qty, spec, side, tp, sl, kind) {
  const x = Number(price),
    q = Number(qty)
  if (!(x > 0 && q > 0)) return ''
  const direction = side === 'buy' ? 1 : -1
  const parts = []
  const maker = Number(spec.makerFeeRate),
    taker = Number(spec.takerFeeRate)
  const fees =
    kind === 'market'
      ? [taker]
      : ['join', 'post', 'chart'].includes(kind)
        ? [maker]
        : [maker, taker]
  if (fees.every(Number.isFinite))
    parts.push(
      '单边手续费约 ' +
        [...new Set(fees.map((f) => (f * x * q).toFixed(4)))].join(' / '),
    )
  const gain = (Number(tp) - x) * direction * q,
    loss = (x - Number(sl)) * direction * q
  if (gain > 0 && tp) parts.push('目标毛利 +' + gain.toFixed(2))
  if (loss > 0 && sl) parts.push('止损 -' + loss.toFixed(2))
  if (gain > 0 && loss > 0 && tp && sl)
    parts.push('盈亏比 ' + (gain / loss).toFixed(2) + '∶1')
  return parts.length ? '估算 USDT · ' + parts.join(' · ') : ''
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
        this.account?.quotes?.close()
        this.account?.guard?.close()
        this.account = null
        return
      }
      const market = this.markets.get(data.id)
      if (!market) throw Error('仅支持 Bitget 现货和 USDT 永续')
      if (action === 'connect') {
        const next = this.create(data.keys)
        const orders = await next.pending(market)
        this.account?.quotes?.close()
        this.account?.guard?.close()
        this.account = next
        return { orders, mode: next.mode }
      }
      const a = this.account
      if (!a || data.mode !== a.mode) throw Error('请先连接对应的交易环境')
      if (action === 'pending') return a.pending(market)
      if (action === 'lookup') return a.lookup(data.clientOid)
      const env = a.mode === 'live' ? '实盘 · 真实资金' : '模拟盘'
      if (action === 'amend')
        return await amend(
          a,
          market,
          data,
          this.confirm,
          env,
          () => this.account === a,
        )
      if (action === 'quickClose') {
        const { percent, posSide } = data
        if (
          market.category !== categories.PERP ||
          !['long', 'short'].includes(posSide)
        )
          throw Error('仅限永续仓位')
        const position = async () =>
          (await a.guard.positions(market)).find((p) => p.posSide === posSide)
        const spec = await a.rules(market)
        const pos = await position()
        if (
          !pos ||
          pos.available !== data.available ||
          pos.avgPrice !== data.avgPrice
        )
          throw Error('仓位已变化，请刷新')
        const qty = closeFraction(pos, percent, spec)
        if (!['one_way_mode', 'hedge_mode'].includes(pos.holdMode))
          throw Error('持仓模式无法核实')
        const order = orderDraft(
          market,
          {
            side: posSide === 'long' ? 'sell' : 'buy',
            positionMode: pos.holdMode === 'one_way_mode' ? 'one' : 'hedge',
            reduce: true,
            orderType: 'market',
            qty,
          },
          spec,
        )
        const fee = estimates(
          pos.markPrice || pos.avgPrice,
          qty,
          spec,
          order.side,
          null,
          null,
          'market',
        )
        if (
          !(await this.confirm(
            env + ' · 确认市价平仓',
            describe(order) +
              '\n可平数量 ' +
              pos.available +
              ' × ' +
              percent +
              '%\n' +
              fee +
              '\n请核对剩余挂单及止盈止损。',
          ))
        )
          return { skipped: true }
        const again = await position()
        if (
          this.account !== a ||
          !again ||
          ['available', 'total', 'avgPrice', 'holdMode', 'positionId'].some(
            (k) => pos[k] !== again[k],
          )
        )
          throw Error('仓位已变化，未平仓，请刷新')
        try {
          const result = await a.call(
            'POST',
            '/api/v3/trade/place-order',
            order,
          )
          return { orderId: result?.orderId, clientOid: order.clientOid }
        } catch (err) {
          return { clientOid: order.clientOid, error: err.message }
        }
      }
      if (action === 'leverage')
        return changeLeverage(a, market, data, this.confirm, env)
      if (action === 'place') {
        const spec = await a.rules(market)
        const join = data.orderType === 'join'
        const marked = data.orderType === 'chart'
        const single = join || marked
        if (marked) data = { ...data, orderType: 'limit', postOnly: true }
        const checkAccount = async () => {
          await verifyLeverage(a, market, data)
          await checkIntent(a, market, data)
          if (data.protection) await a.guard.checkStart({ market })
          if (this.account !== a) throw Error('交易会话已结束')
        }
        if (join) {
          // Read the book after account I/O so sizing and protection use the submission price.
          await checkAccount()
          if (!a.quotes) throw Error('请等待同向一价行情')
          data = {
            ...data,
            orderType: 'limit',
            postOnly: true,
            price: a.quotes.price(market, data.side),
          }
        }
        let price = data.orderType === 'limit' ? data.price : undefined
        if (data.sizeMode && data.sizeMode !== 'base' && !price) {
          const rows = await a.call(
            'GET',
            '/api/v3/market/tickers',
            market,
            false,
          )
          const quote = rows.find((q) => q.symbol === market.symbol)
          if (!(Math.abs(Date.now() - Number(quote?.ts)) < 5000))
            throw Error('市价参考行情过期')
          price = data.side === 'buy' ? quote.ask1Price : quote.bid1Price
        }
        const sized = openingSize(market, data, spec, price)
        data = sized.input
        const order = orderDraft(market, data, spec)
        const plan = data.protection
          ? await a.guard.prepare(market, data, spec, price)
          : null
        if (single) {
          if (marked) await checkAccount()
          a.manual = { clientOid: order.clientOid }
        } else {
          if (
            !(await this.confirm(
              env + ' · 确认下单',
              describe(order) + sized.detail + (plan?.detail || ''),
            ))
          )
            return { skipped: true }
          await checkAccount()
        }
        if (plan) {
          a.guard.arm(plan, order)
        }
        try {
          const result = await a.call(
            'POST',
            '/api/v3/trade/place-order',
            order,
          )
          const ack = { clientOid: order.clientOid, orderId: result?.orderId }
          if (!single) return ack
          const snapshot = a.manual.status
            ? null
            : await a.lookup(order.clientOid).catch(() => null)
          return {
            ...ack,
            price: order.price,
            status: a.manual.status || snapshot?.status,
          }
        } catch (err) {
          return {
            clientOid: order.clientOid,
            error: err.message,
            ...(single ? { price: order.price, status: a.manual.status } : {}),
          }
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
        const current = (await a.guard.strategies(market)).find(
          (x) => x.orderId === row.orderId,
        )
        if (
          a !== this.account ||
          !current ||
          fieldsFor.protection.some((k) => current[k] !== row[k])
        )
          throw Error('确认期间委托发生变化，未提交撤单，请刷新')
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
        const current = (await a.pending(market)).find(
          (x) => x.orderId === order.orderId,
        )
        if (
          a !== this.account ||
          !current ||
          fieldsFor.price.some((k) => current[k] !== order[k])
        )
          throw Error('确认期间委托发生变化，未提交撤单，请刷新')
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
