import { sign } from './trading.js'

// Execution uses the account's own matching environment, independent of chart selection.
export function streams(account, symbol, task, Socket = WebSocket) {
  const host = account.mode === 'demo' ? 'wspap' : 'ws'
  const sockets = []
  const topics = symbol ? ['order'] : ['order', 'position', 'strategy-order']
  const subscribed = new Set()
  let closed = false
  const fail = () => {
    if (!closed) task.stop('交易通道异常，请核对委托')
  }
  function connect(channel, arg) {
    const ws = new Socket('wss://' + host + '.bitget.com/v3/ws/' + channel)
    sockets.push(ws)
    const subscribe = () => {
      for (const sub of channel === 'public'
        ? [arg]
        : topics.map((topic) => ({
            instType: 'UTA',
            topic,
            ...(topic === 'strategy-order' ? { symbol: 'default' } : {}),
          })))
        ws.send(JSON.stringify({ op: 'subscribe', args: [sub] }))
    }
    ws.onerror = ws.onclose = fail
    ws.onopen = () => {
      if (closed) return
      if (channel === 'public') return subscribe()
      const { key, secret, passphrase } = account.credentials
      const timestamp = String(Date.now())
      ws.send(
        JSON.stringify({
          op: 'login',
          args: [
            {
              apiKey: key,
              passphrase,
              timestamp,
              sign: sign(secret, timestamp, 'GET', '/user/verify'),
            },
          ],
        }),
      )
    }
    ws.onmessage = ({ data }) => {
      if (closed) return
      try {
        if (data === 'pong') {
          ws.waiting = false
          return
        }
        const msg = JSON.parse(data)
        if (
          msg.event === 'error' ||
          (msg.code != null && Number(msg.code) !== 0)
        )
          return fail()
        if (msg.event === 'login' && channel === 'private') return subscribe()
        const topic = msg.arg?.topic
        if (channel === 'private') {
          if (!topics.includes(topic)) return
          if (msg.event === 'subscribe') {
            subscribed.add(topic)
            if (subscribed.size === topics.length) task.ready()
          }
          for (const row of msg.data || []) task.update(row, topic)
        } else if (
          topic === arg.topic &&
          msg.arg.symbol === symbol &&
          msg.data
        ) {
          const { a, b, ts } = msg.data[0]
          task.book(b[0][0], a[0][0], Number(ts))
        }
      } catch {
        fail()
      }
    }
  }
  const heartbeat = setInterval(() => {
    for (const ws of sockets) {
      if (ws.readyState !== 1 || ws.waiting) return fail()
      ws.waiting = true
      ws.send('ping')
    }
  }, 15000)
  try {
    if (symbol)
      connect('public', {
        instType: task.category?.toLowerCase() || 'usdt-futures',
        topic: 'books1',
        symbol,
      })
    if (!task.publicOnly)
      connect('private', { instType: 'UTA', topic: 'order' })
  } catch {
    fail()
  }
  return () => {
    closed = true
    clearInterval(heartbeat)
    for (const ws of sockets) ws.close()
  }
}

// Only the quote subscription may reconnect. It has no access to order submission.
export function watchBest(account, market, publish, Socket = WebSocket) {
  let book, close, expiry, retry
  function clear() {
    clearTimeout(expiry)
    if (book) publish(null)
    book = null
  }
  function start() {
    close = streams(
      account,
      market.symbol,
      {
        publicOnly: true,
        category: market.category,
        book(bid, ask, ts) {
          const age = Date.now() - ts
          if (!(Math.abs(age) < 4000 && +bid > 0 && +ask > +bid)) return clear()
          const changed = bid !== book?.bid || ask !== book?.ask
          book = { bid, ask, ts }
          clearTimeout(expiry)
          expiry = setTimeout(clear, 4000 - Math.max(0, age))
          if (changed) publish({ bid, ask })
        },
        stop() {
          clear()
          clearTimeout(retry)
          retry = setTimeout(() => {
            close()
            start()
          }, 2500)
        },
      },
      Socket,
    )
  }
  start()
  return {
    price(target, side) {
      if (market !== target || !book || Math.abs(Date.now() - book.ts) >= 4000)
        throw Error('同向一价行情不可用，请等待盘口更新')
      return side === 'buy' ? book.bid : book.ask
    },
    close() {
      clearTimeout(retry)
      clearTimeout(expiry)
      book = null
      close()
    },
  }
}
