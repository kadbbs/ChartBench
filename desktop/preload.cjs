const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('pulse', {
  onChart: (handler) =>
    ipcRenderer.on('chart-command', (_, key, action, args, deadline) => {
      try {
        const data =
          Date.now() < deadline
            ? handler(action, args)
            : { error: 'CHART_TIMEOUT' }
        ipcRenderer.send('chart-result', key, data)
      } catch {
        ipcRenderer.send('chart-result', key, { error: 'CHART_NOT_READY' })
      }
    }),
  monitor: () => ipcRenderer.invoke('monitor'),
  instruments: () => ipcRenderer.invoke('instruments'),
  select: (routes, revision) => ipcRenderer.invoke('market', routes, revision),
  listen: (handler) =>
    ipcRenderer.on('prices', (_event, revision, frame, payload, id) =>
      handler(revision, frame, payload, id),
    ),
  ...(location.search
    ? {}
    : {
        ai: (action, data) => ipcRenderer.invoke('ai', action, data),
        aiChanged: (handler) =>
          ipcRenderer.on('aiChanged', (_, historyOnly) => handler(historyOnly)),
        account: (handler) =>
          ipcRenderer.on('account', (_event, data) => handler(data)),
        progress: (handler) =>
          ipcRenderer.on('progress', (_event, data) => handler(data)),
        trade: (action, data) => ipcRenderer.invoke('trade', action, data),
      }),
})
