import { sign } from './trading.js'

// Execution uses the account's own matching environment, independent of chart selection.
export function streams(account, symbol, task, Socket = WebSocket) {
  const host = account.mode === 'demo' ? 'wspap' : 'ws'
  const sockets = []
  let closed = false
  const fail = () => {
    if (!closed) task.stop('交易通道异常，请核对委托')
  }
  function connect(channel, arg) {
    const ws = new Socket('wss://' + host + '.bitget.com/v3/ws/' + channel)
    sockets.push(ws)
    const subscribe = () =>
      ws.send(JSON.stringify({ op: 'subscribe', args: [arg] }))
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
        if (msg.arg?.topic !== arg.topic) return
        if (channel === 'private') {
          if (msg.event === 'subscribe') task.ready()
          for (const row of msg.data || []) task.update(row)
        } else if (msg.arg.symbol === symbol && msg.data) {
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
    connect('public', { instType: 'usdt-futures', topic: 'books1', symbol })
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
