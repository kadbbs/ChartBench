import { EventEmitter } from 'node:events'
import { Series, depth, spark } from './indicators.js'

import { PointBars } from './points.js'
import { seconds, points, acceptsFrame } from './frames.js'
export { seconds }

// Each tick carries incremental base size, never a cumulative session total.
function aggregate(group, tick) {
  const span = seconds[group.frame]
  const time = Math.floor(tick.ts / (span * 1000)) * span
  const prev = group.current
  if (prev && time < prev.time) return
  const price = tick.price
  group.current =
    prev?.time === time
      ? {
          time,
          open: prev.open,
          high: Math.max(prev.high, price),
          low: Math.min(prev.low, price),
          close: price,
          volume: prev.volume + (tick.size ?? 0),
        }
      : {
          time,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: tick.size ?? 0,
        }
  return group.current
}

export class Engine extends EventEmitter {
  instruments = new Map()
  feeds = new Map()
  states = new Map()
  constructor(configs) {
    super()
    for (const config of configs) this.register(config)
  }
  dispose() {
    this.disposed = true
    for (const m of this.states.values())
      for (const g of m.groups.values()) {
        g.expired = true
        clearTimeout(g.retry)
        clearTimeout(g.expire)
      }
    this.removeAllListeners()
  }
  register({ source, venue, market, label, products, lazy = false }) {
    const key = venue + ':' + market
    if (this.feeds.has(key)) throw Error('Duplicate feed ' + key)
    const frames = source.intervals ?? Object.keys(seconds)
    if (!frames.length || frames.some((f) => !Object.hasOwn(seconds, f)))
      throw Error('Unsupported intervals')
    const feed = {
      key,
      source,
      venue,
      market,
      label,
      online: false,
      states: new Map(),
      frames,
    }
    this.feeds.set(key, feed)
    this.addProducts(key, products)
    if (!lazy) this.activate(key)
  }
  addProducts(key, products) {
    const feed = this.feeds.get(key)
    const { venue, market, source, label, frames } = feed
    for (const { symbol, base, quote, precision } of products) {
      const id = key + ':' + symbol
      if (
        this.instruments.has(id) ||
        ![venue, market, symbol, base, quote].every(
          (v) => typeof v === 'string' && /^[A-Za-z0-9@._/-]+$/.test(v),
        ) ||
        !Number.isInteger(precision) ||
        precision < 0 ||
        precision > 12
      )
        throw Error('Invalid instrument ' + id)
      const instrument = {
        id,
        symbol,
        base,
        quote,
        precision,
        label: label || key,
        feed: key,
        frames,
        channels: source.channels ?? [],
      }
      this.instruments.set(id, instrument)
      const state = {
        id,
        feed,
        symbol,
        groups: new Map(),
        trades: [],
        refs: new Map(),
      }
      this.states.set(id, state)
      feed.states.set(symbol, state)
      if (feed.control) this.startInstrument(state)
    }
  }
  startInstrument(m) {
    const { frames, control } = m.feed
    this.emit('instrument', this.instruments.get(m.id))
    this.group(m.id, frames.includes('1H') ? '1H' : frames[0], true)
    control(m.symbol, 'ticker', true)
  }
  activate(key) {
    const feed = this.feeds.get(key)
    if (feed.control) return
    const { source } = feed
    feed.control = source.connect((kind, symbol, value) =>
      this.receive(feed, kind, symbol, value),
    )
    for (const m of feed.states.values()) this.startInstrument(m)
    source
      .tickers?.([...feed.states.keys()])
      .then((items) => {
        for (const tick of items)
          this.receive(feed, 'ticker', tick.symbol, tick)
      })
      .catch((e) => console.warn(key, e.message))
  }
  group(id, frame, pinned = false) {
    const m = this.states.get(id)
    if (!acceptsFrame(this.instruments.get(id), frame))
      throw Error('Unknown instrument or frame')
    if (m.groups.has(frame)) return m.groups.get(frame)
    const g = { id, frame, m, pinned, queue: [], refs: 0, series: new Series() }

    m.groups.set(frame, g)
    if (points(frame)) {
      g.points = new PointBars(points(frame))
      g.dropTrades = this.retain(id, 'trade')
      this.updatePoints(g, m.trades, true)
    } else if (!m.feed.source.tickOnly) {
      m.feed.control(m.symbol, frame, true)
      if (m.feed.source.history) this.load(g)
    }
    return g
  }
  updatePoints(g, trades, seed = false) {
    for (const trade of [...trades].sort(
      (a, b) =>
        a.ts - b.ts ||
        String(a.id).length - String(b.id).length ||
        String(a.id).localeCompare(String(b.id)),
    )) {
      g.points.push(trade, (bar) =>
        seed ? g.series.update(bar) : this.updateLive(g, bar),
      )
    }
  }
  async load(g) {
    const { m, frame, id } = g
    const generation = (g.generation = (g.generation ?? 0) + 1)
    g.loading = true
    clearTimeout(g.retry)
    try {
      const data = await m.feed.source.history(m.symbol, frame)
      if (generation !== g.generation || g.expired) return
      if (!data.length && m.feed.source.historyNotice) {
        for (const bar of g.queue) this.updateLive(g, bar)
        this.emit('notice', id, frame, m.feed.source.historyNotice)
        return
      }
      const series = new Series()
      for (const bar of data) series.update(bar)
      for (const bar of g.queue) series.update(bar)
      g.series = series
      g.retryDelay = 1000
      this.emit(
        'snapshot',
        id,
        frame,
        series.rows.map((r) => r.out),
      )
      if (g.pinned) this.trend(g)
    } catch (e) {
      if (generation !== g.generation || g.expired) return
      console.warn(id, frame, e.message)
      g.retryDelay = Math.min(60000, (g.retryDelay || 1000) * 2)
      g.retry = setTimeout(() => this.load(g), g.retryDelay)
      this.emit('unavailable', id, frame)
    } finally {
      if (generation === g.generation) {
        g.loading = false
        g.queue = []
      }
    }
  }
  trend(g) {
    const m = g.m,
      end = g.series.rows.at(-1)?.out
    if (!end) return
    m.line = spark(g.series.rows.slice(-48).map((r) => r.out.close))
    if (m.quote) this.emit('quote', m.id, { ...m.quote, line: m.line })
  }
  update(g, bar) {
    if (g.loading) {
      if (g.queue.at(-1)?.time === bar.time) g.queue.pop()
      g.queue.push(bar)
      if (!g.series.rows.length) return
    }
    this.updateLive(g, bar)
  }
  updateLive(g, bar) {
    const prev = g.series.rows.at(-1)?.out
    const out = g.series.update(bar)
    if (!out) return
    this.emit('bar', g.id, g.frame, out)
    if (g.pinned && (prev?.time !== out.time || prev.close !== out.close))
      this.trend(g)
  }
  receive(feed, kind, symbol, value) {
    if (kind === 'online') {
      if (feed.online !== value) {
        feed.online = value
        this.emit('status', feed.key, value)
      }
      return
    }
    if (kind === 'resync') {
      for (const m of feed.states.values()) {
        m.trades = []
        for (const g of m.groups.values()) {
          if (g.points) {
            if (g.resident) continue
            g.points = new PointBars(points(g.frame))
            g.series = new Series()
            this.emit('snapshot', g.id, g.frame, [])
          } else if (feed.source.history && !feed.source.tickOnly) this.load(g)
        }
      }
      return
    }
    const m = feed.states.get(symbol)
    if (!m) return
    const { id } = m
    if (kind === 'ticker') {
      if (
        !Number.isFinite(value.ts) ||
        !Number.isFinite(value.price) ||
        value.ts < m.quote?.ts
      )
        return
      this.emit('tick', id, value)
      const prior = m.quote
      m.quote = value
      if (feed.source.tickOnly)
        for (const g of m.groups.values()) {
          const bar = aggregate(g, value)
          if (bar) this.update(g, bar)
        }
      if (
        !prior ||
        ['price', 'high', 'low', 'volume', 'change', 'mark', 'funding'].some(
          (k) => prior[k] !== value[k],
        )
      )
        this.emit(
          'quote',
          id,
          m.line && !prior ? { ...value, line: m.line } : value,
        )
    } else if (kind === 'book') {
      m.book = depth(value)
      this.emit('book', id, m.book)
    } else if (kind === 'trade') {
      for (const g of m.groups.values())
        if (g.points) this.updatePoints(g, value)
      m.trades = [...value, ...m.trades]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 24)
      this.emit('trade', id, value, m.trades)
    } else {
      const group = m.groups.get(kind)
      if (group) this.update(group, value)
    }
  }
  detail(id, kind) {
    const m = this.states.get(id)
    return kind === 'book' ? { book: m.book } : { trades: m.trades }
  }
  notice(feed) {
    return this.feeds.get(feed)?.source.historyNotice
  }
  isOnline(feed) {
    return this.feeds.get(feed)?.online ?? false
  }
  snapshot(id, frame) {
    return (
      this.states
        .get(id)
        ?.groups.get(frame)
        ?.series.rows.map((r) => r.out) ?? []
    )
  }
  quotes() {
    const result = {}
    for (const [id, m] of this.states)
      if (m.quote) result[id] = { ...m.quote, line: m.line }
    return result
  }
  // Shared upstream leases for any consumer, independent of WebSocket lifetimes.
  retain(id, kind) {
    const m = this.states.get(id)
    if (!m) throw Error('Unknown instrument')
    const isBar = acceptsFrame(this.instruments.get(id), kind)
    const g = isBar ? this.group(id, kind) : null
    if (g) {
      clearTimeout(g.expire)
      g.refs++
    } else {
      if (!this.instruments.get(id).channels.includes(kind))
        throw Error('Unsupported channel')
      const n = m.refs.get(kind) || 0
      m.refs.set(kind, n + 1)
      if (!n) m.feed.control(m.symbol, kind, true)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      if (g) {
        if (--g.refs === 0 && !g.pinned && !g.resident && !this.disposed)
          g.expire = setTimeout(() => {
            g.expired = true
            clearTimeout(g.retry)
            if (g.dropTrades) g.dropTrades()
            else if (!m.feed.source.tickOnly)
              m.feed.control(m.symbol, kind, false)
            m.groups.delete(kind)
          }, 30000).unref()
      } else {
        const n = m.refs.get(kind) - 1
        m.refs.set(kind, n)
        if (!n) {
          m.feed.control(m.symbol, kind, false)
          if (kind === 'book') m.book = null
          else m.trades = []
        }
      }
    }
  }
}
