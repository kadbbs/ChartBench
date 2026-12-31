import { acceptsFrame } from './market/frames.js'
import { profile } from './market/studies.js'
import { Series } from './market/indicators.js'
function compute(series, { time, open, high, low, close, volume }) {
  return series.update({ time, open, high, low, close, volume })
}
function seed(key, bars) {
  const series = new Series(JSON.parse(key))
  const snapshot = bars.map((b) => compute(series, b))
  return {
    series,
    snapshot: JSON.stringify({ bars: snapshot, profile: key }),
    clients: new Set(),
  }
}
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
      this.send(route.defaults, route.snapshot)
      for (const [key, group] of route.groups) {
        const next = seed(key, bars)
        group.series = next.series
        group.snapshot = next.snapshot
        this.send(group.clients, group.snapshot)
      }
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
        if (route.patch.size) {
          const bars = [...route.patch.values()]
          this.send(route.defaults, { patch: bars })
          for (const [key, group] of route.groups) {
            const patch = bars
              .map((b) => compute(group.series, b))
              .filter(Boolean)
            group.snapshot = null
            if (patch.length) this.send(group.clients, { patch, profile: key })
          }
        }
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
      route.groups = new Map()
      route.defaults = new Set()
      this.routes.set(key, route)
    }
    route.add(ws)
    return () => {
      route.delete(ws)
      if (!route.size) this.routes.delete(key)
    }
  }
  join(ws, id, frame, { barsOnly = false, details = true, studies } = {}) {
    const e = this.engine,
      m = e.instruments.get(id)
    if (!acceptsFrame(m, frame)) return ws.close(1008)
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
    let currentProfile
    function leaveStudies() {
      route.defaults.delete(ws)
      const old = route.groups.get(currentProfile)
      if (old) {
        old.clients.delete(ws)
        if (!old.clients.size) route.groups.delete(currentProfile)
      }
    }
    function configure(params) {
      const key = profile(params)
      if (key === currentProfile) return
      leaveStudies()
      currentProfile = key
      if (key) {
        let group = route.groups.get(key)
        if (!group) {
          group = seed(key, e.snapshot(id, frame))
          route.groups.set(key, group)
        }
        group.clients.add(ws)
        if (group.series.rows.length) {
          group.snapshot ??= JSON.stringify({
            bars: group.series.rows.map((r) => r.out),
            profile: key,
          })
          ws.send(group.snapshot)
        }
        return
      }
      route.defaults.add(ws)
      if (!route.snapshot) {
        const bars = e.snapshot(id, frame)
        if (bars.length) route.snapshot = JSON.stringify({ bars })
      }
      if (route.snapshot) ws.send(route.snapshot)
    }
    configure(studies)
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
    ws.on('message', (buf) => {
      const text = buf.toString()
      if (text.startsWith('{')) {
        try {
          configure(JSON.parse(text).studies)
        } catch {}
      } else select(text === 'trades' ? 'trade' : text)
    })
    ws.on('close', () => {
      this.clients.delete(ws)
      detachStatus?.()
      leaveStudies()
      detachBars()
      release()
      leave?.()
    })
  }
}
