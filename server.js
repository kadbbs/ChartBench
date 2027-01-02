import { PointStore } from './market/point-store.js'
import { points, acceptsFrame } from './market/frames.js'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { WebSocketServer } from 'ws'
import { sources } from './market/config.js'
import { Engine } from './market/engine.js'
import { Gateway } from './gateway.js'

import { Sessions } from './tq-sessions.js'
const sessions = new Sessions()
const publicAssets = new Map(),
  hubs = new Map()
for (const config of sources()) {
  const engine = new Engine([{ ...config, lazy: true }])
  const hub = new Gateway(engine)
  for (const [id, asset] of engine.instruments) {
    publicAssets.set(id, asset)
    hubs.set(id, hub)
  }
}
const pointStore = new PointStore(
  hubs,
  process.env.POINT_DIR || '.pulse-points',
  Number(process.env.POINT_LIMIT || 32),
)
await pointStore.restore()
const saveTimer = setInterval(() => pointStore.flush(), 15000)
const files = new Map()
for (const [path, file, type] of [
  ['/', 'web/index.html', 'text/html'],
  ['/plugin-host.html', 'dist/plugin-host.html', 'text/html'],
  ['/app.js', 'dist/app.js', 'text/javascript'],
  ['/style.css', 'web/style.css', 'text/css'],
]) {
  const raw = readFileSync(file)
  files.set(path, { raw, gzip: gzipSync(raw), type })
}

function localManager(req) {
  return (
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  )
}
async function pointPanel(req, res) {
  const reply = (status, data) => {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(data))
  }
  const query = new URLSearchParams(req.url.split('?')[1])
  const id = query.get('symbol'),
    frame = query.get('frame')
  const asset = publicAssets.get(id)
  if (!asset?.channels.includes('trade'))
    return reply(400, { error: '品种不支持点数图' })
  const token = process.env.POINT_ADMIN_TOKEN
  const access = token ? 'token' : localManager(req) ? 'local' : 'readonly'
  const state = () => ({
    ...pointStore.list(id),
    access,
    online: hubs.get(id).engine.isOnline(asset.feed),
  })
  if (req.method === 'GET') return reply(200, state())
  if (req.method !== 'DELETE' || !points(frame) || !acceptsFrame(asset, frame))
    return reply(400, { error: '点数无效' })
  const origin = req.headers.origin
  const sameOrigin =
    origin === 'http://' + req.headers.host ||
    origin === 'https://' + req.headers.host
  if (
    !sameOrigin ||
    access === 'readonly' ||
    (token && req.headers.authorization !== 'Bearer ' + token)
  )
    return reply(403, {
      error: token
        ? '管理口令不正确或请求来源无效'
        : '请在服务器本机删除，或配置 POINT_ADMIN_TOKEN',
    })
  try {
    if (!(await pointStore.remove(id, frame)))
      return reply(409, { error: '点数图正在使用或已移除，请刷新列表' })
    reply(200, state())
  } catch (error) {
    console.warn('Point delete', error.message)
    reply(500, { error: '无法删除点数快照，请检查目录权限' })
  }
}
const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] !== '/plugin-host.html')
    res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (req.url.startsWith('/points?')) return pointPanel(req, res)
  if (
    req.url === '/tq/login' ||
    req.url === '/tq/logout' ||
    req.url === '/tq/contracts'
  )
    return sessions.handle(req, res)
  if (req.url === '/config' || req.url === '/config?tq') {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    const session = sessions.get(req)
    const active = req.url === '/config?tq' && session
    return res.end(
      JSON.stringify({
        assets: Object.fromEntries(
          active ? session.gateway.engine.instruments : publicAssets,
        ),
        loggedIn: !!session,
        tq: !!active,
      }),
    )
  }
  const file = files.get(req.url.split('?')[0])
  if (!file) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader('Content-Type', file.type + '; charset=utf-8')
  res.setHeader('Vary', 'Accept-Encoding')
  if (req.headers['accept-encoding']?.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip')
    return res.end(file.gzip)
  }
  res.end(file.raw)
})
const wss = new WebSocketServer({ server, path: '/stream', maxPayload: 1024 })
wss.on('connection', (ws, req) => {
  ws.on('error', () => ws.terminate())
  ws.on('pong', () => (ws.alive = true))
  const query = new URL(req.url, 'http://localhost').searchParams
  if (query.get('symbol')?.startsWith('TQ:'))
    return sessions.join(ws, req, query.get('symbol'), query.get('frame'))
  const id = query.get('symbol'),
    frame = query.get('frame')
  const hub = hubs.get(id)
  if (!hub) return ws.close(1008)
  if (
    points(frame) &&
    acceptsFrame(publicAssets.get(id), frame) &&
    !pointStore.ensure(id, frame)
  )
    return ws.close(4429, 'Point limit reached')
  hub.join(ws, id, frame)
})
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) ws.terminate()
    else {
      ws.alive = false
      ws.ping()
    }
  }
}, 20000)
server.listen(
  Number(process.env.PORT || 3000),
  process.env.HOST || '127.0.0.1',
  () => console.log('Market server', server.address()),
)

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  clearInterval(saveTimer)
  server.close()
  for (const client of wss.clients) client.terminate()
  await pointStore.flush()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
