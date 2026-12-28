import WebSocket from 'ws'

const frames = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1H': '1h',
  '4H': '4h',
  '1Dutc': '1d',
}
const intervals = Object.fromEntries(
  Object.entries(frames).map(([k, v]) => [v, k]),
)
function candle([t, o, h, l, c, v]) {
  return {
    time: Math.floor(t / 1000),
    open: +o,
    high: +h,
    low: +l,
    close: +c,
    volume: +v,
  }
}

export function decodeBinance({ stream, data: d }) {
  if (!stream || !d) return
  const s = stream.split('@')[0].toUpperCase()
  if (stream.includes('@depth5'))
    return ['book', s, { asks: d.asks ?? d.a, bids: d.bids ?? d.b }]
  switch (d.e) {
    case '24hrTicker':
      return [
        'ticker',
        s,
        {
          symbol: s,
          price: +d.c,
          high: +d.h,
          low: +d.l,
          volume: +d.q,
          change: +d.P,
          ts: d.E,
        },
      ]
    case 'aggTrade':
      return [
        'trade',
        s,
        [{ ts: d.T, price: +d.p, size: +d.q, buy: !d.m, id: String(d.a) }],
      ]
    case 'kline': {
      const k = d.k
      return [intervals[k.i], s, candle([k.t, k.o, k.h, k.l, k.c, k.v])]
    }
    case 'markPriceUpdate':
      return ['mark', s, { mark: +d.p, funding: +d.r * 100 }]
  }
}

// Combined streams identify the symbol even for spot depth snapshots.
function streamSocket(url, receive, disconnect) {
  const wanted = new Set(),
    sent = new Set()
  let ws,
    scheduled,
    heartbeat,
    reconnecting = false,
    retry = 1000,
    seq = 0,
    next = 0
  function schedule() {
    if (!scheduled) scheduled = setTimeout(sync, Math.max(0, next - Date.now()))
  }
  function sync() {
    scheduled = null
    if (ws?.readyState !== WebSocket.OPEN) return
    const add = [...wanted].filter((k) => !sent.has(k))
    const params = add.length ? add : [...sent].filter((k) => !wanted.has(k))
    if (!params.length) return
    ws.send(
      JSON.stringify({
        method: add.length ? 'SUBSCRIBE' : 'UNSUBSCRIBE',
        params,
        id: ++seq,
      }),
    )
    for (const key of params)
      if (add.length) sent.add(key)
      else sent.delete(key)
    next = Date.now() + 300
    if (add.length && [...sent].some((k) => !wanted.has(k))) schedule()
  }
  function open() {
    ws = new WebSocket(url, { handshakeTimeout: 10000 })
    let alive = true
    ws.on('open', () => {
      sent.clear()
      schedule()
      heartbeat = setInterval(() => {
        if (!alive) return ws.terminate()
        alive = false
        ws.ping()
      }, 25000)
    })
    ws.on('pong', () => {
      alive = true
    })
    ws.on('message', (raw) => {
      alive = true
      try {
        const msg = JSON.parse(raw)
        if (msg.code !== undefined) {
          console.warn('Binance subscription', msg.msg)
          ws.terminate()
          return
        }
        const event = decodeBinance(msg)
        if (!event) return
        retry = 1000
        receive(...event)
      } catch (err) {
        console.warn('Binance stream', err.message)
      }
    })
    ws.on('error', (e) => console.warn('Binance', e.message))
    ws.on('close', () => {
      clearInterval(heartbeat)
      disconnect()
      ws = null
      if (wanted.size) {
        reconnecting = true
        setTimeout(() => {
          reconnecting = false
          if (wanted.size) open()
        }, retry)
        retry = Math.min(30000, retry * 2)
      }
    })
  }
  return (name, enabled) => {
    if (enabled) wanted.add(name)
    else wanted.delete(name)
    if (!ws && !reconnecting && wanted.size) open()
    else schedule()
  }
}
export class Binance {
  channels = ['book', 'trade']
  intervals = Object.keys(frames)
  constructor(perpetual = false) {
    this.perpetual = perpetual
  }
  async history(symbol, frame) {
    // Probe once before warming the rest of a market.
    if (!this.checked) {
      if (this.probe) await this.probe.catch(() => {})
      else {
        this.probe = this.fetchHistory(symbol, frame)
        try {
          return await this.probe
        } finally {
          this.checked = true
          this.probe = null
        }
      }
    }
    if (this.restricted) return []
    return this.fetchHistory(symbol, frame)
  }
  async fetchHistory(symbol, frame) {
    const base = this.perpetual
      ? 'https://fapi.binance.com/fapi/v1'
      : 'https://data-api.binance.vision/api/v3'
    const url =
      base +
      '/klines?' +
      new URLSearchParams({ symbol, interval: frames[frame], limit: 600 })
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) })
    if (r.status === 451) {
      this.restricted = true
      this.historyNotice =
        'Binance 历史行情受地区限制 (451)，仅显示连接后收到的 K 线'
      return []
    }
    if (!r.ok) throw Error('Binance history HTTP ' + r.status)
    const data = await r.json()
    if (!data.length) throw Error('Empty Binance history')
    return data.map(candle)
  }
  connect(emit) {
    let connected = false,
      reconnect = false
    const quotes = new Map(),
      marks = new Map()
    const market = streamSocket(
      this.perpetual
        ? 'wss://fstream.binance.com/market/stream'
        : 'wss://data-stream.binance.vision/stream',
      (kind, s, data) => {
        if (!connected) {
          connected = true
          emit('online', null, true)
          if (reconnect && !this.restricted) emit('resync')
        }
        if (kind === 'mark' || kind === 'ticker') {
          if (kind === 'mark') marks.set(s, data)
          else quotes.set(s, data)
          if (quotes.has(s))
            emit('ticker', s, { ...quotes.get(s), ...marks.get(s) })
        } else emit(kind, s, data)
      },
      () => {
        reconnect = connected || reconnect
        connected = false
        emit('online', null, false)
      },
    )
    const books = new Set()
    const clearBooks = () => {
      for (const symbol of books) emit('book', symbol, { asks: [], bids: [] })
    }
    const depth = this.perpetual
      ? streamSocket(
          'wss://fstream.binance.com/public/stream',
          emit,
          clearBooks,
        )
      : market
    return (symbol, kind, enabled) => {
      const prefix = symbol.toLowerCase() + '@'
      if (kind === 'book') {
        if (enabled) books.add(symbol)
        else books.delete(symbol)
        return depth(prefix + 'depth5@100ms', enabled)
      }
      if (this.perpetual && kind === 'ticker')
        market(prefix + 'markPrice@1s', enabled)
      market(
        prefix +
          (kind === 'trade'
            ? 'aggTrade'
            : kind === 'ticker'
              ? 'ticker'
              : 'kline_' + frames[kind]),
        enabled,
      )
    }
  }
}
