import { CredentialStore } from './credentials.js'
import { watchBest } from './streams.js'
import { app, BrowserWindow, ipcMain, dialog, session } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { sources } from '../market/config.js'
import { Engine } from '../market/engine.js'
import { Gateway } from '../gateway.js'
import { Protection, atr14, protectionPlan } from './protection.js'
import { Chase } from './chase.js'
import { Trading, categories, openingSize, accountLeverage } from './trading.js'

const instruments = new Map(),
  markets = new Map(),
  gateways = new Map()
for (const config of sources().filter((s) => s.venue === 'BITGET')) {
  const engine = new Engine([{ ...config, lazy: true }])
  const hub = new Gateway(engine)
  for (const [id, item] of engine.instruments) {
    instruments.set(id, item)
    markets.set(id, {
      category: categories[config.market],
      symbol: item.symbol,
    })
    gateways.set(id, hub)
  }
}

const page = pathToFileURL(path.join(__dirname, 'index.html')).href
let window, connection, task, credentials
function verify(event) {
  if (
    !window ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    event.senderFrame.url !== page
  )
    throw Error('无效窗口')
}
function closeSession() {
  task?.stop('窗口关闭')
  connection?.emit('close')
  connection = null
  trading.account?.quotes?.close()
  trading.account?.guard?.close()
  trading.account = null
}
const trading = new Trading(markets, async (message, detail) => {
  const result = await dialog.showMessageBox(window, {
    title: 'Pulse · Bitget',
    type: 'warning',
    message,
    detail,
    buttons: [
      '返回',
      message.endsWith('调整杠杆')
        ? '确认调整杠杆'
        : '确认' + (message.endsWith('撤单') ? '撤单' : '下单'),
    ],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return result.response === 1
})
ipcMain.handle('instruments', (e) => {
  verify(e)
  return [...instruments.values()]
})
ipcMain.handle('market', (e, id, frame, revision) => {
  verify(e)
  if (
    !instruments.get(id)?.frames.includes(frame) ||
    !Number.isSafeInteger(revision)
  )
    throw Error('品种或周期无效')
  connection?.emit('close')
  const stream = (connection = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    send(payload) {
      if (connection === stream && !e.sender.isDestroyed())
        e.sender.send('prices', revision, payload)
    },
  }))
  gateways.get(id).join(stream, id, frame)
})
ipcMain.handle('trade', async (e, action, data) => {
  verify(e)
  try {
    if (action === 'savedKeys') return { value: credentials.status() }
    if (action === 'forgetKeys') {
      if (trading.account || trading.busy) throw Error('请先断开账户')
      try {
        await credentials.forget(data.environment)
      } catch {
        throw Error('无法删除本机密钥，请检查文件权限')
      }
      return { value: credentials.status() }
    }
    if (action === 'watchBest') {
      const a = trading.account,
        market = markets.get(data.id)
      if (!a || a.mode !== data.mode || !market) throw Error('交易会话已结束')
      a.quotes?.close()
      a.quotes = data.enabled
        ? watchBest(a, market, (book) => {
            if (a === trading.account && !e.sender.isDestroyed())
              e.sender.send('account', { book, watch: data.watch })
          })
        : null
      return {}
    }
    if (action === 'stop') {
      task?.stop()
      return {}
    }
    if (action === 'sizeInfo') {
      const market = markets.get(data.id),
        a = trading.account
      if (!a || a.mode !== data.mode || market?.category !== categories.PERP)
        throw Error('请选择永续合约并连接账户')
      const [spec, leverage] = await Promise.all([
        a.rules(market),
        accountLeverage(a, market).catch(() => null),
      ])
      a.sizeRules ??= new Map()
      a.sizeRules.set(data.id, spec)
      return { value: { leverage } }
    }
    if (action === 'preview') {
      const market = markets.get(data.id),
        item = instruments.get(data.id)
      const state = gateways.get(data.id).engine.states.get(data.id)
      const price = data.price || String(state.quote?.price || 0)
      const spec = trading.account?.sizeRules?.get(data.id) ?? {
        pricePrecision: item.precision,
        quantityPrecision: 8,
      }
      const sized = openingSize(market, data, spec, price)
      const quantity = sized.input.qty
      if (!data.protection) return { value: { quantity, targets: [] } }
      const plan = protectionPlan(market, sized.input, spec, price, () =>
        atr14(state.groups.get(data.frame)?.series.rows),
      )
      return {
        value: {
          quantity,
          tp: plan.preset.takeProfit,
          sl: plan.preset.stopLoss,
          targets: plan.levels.map((x) => x.price),
        },
      }
    }
    if (action === 'snapshot') {
      const a = trading.account,
        market = markets.get(data.id)
      if (!a || a.mode !== data.mode || !market) throw Error('交易环境不可用')
      const [orders, detail] = await Promise.all([
        a.pending(market),
        a.guard
          .snapshot(market)
          .catch((err) => ({ warning: '持仓或保护单不可用 · ' + err.message })),
      ])
      for (const order of orders)
        order.makerTarget = a.guard.exits.has(order.clientOid)
      const audit = detail.positions ? a.guard.audit(market, detail) : undefined
      return { value: { orders, ...detail, audit } }
    }
    if (task) throw Error('请先停止当前追单')
    if (action === 'chase') {
      const account = trading.account
      const market = markets.get(data.id)
      if (!account || account.mode !== data.mode || !market || trading.busy)
        throw Error('交易环境不可用')
      task = new Chase(account, market, data, (progress) => {
        if (!e.sender.isDestroyed()) e.sender.send('progress', progress)
      })
      try {
        await task.run(
          trading.confirm,
          account.mode === 'live' ? '实盘 · 真实资金' : '模拟盘',
        )
        return {}
      } finally {
        task = null
      }
    }
    if (action === 'connect') {
      if (data.keys.mode === 'live' && data.liveConfirmed !== true)
        throw Error('请确认开启实盘')
      if (data.saved)
        data.keys = await credentials.unlock(
          data.keys.mode,
          data.keys.passphrase,
        )
    }
    const value = await trading.run(action, data)
    if (action === 'connect') {
      const account = trading.account
      account.guard = new Protection(
        account,
        (d) => {
          if (account === trading.account && !e.sender.isDestroyed())
            e.sender.send('account', d)
        },
        (id, frame) =>
          atr14(
            gateways.get(id).engine.states.get(id).groups.get(frame)?.series
              .rows,
          ),
        (plan, reason) => {
          if (task?.plan === plan) task.stop(reason)
        },
      )
      if (!data.saved && data.remember) {
        try {
          await credentials.save(account.mode, account.credentials)
        } catch {
          value.warning = '已连接，但本次密钥未能保存到本机。'
        }
      }
    }
    return { value }
  } catch (error) {
    return { error: error.message }
  }
})

app.whenReady().then(() => {
  credentials = new CredentialStore(app.getPath('userData'))
  session.defaultSession.setPermissionRequestHandler(
    (_wc, _permission, callback) => callback(false),
  )
  window = new BrowserWindow({
    width: 1500,
    height: 960,
    minWidth: 1100,
    minHeight: 750,
    backgroundColor: '#10141c',
    title: 'Pulse · Bitget',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  })
  window.setMenu(null)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  window.webContents.on('before-input-event', (event, key) => {
    if (
      key.key === 'F5' ||
      ((key.control || key.meta) && key.key.toLowerCase() === 'r')
    )
      event.preventDefault()
  })
  window.webContents.on('render-process-gone', closeSession)
  window.on('close', (event) => {
    if (task) {
      event.preventDefault()
      task.stop('窗口请求关闭，已停止追单，请核对后再退出')
    }
  })
  window.on('closed', () => {
    closeSession()
    window = null
  })
  window.loadURL(page)
})
app.on('window-all-closed', () => app.quit())
