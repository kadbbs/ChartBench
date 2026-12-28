import { Series, depth, spark } from './indicators.js'

export class Hub {
  groups = new Map()
  markets = new Map()
  pending = {}
  online = false
  constructor(source, assets) {
    this.source = source
    this.assets = assets
    this.subscribe = source.connect(this.receive.bind(this))
    for (const symbol of Object.keys(assets)) {
      this.markets.set(symbol, {
        clients: new Set(),
        bookClients: new Set(),
        tradeClients: new Set(),
        trades: [],
      })
      this.subscribe(symbol, 'ticker', true)
      this.group(symbol, '1H')
    }
    source
      .tickers([...this.markets.keys()])
      .then((items) => {
        for (const t of items) this.receive('ticker', t.symbol, t)
      })
      .catch((e) => console.warn('REST', e.message))
  }
  group(symbol, frame) {
    const key = symbol + '/' + frame
    if (!this.groups.has(key)) {
      const g = {
        symbol,
        frame,
        clients: new Set(),
        queue: [],
        patch: new Map(),
      }
      this.groups.set(key, g)
      this.subscribe(symbol, frame, true)
      this.load(g)
    }
    return this.groups.get(key)
  }
  async load(g) {
    g.loading = true
    clearTimeout(g.retry)
    try {
      const data = await this.source.history(g.symbol, g.frame)
      if (g.expired) return
      g.retryDelay = 1000
      const series = new Series()
      for (const bar of data) series.update(bar)
      for (const bar of g.queue) series.update(bar)
      g.series = series
      g.patch.clear()
      g.snapshot = null
      this.trend(g)
      this.schedule()
      if (g.clients.size) this.send(g.clients, this.snapshot(g))
    } catch (e) {
      console.warn(g.symbol, g.frame, e.message)
      if (g.expired) return
      g.retryDelay = Math.min(60000, (g.retryDelay || 1000) * 2)
      g.retry = setTimeout(() => this.load(g), g.retryDelay)
      this.send(
        g.clients,
        JSON.stringify({ error: '历史行情暂不可用，正在重试' }),
      )
    } finally {
      g.loading = false
      g.queue = []
    }
  }
  snapshot(g) {
    return (g.snapshot ??= JSON.stringify({
      bars: g.series.rows.map((r) => r.out),
    }))
  }
  trend(g) {
    if (g.frame !== '1H') return
    const m = this.markets.get(g.symbol)
    const end = g.series.rows.at(-1).out
    if (end.time === m.lastTime && end.close === m.lastClose) return
    m.lastTime = end.time
    m.lastClose = end.close
    m.line = spark(g.series.rows.slice(-48).map((r) => r.out.close))
    if (m.quote) this.pending[g.symbol] = { ...m.quote, line: m.line }
  }
  receive(kind, symbol, data) {
    if (kind === 'resync') {
      for (const g of this.groups.values()) if (!g.loading) this.load(g)
      return
    }
    if (kind === 'online') {
      if (data !== this.online) {
        this.online = data
        this.schedule()
        this.statusChanged = true
      }
      return
    }
    const m = this.markets.get(symbol)
    if (!m) return
    this.schedule()
    if (kind === 'ticker') {
      if (data.ts < m.quote?.ts) return
      if (
        m.quote &&
        ['price', 'volume', 'change', 'high', 'low'].every(
          (k) => m.quote[k] === data[k],
        )
      ) {
        m.quote.ts = data.ts
        return
      }
      m.quote = data
      this.pending[symbol] =
        m.line && !m.sentLine ? { ...data, line: m.line } : data
      if (m.line) m.sentLine = true
    } else if (kind === 'book') {
      if (!m.bookClients.size) return
      m.book = depth(data)
      m.dirtyBook = true
    } else if (kind === 'trade') {
      if (!m.tradeClients.size) return
      m.trades = [...data, ...m.trades].sort((a, b) => b.ts - a.ts).slice(0, 24)
      m.dirtyTrades = true
    } else {
      const g = this.groups.get(symbol + '/' + kind)
      if (!g) return
      if (g.loading) {
        if (g.queue.at(-1)?.time === data.time) g.queue.pop()
        g.queue.push(data)
      }
      const out = g.series?.update(data)
      if (out) {
        g.snapshot = null
        g.patch.set(data.time, out)
      }
    }
  }
  send(clients, payload) {
    for (const ws of clients) {
      if (ws.bufferedAmount > 512 * 1024) ws.terminate()
      else if (ws.readyState === 1) ws.send(payload)
    }
  }
  schedule() {
    if (this.queued) return
    this.queued = true
    queueMicrotask(() => this.flush())
  }
  flush() {
    this.queued = false
    for (const g of this.groups.values()) {
      if (!g.patch.size) continue
      if (g.clients.size)
        this.send(g.clients, JSON.stringify({ patch: [...g.patch.values()] }))
      this.trend(g)
      g.patch.clear()
    }
    const shared =
      this.statusChanged || Object.keys(this.pending).length
        ? JSON.stringify({ quotes: this.pending, online: this.online })
        : null
    this.statusChanged = false
    this.pending = {}
    for (const m of this.markets.values()) {
      if (shared) this.send(m.clients, shared)
      if (m.dirtyBook && m.bookClients.size)
        this.send(m.bookClients, JSON.stringify({ book: m.book }))
      if (m.dirtyTrades && m.tradeClients.size)
        this.send(m.tradeClients, JSON.stringify({ trades: m.trades }))
      m.dirtyBook = m.dirtyTrades = false
    }
  }
  join(ws, symbol, frame) {
    const m = this.markets.get(symbol)
    if (!m || !this.source.intervals.includes(frame)) return ws.close(1008)
    const g = this.group(symbol, frame)
    clearTimeout(g.expire)
    g.clients.add(ws)
    m.clients.add(ws)
    let channel
    const leave = () => {
      if (!channel) return
      const clients = m[channel + 'Clients']
      clients.delete(ws)
      if (!clients.size) {
        this.subscribe(symbol, channel, false)
        if (channel === 'book') m.book = null
        else m.trades = []
      }
    }
    const select = (next) => {
      if (next === channel) return
      leave()
      channel = next
      const clients = m[channel + 'Clients']
      if (!clients.size) this.subscribe(symbol, channel, true)
      clients.add(ws)
      ws.send(
        JSON.stringify(
          channel === 'book' ? { book: m.book } : { trades: m.trades },
        ),
      )
    }
    select('book')
    ws.on('message', (buf) => {
      if (buf.toString() === 'book') select('book')
      if (buf.toString() === 'trades') select('trade')
    })
    const quotes = {}
    for (const [s, item] of this.markets)
      if (item.quote) quotes[s] = { ...item.quote, line: item.line }
    ws.send(JSON.stringify({ quotes, online: this.online }))
    if (g.series) ws.send(this.snapshot(g))
    ws.on('close', () => {
      g.clients.delete(ws)
      if (!g.clients.size && frame !== '1H')
        g.expire = setTimeout(() => {
          this.subscribe(symbol, frame, false)
          clearTimeout(g.retry)
          g.expired = true
          this.groups.delete(symbol + '/' + frame)
        }, 30000)
      m.clients.delete(ws)
      leave()
    })
  }
}
