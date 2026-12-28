import http from 'node:http'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { WebSocketServer } from 'ws'
import { Bitget } from './market/bitget.js'
import { Hub } from './market/hub.js'

const source = new Bitget()
const assets = {
  BTCUSDT: 2,
  ETHUSDT: 2,
  SOLUSDT: 2,
  BNBUSDT: 2,
  XRPUSDT: 4,
  DOGEUSDT: 5,
  ADAUSDT: 4,
  AVAXUSDT: 3,
  LINKUSDT: 3,
  DOTUSDT: 5,
  LTCUSDT: 2,
  TRXUSDT: 5,
}
const files = new Map()
for (const [path, file, type] of [
  ['/', 'web/index.html', 'text/html'],
  ['/app.js', 'dist/app.js', 'text/javascript'],
  ['/style.css', 'web/style.css', 'text/css'],
  ['/config', null, 'application/json'],
]) {
  const raw = file
    ? readFileSync(file)
    : Buffer.from(
        JSON.stringify({
          assets,
          source: source.name,
          frames: source.intervals,
        }),
      )
  files.set(path, { raw, gzip: gzipSync(raw), type })
}
const hub = new Hub(source, assets)
const server = http.createServer((req, res) => {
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
  hub.join(ws, query.get('symbol'), query.get('frame'))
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
