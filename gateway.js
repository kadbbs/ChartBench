// JSON encoding and transport backpressure belong at the WebSocket boundary.
export class Gateway {
  clients = new Set()
  routes = new Map()
  pending = {}
  dirty = new Set()
  constructor(engine) {
    this.engine = engine
    engine.on('quote', (id, q) => {
      this.pending[id] = { ...this.pending[id], ...q }
      this.schedule()
    })
    engine.on('status', (key, online) =>
      this.send(this.routes.get(key), { online }),
    )
    engine.on('book', (id, book) =>
      this.send(this.routes.get(id + ':book'), { book }),
    )
    engine.on('trade', (id, _, trades) =>
      this.send(this.routes.get(id + ':trade'), { trades }),
    )
    engine.on('snapshot', (id, f, bars) => {
      const route = this.routes.get(id + ':' + f)
      if (!route) return
      route.patch.clear()
      route.snapshot = JSON.stringify({ bars })
      this.send(route, route.snapshot)
    })
    engine.on('notice', (id, f, notice) =>
      this.send(this.routes.get(id + ':' + f), { notice }),
    )
    engine.on('unavailable', (id, f) =>
      this.send(this.routes.get(id + ':' + f), {
        error: '历史行情暂不可用，正在重试',
      }),
    )
    engine.on('bar', (id, f, bar) => {
      const route = this.routes.get(id + ':' + f)
      if (!route) return
      route.snapshot = null
      route.patch.set(bar.time, bar)
      this.dirty.add(route)
      this.schedule()
    })
  }
  schedule() {
    if (this.queued) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      for (const route of this.dirty) {
        if (route.patch.size)
          this.send(route, { patch: [...route.patch.values()] })
        route.patch.clear()
      }
      this.dirty.clear()
      if (Object.keys(this.pending).length) {
        this.send(this.clients, { quotes: this.pending })
        this.pending = {}
      }
    })
  }
  send(route, data) {
    if (!route?.size) return
    const payload = typeof data === 'string' ? data : JSON.stringify(data)
    for (const ws of route) {
      if (ws.bufferedAmount > 512 * 1024) ws.terminate()
      else if (ws.readyState === 1) ws.send(payload)
    }
  }
  attach(ws, key) {
    let route = this.routes.get(key)
    if (!route) {
      route = new Set()
      route.patch = new Map()
      this.routes.set(key, route)
    }
    route.add(ws)
    return () => {
      route.delete(ws)
      if (!route.size) this.routes.delete(key)
    }
  }
  join(ws, id, frame, { barsOnly = false, details = true } = {}) {
    const e = this.engine,
      m = e.instruments.get(id)
    if (!m?.frames.includes(frame)) return ws.close(1008)
    e.activate(m.feed)
    if (!barsOnly) this.clients.add(ws)
    const detachStatus = barsOnly ? null : this.attach(ws, m.feed)
    const detachBars = this.attach(ws, id + ':' + frame)
    const release = e.retain(id, frame)
    const route = this.routes.get(id + ':' + frame)
    const online = e.isOnline(m.feed)
    if (!barsOnly)
      ws.send(
        JSON.stringify({
          quotes: e.quotes(),
          online,
          notice: e.notice(m.feed),
        }),
      )
    if (!route.snapshot) {
      const bars = e.snapshot(id, frame)
      if (bars.length) route.snapshot = JSON.stringify({ bars })
    }
    if (route.snapshot) ws.send(route.snapshot)
    const channels = m.channels
    let current, leave
    const select = (kind) => {
      if (!channels.includes(kind) || kind === current) return
      leave?.()
      current = kind
      const detach = this.attach(ws, id + ':' + kind)
      const drop = e.retain(id, kind)
      leave = () => {
        detach()
        drop()
      }
      ws.send(JSON.stringify(e.detail(id, kind)))
    }
    if (!barsOnly && details) select(channels[0])
    ws.on('message', (buf) =>
      select(buf.toString() === 'trades' ? 'trade' : buf.toString()),
    )
    ws.on('close', () => {
      this.clients.delete(ws)
      detachStatus?.()
      detachBars()
      release()
      leave?.()
    })
  }
}
