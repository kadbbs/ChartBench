import { randomUUID } from 'node:crypto'
import { Failure } from '../core/access.js'

// The renderer only receives named, schema-checked chart operations. It never sees a grant.
export function chartBridge({ ipcMain, verifyMarket, windows, create, busy }) {
  const pending = new Map()
  ipcMain.on('chart-result', (event, key, response) => {
    const task = pending.get(key)
    if (!task || task.sender !== event.sender) return
    try {
      verifyMarket(event)
    } catch {
      return
    }
    task.finish(response)
  })
  return async (action, args, active) => {
    const targets = windows()
    if (action === 'list') return [...targets.keys()]
    if (action === 'new_window') {
      if (targets.size >= 9) throw new Failure('WINDOW_LIMIT')
      return { window: create() }
    }
    const slot = args.window ?? 0
    const sender = targets.get(slot)
    if (!sender || sender.isDestroyed()) throw new Failure('WINDOW_NOT_FOUND')
    if (!slot && busy() && !['state', 'screenshot'].includes(action))
      throw new Failure('CHART_BUSY')
    if ([...pending.values()].some((t) => t.sender === sender))
      throw new Failure('CHART_BUSY')
    if (sender.isLoadingMainFrame()) throw new Failure('CHART_NOT_READY')
    return new Promise((resolve, reject) => {
      const key = randomUUID()
      const timer = setTimeout(() => finish({ error: 'CHART_TIMEOUT' }), 5000)
      function finish(result) {
        clearTimeout(timer)
        pending.delete(key)
        if (!active()) return reject(new Failure('REVOKED'))
        if (result.error) return reject(new Failure(result.error))
        resolve(result.data)
      }
      pending.set(key, { sender, finish })
      try {
        sender.send('chart-command', key, action, args, Date.now() + 4500)
      } catch {
        finish({ error: 'CHART_NOT_READY' })
      }
    })
  }
}
