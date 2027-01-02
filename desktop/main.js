import { acceptsFrame } from '../market/frames.js'
import { positionZones } from './zones.js'
import { profile } from '../market/studies.js'
import { readReview } from '../core/review.js'
import { windowLayout } from './windows.js'
import { CredentialStore } from './credentials.js'
import { watchBest } from '../core/streams.js'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  dialog,
  session,
  powerMonitor,
} from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { sources } from '../market/config.js'
import { marketHub } from '../core/market.js'
import { chartBridge } from './chart-bridge.js'
import { connections } from './connections.js'
import { Protection, atr14, protectionPlan } from '../core/protection.js'
import { Chase } from '../core/chase.js'
import {
  Trading,
  categories,
  openingSize,
  accountLeverage,
  estimates,
  guardPreview,
} from '../core/trading.js'

const events = new EventEmitter()
const feeds = sources().filter((s) => s.venue === 'BITGET')
const hub = marketHub(feeds, events)
const { instruments, markets, gateways } = hub
events.on('market.quote', (id, quote) => {
  if (markets.get(id)?.category !== categories.PERP) return
  const sender = window?.webContents
  if (
    !sender ||
    sender.isDestroyed() ||
    streamsByWindow.get(sender)?.activeId !== id ||
    !(Math.abs(Date.now() - quote.ts) < 5000)
  )
    return
  const view = trading.account?.guard?.views.get(markets.get(id)?.symbol)
  if (!view?.positions.length) return
  for (const pnl of view.mark(quote.mark)) sender.send('account', { pnl })
})

let ai
ipcMain.handle('ai', async (e, action, data) => {
  verify(e)
  try {
    return await ai.manage(action, data)
  } catch {
    return { error: '操作失败，请检查服务状态、账户连接及授权设置。' }
  }
})

