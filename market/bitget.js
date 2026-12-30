import WebSocket from 'ws'
const frames = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1H': '1h',
  '4H': '4h',
  '1Dutc': '1Dutc',
}
function candle([ts, o, h, l, c, v]) {
  return {
    time: +ts / 1000,
    open: +o,
    high: +h,
    low: +l,
    close: +c,
    volume: +v,
  }
}
function quote(t) {
  return {
    symbol: t.instId || t.symbol,
    price: +t.lastPr,
    high: +t.high24h,
    low: +t.low24h,
    change: +t.change24h * 100,
    volume: +t.quoteVolume,
    ts: +t.ts,
    ...(t.markPrice
      ? { mark: +t.markPrice, funding: +t.fundingRate * 100 }
      : {}),
  }
}
let nextRequest = 0
async function rest(endpoint, params, perpetual) {
  if (perpetual) params.productType = 'USDT-FUTURES'
  const start = Math.max(Date.now(), nextRequest)
  nextRequest = start + 105
  await new Promise((resolve) => setTimeout(resolve, start - Date.now()))
  const response = await fetch(
    'https://api.bitget.com/api/v2/' +
      (perpetual ? 'mix' : 'spot') +
      '/market/' +
      endpoint +
      '?' +
      new URLSearchParams(params),
    { signal: AbortSignal.timeout(8000) },
  )
  const msg = await response.json()
  if (msg.code !== '00000' || !msg.data.length)
    throw Error(msg.msg || 'Empty response')
  return msg.data
}
export class Bitget {
  name = 'Bitget'
  constructor(perpetual = false) {
    this.perpetual = perpetual
  }
  channels = ['book', 'trade']
  intervals = Object.keys(frames)
  async history(symbol, frame) {
    return (
      await rest(
        'candles',
        {
          symbol,
          granularity: this.perpetual ? frame : frames[frame],
          limit: 600,
        },
        this.perpetual,
      )
    ).map(candle)
  }
  async tickers(symbols) {
    return (await rest('tickers', {}, this.perpetual))
      .filter((t) => symbols.includes(t.symbol))
      .map(quote)
  }
  connect(emit) {
    const wanted = new Map(),
      sent = new Set()
    let socket,
      delay = 1000,
      last,
      reconnect = false
    // Rate-limit subscription changes only. Market events bypass this queue.
    let nextControl = 0,
      queued = false
    const scheduleSync = () => {
      if (queued) return
      queued = true
      const wait = nextControl - Date.now()
      if (wait > 0) setTimeout(sync, wait)
      else queueMicrotask(sync)
    }
    const sync = () => {
      queued = false
      if (socket.readyState !== 1) return
      for (const op of ['subscribe', 'unsubscribe']) {
        const keys =
          op === 'subscribe'
            ? [...wanted.keys()].filter((k) => !sent.has(k))
            : [...sent].filter((k) => !wanted.has(k))
        if (!keys.length) continue
        if (Date.now() < nextControl) {
          scheduleSync()
          return
        }
        const args = keys.slice(0, 35).map((k) => {
          const [instId, kind] = k.split('/')
          if (op === 'subscribe') sent.add(k)
          else sent.delete(k)
          return {
            instId,
            instType: this.perpetual ? 'USDT-FUTURES' : 'SPOT',
            channel: frames[kind]
              ? 'candle' + kind
              : kind === 'book'
                ? 'books5'
                : kind,
          }
        })
        socket.send(JSON.stringify({ op, args }))
        nextControl = Date.now() + 130
        if (keys.length > args.length) scheduleSync()
      }
    }
    const open = () => {
      socket = new WebSocket('wss://ws.bitget.com/v2/ws/public', {
        handshakeTimeout: 9000,
      })
      socket.on('error', (e) => console.warn(e.message))
      socket.on('open', () => {
        last = Date.now()
        sent.clear()
        sync()
        if (reconnect) emit('resync')
        reconnect = true
      })
      socket.on('close', () => {
        emit('online', null, false)
        setTimeout(open, delay)
        delay = Math.min(delay * 2, 30000)
      })
      socket.on('message', (buf) => {
        last = Date.now()
        if (buf.toString() === 'pong') return
        try {
          const { arg, data, event, msg } = JSON.parse(buf)
          if (event === 'error') {
            console.warn(msg)
            socket.terminate()
            return
          }
          if (!data?.length) return
          delay = 1000
          emit('online', null, true)
          const { instId: s, channel: c } = arg
          if (c === 'ticker') emit(c, s, quote(data[0]))
          else if (c === 'books5') emit('book', s, data[0])
          else if (c === 'trade')
            emit(
              c,
              s,
              data.map((t) => ({
                ts: +t.ts,
                ...(t.markPrice
                  ? { mark: +t.markPrice, funding: +t.fundingRate * 100 }
                  : {}),
                price: +t.price,
                size: +t.size,
                buy: t.side === 'buy',
                id: t.tradeId,
              })),
            )
          else if (c.startsWith('candle'))
            for (const bar of data) emit(c.slice(6), s, candle(bar))
        } catch (e) {
          console.warn(e.message)
        }
      })
    }
    this.reconnect = () => {
      if (socket.readyState < 2) socket.terminate()
    }
    open()
    setInterval(() => {
      if (socket.readyState !== 1) return
      if (Date.now() - last > 35000) socket.terminate()
      else socket.send('ping')
    }, 15000)
    return (symbol, kind, enabled) => {
      scheduleSync()
      const key = symbol + '/' + kind
      if (enabled) wanted.set(key, true)
      else wanted.delete(key)
    }
  }
}
