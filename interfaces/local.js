import { createServer } from 'node:http'
import { once } from 'node:events'
import { Failure } from '../core/access.js'

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}
async function body(req) {
  let bytes = 0
  const parts = []
  for await (const chunk of req) {
    if ((bytes += chunk.length) > 16384) throw new Failure('TOO_LARGE')
    parts.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw new Failure('BAD_BODY')
  }
}
const status = {
  UNAUTHORIZED: 401,
  REVOKED: 403,
  RATE_LIMIT: 429,
  TOO_LARGE: 413,
  BAD_BODY: 400,
}
export async function listenLocal(access, mcp) {
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      try {
        if (
          req.headers.host !==
            server.address()?.address + ':' + server.address()?.port ||
          req.headers.origin !== undefined ||
          req.headers['sec-fetch-site'] !== undefined
        )
          return send(res, 403, { ok: false, error: 'LOCAL_ONLY' })
        const c = access.authenticate(
          /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization)?.[1],
        )
        if (req.method === 'GET' && req.url === '/v1/tools')
          return send(res, 200, { ok: true, data: await access.discover(c) })
        if (req.method !== 'POST')
          return send(res, 405, { ok: false, error: 'POST_REQUIRED' })
        if (req.headers['content-type']?.split(';')[0] !== 'application/json')
          throw new Failure('BAD_BODY')
        const data = await body(req)
        if (!access.valid(c)) throw new Failure('REVOKED')
        if (mcp && req.url === '/mcp')
          return await mcp(access, c, req, res, data)
        if (req.url !== '/v1/call')
          return send(res, 404, { ok: false, error: 'NOT_FOUND' })
        const result = await access.call(c, data?.name, data?.arguments ?? {})
        send(
          res,
          result.ok ? 200 : result.error === 'FORBIDDEN' ? 403 : 400,
          result,
        )
      } catch (e) {
        if (res.headersSent || res.destroyed) return res.end()
        const code = e instanceof Failure ? e.code : 'INTERNAL_ERROR'
        send(res, status[code] ?? 500, { ok: false, error: code })
      }
    },
  )
  server.maxConnections = 24
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close() {
      const writes = access.revoke()
      server.close()
      server.closeAllConnections()
      return writes
    },
  }
}
