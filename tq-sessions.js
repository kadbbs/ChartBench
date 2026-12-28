import { randomBytes } from 'node:crypto'
import { Engine } from './market/engine.js'
import { Tianqin, messages } from './market/tianqin.js'
import { Gateway } from './gateway.js'

const secureOrigin = process.env.PUBLIC_ORIGIN
if (
  secureOrigin &&
  (!secureOrigin.startsWith('https://') ||
    new URL(secureOrigin).origin !== secureOrigin)
)
  throw Error('PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash')

function allowed(req) {
  const origin = req.headers.origin
  if (secureOrigin)
    return (
      origin === secureOrigin && req.headers.host === new URL(secureOrigin).host
    )
  const host = req.headers.host
  return (
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      req.socket.remoteAddress,
    ) &&
    origin === 'http://' + host
  )
}
function credentials({ username, password, symbols }, adding) {
  if (
    !adding &&
    (typeof username !== 'string' ||
      !username.trim() ||
      username.length > 128 ||
      typeof password !== 'string' ||
      !password.trim() ||
      password.length > 256)
  )
    return
  if (
    !Array.isArray(symbols) ||
    !symbols.length ||
    symbols.length > 12 ||
    symbols.some(
      (s) =>
        typeof s !== 'string' ||
        !/^(KQ\.m@)?(SHFE|DCE|CZCE|INE|GFEX|CFFEX)\.[a-zA-Z0-9]{1,14}$/.test(s),
    )
  )
    return
  if (adding) return [...new Set(symbols)]
  return { username: username.trim(), password, symbols: [...new Set(symbols)] }
}
export class Sessions {
  sessions = new Map()
  pending = 0
  constructor(makeSource = () => new Tianqin()) {
    this.makeSource = makeSource
  }
  get(req) {
    const token = req.headers.cookie?.match(
      /(?:^|;\s*)pulse_tq=([a-f0-9]{64})(?:;|$)/,
    )?.[1]
    return this.sessions.get(token)
  }
  join(ws, req, symbol, frame) {
    const session = this.get(req)
    if (!allowed(req) || !session) return ws.close(4401)
    session.gateway.join(ws, symbol, frame)
  }
  async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    const reply = (code, error) => {
      res.writeHead(code)
      res.end(JSON.stringify({ error }))
    }
    if (!allowed(req) || req.method !== 'POST')
      return reply(403, '请使用本机地址或已配置的 HTTPS 域名登录。')
    const previous = this.get(req)
    const setCookie = (token) =>
      res.setHeader(
        'Set-Cookie',
        'pulse_tq=' +
          token +
          '; Path=/; HttpOnly; SameSite=Strict' +
          (secureOrigin ? '; Secure' : '') +
          (token ? '' : '; Max-Age=0'),
      )
    if (req.url === '/tq/logout') {
      previous?.dispose()
      setCookie('')
      return reply(200)
    }
    if (!req.headers['content-type']?.startsWith('application/json'))
      return reply(415, '请求格式错误')
    const adding = req.url === '/tq/contracts'
    let login
    try {
      let size = 0,
        chunks = []
      for await (const chunk of req) {
        if ((size += chunk.length) > 4096) return reply(413, '请求过大')
        chunks.push(chunk)
      }
      login = credentials(JSON.parse(Buffer.concat(chunks).toString()), adding)
    } catch {}
    if (adding) {
      if (!previous) return reply(401, '请先登录天勤')
      if (!login) return reply(400, '合约代码格式错误')
      if (previous.adding) return reply(409, '正在添加合约')
      const { engine } = previous.gateway
      const fresh = login.filter(
        (s) => !engine.instruments.has('TQ:FUTURES:' + s),
      )
      if (!fresh.length) return reply(409, '合约已在列表中')
      if (engine.instruments.size + fresh.length > 12)
        return reply(400, '当前会话最多支持 12 个合约')
      previous.adding = true
      try {
        const products = await previous.source.add(fresh)
        if (engine.disposed) return reply(401, '登录已失效')
        engine.addProducts('TQ:FUTURES', products)
        for (const symbol of fresh)
          previous.source.write({ op: 'watch', symbol })
        return reply(200)
      } catch {
        return reply(400, messages.contract)
      } finally {
        previous.adding = false
      }
    }
    if (!login)
      return reply(400, '请输入快期账号、密码和 1 至 12 个有效期货合约。')
    if (
      this.pending >= 2 ||
      this.sessions.size + this.pending - (previous ? 1 : 0) >= 8
    )
      return reply(429, '天勤会话已满，请稍后重试。')
    this.pending++
    const source = this.makeSource()
    const token = randomBytes(32).toString('hex')
    let gateway,
      engine,
      timer,
      disposed = false
    const dispose = () => {
      if (disposed) return
      disposed = true
      clearTimeout(timer)
      this.sessions.delete(token)
      engine?.dispose()
      source.close()
      if (gateway) for (const ws of gateway.clients) ws.close(4401)
    }
    res.once('close', () => {
      if (!res.writableEnded) {
        source.cancel?.()
        dispose()
      }
    })
    try {
      const result = source.login(login, dispose)
      login = null
      const config = await result
      if (disposed) return reply(502, messages.service)
      engine = new Engine([config])
      gateway = new Gateway(engine)
      timer = setTimeout(dispose, 8 * 3600000).unref()
      previous?.dispose()
      this.sessions.set(token, { gateway, dispose, source })
      setCookie(token)
      reply(200)
    } catch (err) {
      dispose()
      if (!res.destroyed)
        reply(
          err.message === messages.auth ? 401 : 502,
          Object.values(messages).includes(err.message)
            ? err.message
            : messages.service,
        )
    } finally {
      this.pending--
    }
  }
}