const page = pathToFileURL(path.join(__dirname, 'index.html')).href
let window, task, credentials, layouts
const streamsByWindow = new Map()
const monitors = new Map()
function detach(sender) {
  const old = streamsByWindow.get(sender)
  streamsByWindow.delete(sender)
  for (const stream of old || []) stream.emit('close')
}
function verifyMarket(e) {
  const slot = monitors.get(e.sender)
  if (!slot) return verify(e)
  if (
    e.senderFrame !== e.sender.mainFrame ||
    e.senderFrame.url !== page + '?monitor=' + slot
  )
    throw Error('无效窗口')
}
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
  if (window && !window.isDestroyed()) detach(window.webContents)
  trading.account?.quotes?.close()
  trading.account?.guard?.close()
  trading.account = null
  ai?.close()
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
        : message.endsWith('改价')
          ? '确认改价'
          : message.endsWith('平仓')
            ? '确认平仓'
            : message.includes('确认整仓')
              ? '确认保护'
              : '确认' + (message.endsWith('撤单') ? '撤单' : '下单'),
    ],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return result.response === 1
})
ipcMain.handle('instruments', (e) => {
  verifyMarket(e)
  return [...instruments.values()]
})
ipcMain.handle('market', (e, routes, revision) => {
  verifyMarket(e)
  if (
    !Array.isArray(routes) ||
    !routes.length ||
    routes.length > 4 ||
    routes.some(({ id, frame }) => !acceptsFrame(instruments.get(id), frame)) ||
    !Number.isSafeInteger(revision)
  )
    throw Error('品种或周期无效')
  const previous = streamsByWindow.get(e.sender)
  const streams = []
  streams.activeId = routes[0].id
  streamsByWindow.set(e.sender, streams)
  const unique = new Set()
  for (const { id, frame, studies } of routes) {
    const key = id + ':' + frame + profile(studies)
    if (unique.has(key)) continue
    unique.add(key)
    const stream = Object.assign(new EventEmitter(), {
      readyState: 1,
      bufferedAmount: 0,
      send(payload) {
        if (
          streamsByWindow.get(e.sender) === streams &&
          !e.sender.isDestroyed()
        )
          e.sender.send('prices', revision, frame, payload, id)
      },
    })
    streams.push(stream)
    gateways.get(id).join(stream, id, frame, {
      studies,
      barsOnly: streams.length > 1,
      details: !monitors.has(e.sender),
    })
  }
  for (const old of previous || []) old.emit('close')
})
ipcMain.handle('monitor', (e) => {
  verify(e)
  createMonitor()
})
function createMonitor() {
  let slot = 1
  while ([...monitors.values()].includes(slot)) slot++
  openViewer(slot)
  return slot
}
function openViewer(slot) {
  const viewer = makeWindow(slot)
  const sender = viewer.webContents
  monitors.set(sender, slot)
  viewer.on('closed', () => {
    detach(sender)
    monitors.delete(sender)
  })
  sender.on('render-process-gone', () => detach(sender))
  viewer.loadURL(page + '?monitor=' + slot)
}
let locked = false
const mutations = new Set([
  'amend',
  'quickClose',
  'setGuard',
  'place',
  'chase',
  'leverage',
  'cancel',
  'cancelProtection',
])
ipcMain.handle('trade', async (e, action, data) => {
  verify(e)
  try {
    if (action === 'lock') {
      if (trading.busy || task) throw Error('请先结束当前操作')
      locked = data.enabled === true
      return { value: locked }
    }
    if (locked && mutations.has(action)) throw Error('交易已锁定')
    if (
      mutations.has(action) &&
      data.id !== streamsByWindow.get(e.sender)?.activeId
    )
      throw Error('交易品种已变化，请重新选择')
    if (action === 'copyLevel') {
      if (!/^\d{1,18}(?:\.\d{1,18})?$/.test(data.price)) throw Error('无效价格')
      clipboard.writeText(data.price)
      return {}
    }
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
    if (action === 'guardPreview' || action === 'zonePreview') {
      const account = trading.account
      if (!account || account.mode !== data.mode) return {}
      const quote = gateways.get(data.id)?.engine.states.get(data.id)?.quote
      const zones =
        action === 'zonePreview' ? positionZones(data, data.edit) : null
      const text = data.anchor
        ? guardPreview(data, account.sizeRules?.get(data.id), quote?.price)
        : ''
      return { value: zones ? { zones, text } : text }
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
      const estimate = (tp, sl) =>
        [
          sized.notional &&
            '预估 ' +
              quantity +
              ' ' +
              item.base +
              ' · 名义价值 ' +
              sized.notional +
              ' USDT',
          estimates(price, quantity, spec, data.side, tp, sl, data.orderType),
        ]
          .filter(Boolean)
          .join(' · ')
      if (!data.protection)
        return { value: { quantity, targets: [], estimate: estimate() } }
      const plan = protectionPlan(market, sized.input, spec, price, () =>
        atr14(state.groups.get(data.frame)?.series.rows),
      )
      return {
        value: {
          quantity,
          estimate: estimate(
            plan.preset.takeProfit ||
              (plan.levels.length === 1 && plan.levels[0].share === 100
                ? plan.levels[0].price
                : null),
            plan.preset.stopLoss,
          ),
          tp: plan.preset.takeProfit,
          sl: plan.preset.stopLoss,
          targets: plan.levels.map((x) => x.price),
        },
      }
    }
    if (action === 'review') {
      const a = trading.account,
        market = markets.get(data.id)
      if (!a || a.mode !== data.mode || !market)
        throw Error('请连接对应交易账户')
      return {
        value: await readReview(
          a,
          market,
          data.month,
          () => trading.account === a,
        ),
      }
    }
    if (action === 'snapshot') {
      const a = trading.account,
        market = markets.get(data.id)
      if (!a || a.mode !== data.mode || !market) throw Error('交易环境不可用')
      const view =
        market.category === categories.PERP && data.display
          ? a.guard.view(market.symbol)
          : null
      const revision = view?.revision
      const request = view && ++view.snapshotId
      const [orders, detail] = await Promise.all([
        a.pending(market),
        a.guard
          .snapshot(market)
          .catch((err) => ({ warning: '持仓或保护单不可用 · ' + err.message })),
      ])
      for (const order of orders) {
        order.makerTarget = a.guard.exits.has(order.clientOid)
        order.protectedEntry = a.guard.entries.has(order.clientOid)
      }
      if (view) {
        if (request === view.snapshotId && detail.positions) {
          view.reconcile(detail.positions, revision)
          view.strategies = detail.strategies
        }
        detail.positions = view.positions
        detail.strategies = view.strategies
      }
      const audit = detail.positions ? a.guard.audit(market, detail) : undefined
      return {
        value: { orders, ...detail, audit, zones: positionZones(detail) },
      }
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
    if (action === 'disconnect' || action === 'connect') ai.accountChanged()
    if (action === 'connect') {
      const account = trading.account
      account.guard = new Protection(
        account,
        (d) => {
          if (account !== trading.account || e.sender.isDestroyed()) return
          if (d.detail) d.detail.zones = positionZones(d.detail)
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

function makeWindow(slot) {
  const observer = slot > 0
  const win = new BrowserWindow({
    width: observer ? 1200 : 1500,
    height: observer ? 800 : 960,
    minWidth: observer ? 820 : 1100,
    minHeight: observer ? 540 : 750,
    ...layouts.bounds(slot),
    ...(process.platform === 'linux' && {
      icon: path.join(__dirname, 'icon.png'),
    }),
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
  layouts.register(slot, win)
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  win.webContents.on('before-input-event', (event, key) => {
    if (
      key.key === 'F5' ||
      ((key.control || key.meta) && key.key.toLowerCase() === 'r')
    )
      event.preventDefault()
  })
  return win
}
app.whenReady().then(() => {
  credentials = new CredentialStore(app.getPath('userData'))
  session.defaultSession.setPermissionRequestHandler(
    (_wc, _permission, callback) => callback(false),
  )
  powerMonitor.on('resume', () => {
    task?.stop('系统恢复，请核对委托')
    for (const { source } of feeds) source.reconnect?.()
    if (trading.account)
      window?.webContents.send('account', {
        refresh: true,
        warning: '系统已恢复，请核对账户、委托和保护单。',
      })
  })
  layouts = windowLayout(app.getPath('userData'))
  window = makeWindow(0)
  const sender = window.webContents
  ai = connections({
    charts: chartBridge({
      ipcMain,
      verifyMarket,
      windows: () =>
        new Map([
          [0, sender],
          ...[...monitors].map(([contents, slot]) => [slot, contents]),
        ]),
      create: createMonitor,
      busy: () => trading.busy || !!task,
    }),
    mcp: (...args) => require('./mcp.cjs').serveMcp(...args),
    hub,
    account: () => trading.account,
    file: path.join(app.getPath('userData'), 'access.jsonl'),
    clipboard,
    notify: (historyOnly) => {
      if (!sender.isDestroyed()) sender.send('aiChanged', historyOnly)
    },
  })
  window.webContents.on('render-process-gone', closeSession)
  window.on('close', (event) => {
    if (task) {
      event.preventDefault()
      task.stop('窗口请求关闭，已停止追单，请核对后再退出')
    } else layouts.save()
  })
  window.on('closed', () => {
    detach(sender)
    closeSession()
    window = null
    for (const contents of monitors.keys())
      BrowserWindow.fromWebContents(contents)?.destroy()
  })
  window.loadURL(page)
  for (const slot of layouts.slots) openViewer(slot)
})
app.on('window-all-closed', () => app.quit())
