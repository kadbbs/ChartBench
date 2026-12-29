import { app, BrowserWindow, ipcMain, dialog, session } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { sources } from '../market/config.js'
import { Engine } from '../market/engine.js'
import { Gateway } from '../gateway.js'
import { Trading, categories } from './trading.js'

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
let window, connection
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
  connection?.emit('close')
  connection = null
  trading.account = null
}
const trading = new Trading(markets, async (message, detail) => {
  const result = await dialog.showMessageBox(window, {
    title: 'Pulse · Bitget',
    type: 'warning',
    message,
    detail,
    buttons: ['返回', '确认' + (message.endsWith('撤单') ? '撤单' : '下单')],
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
    return { value: await trading.run(action, data) }
  } catch (error) {
    return { error: error.message }
  }
})

app.whenReady().then(() => {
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
  window.on('closed', () => {
    closeSession()
    window = null
  })
  window.loadURL(page)
})
app.on('window-all-closed', () => app.quit())
