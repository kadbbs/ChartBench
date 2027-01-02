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

const server = http.createServer((req, res) => {
  if (req.url.split('?')[0] !== '/plugin-host.html')
    res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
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
