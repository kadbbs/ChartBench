import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFile, stat, rename } from 'node:fs/promises'
import { z } from 'zod'

const scopesAllowed = ['market', 'account', 'review', 'chart', 'capture']
export class Failure extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

// Only server-generated metadata is recorded. Never persist headers, arguments or results.
export function auditFile(file) {
  let chain = Promise.resolve()
  return (row) => {
    chain = chain
      .catch(() => {})
      .then(async () => {
        const current = await stat(file).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        if (current?.size > 2_000_000) await rename(file, file + '.old')
        await appendFile(file, JSON.stringify(row) + '\n', { mode: 0o600 })
      })
    return chain
  }
}

export class Access extends EventEmitter {
  tools = new Map()
  clients = new Map()
  history = []
  constructor(account, audit) {
    super()
    this.account = account
    this.audit = audit
  }
  register(name, scope, description, shape, run, readOnly = true) {
    if (this.tools.has(name) || !scopesAllowed.includes(scope))
      throw Error('Invalid capability')
    const schema = z.strictObject(shape)
    const inputSchema = z.toJSONSchema(schema, {
      target: 'draft-7',
      io: 'input',
    })
    this.tools.set(name, {
      schema,
      run,
      meta: { name, scope, description, inputSchema, readOnly },
    })
  }
  async record(client, action, status) {
    const row = {
      time: Date.now(),
      client: client.id,
      label: client.label,
      action,
      status,
      scopes: client.scopes,
      mode: client.account?.mode,
    }
    try {
      await this.audit(row)
    } catch {
      throw new Failure('AUDIT_UNAVAILABLE')
    }
    this.history.unshift(row)
    this.history.length = Math.min(60, this.history.length)
    this.emit('audit', row)
  }
  async grant({ label, scopes, minutes }) {
    if (
      this.clients.size >= 8 ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 32 ||
      !Array.isArray(scopes) ||
      !scopes.length ||
      scopes.some((s) => !scopesAllowed.includes(s)) ||
      ![15, 60, 240].includes(minutes)
    )
      throw new Failure('INVALID_GRANT')
    const privateAccess = scopes.some((s) => s === 'account' || s === 'review')
    const account = privateAccess ? this.account() : null
    if (!account && privateAccess) throw new Failure('NO_ACCOUNT')
    const token = randomBytes(32).toString('hex')
    const client = {
      id: randomUUID(),
      label: label.trim(),
      scopes: [...new Set(scopes)],
      account,
      expires: Date.now() + minutes * 60000,
      busy: 0,
      requests: [],
    }
    await this.record(client, 'grant', 'issued')
    if (account && this.account() !== account) throw new Failure('REVOKED')
    this.clients.set(token, client)
    client.timer = setTimeout(
      () => this.revoke(client.id),
      minutes * 60000,
    ).unref()
    return client.id
  }
  revoke(id) {
    const writes = []
    for (const [token, c] of this.clients) {
      if (id && c.id !== id) continue
      this.clients.delete(token)
      clearTimeout(c.timer)
      writes.push(
        this.record(c, 'revoke', 'revoked').catch(() =>
          this.emit('auditFailure'),
        ),
      )
    }
    return Promise.all(writes)
  }
  accountChanged() {
    for (const c of this.clients.values())
      if (c.account && c.account !== this.account()) this.revoke(c.id)
  }
  valid(c) {
    return (
      !!c &&
      c.expires > Date.now() &&
      (!c.account || c.account === this.account()) &&
      [...this.clients.values()].includes(c)
    )
  }
  authenticate(token) {
    const c = this.clients.get(token)
    if (!this.valid(c)) throw new Failure('UNAUTHORIZED')
    const now = Date.now()
    c.requests = c.requests.filter((t) => now - t < 10000)
    if (c.requests.length >= 40) throw new Failure('RATE_LIMIT')
    c.requests.push(now)
    c.lastSeen = now
    return c
  }
  async discover(c) {
    await this.record(c, 'tools.list', 'ok')
    return this.list(c)
  }
  list(c) {
    if (!this.valid(c)) throw new Failure('REVOKED')
    return [...this.tools.values()]
      .map((t) => t.meta)
      .filter((t) => c.scopes.includes(t.scope))
  }
  async call(c, name, args) {
    const tool = this.tools.get(name)
    const active = () => this.valid(c)
    const requestId = randomUUID()
    let data, error
    try {
      if (!active() || !tool || !c.scopes.includes(tool.meta.scope))
        throw new Failure('FORBIDDEN')
      const parsed = tool.schema.safeParse(args)
      if (!parsed.success) throw new Failure('INVALID_ARGUMENTS')
      if (c.busy >= 3) throw new Failure('BUSY')
      c.busy++
      try {
        data = await tool.run(parsed.data, { account: c.account, active })
      } finally {
        c.busy--
      }
    } catch (e) {
      error = e instanceof Failure ? e.code : 'SOURCE_UNAVAILABLE'
    }
    if (!active()) error = 'REVOKED'
    await this.record(c, tool?.meta.name ?? 'unknown', error ?? 'ok')
    if (!active()) error = 'REVOKED'
    const meta = { requestId, time: Date.now(), mode: c.account?.mode }
    return error ? { ...meta, ok: false, error } : { ...meta, ok: true, data }
  }
}
