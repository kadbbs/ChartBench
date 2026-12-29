const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('pulse', {
  instruments: () => ipcRenderer.invoke('instruments'),
  select: (id, frame, revision) =>
    ipcRenderer.invoke('market', id, frame, revision),
  listen: (handler) =>
    ipcRenderer.on('prices', (_event, revision, payload) =>
      handler(revision, payload),
    ),
  account: (handler) =>
    ipcRenderer.on('account', (_event, data) => handler(data)),
  progress: (handler) =>
    ipcRenderer.on('progress', (_event, data) => handler(data)),
  trade: (action, data) => ipcRenderer.invoke('trade', action, data),
})
