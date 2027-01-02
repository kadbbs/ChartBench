import { listenLocal } from '../interfaces/local.js'
import { Access, auditFile } from '../core/access.js'
import { registerCharts } from '../core/charts.js'
import { registerReads } from '../core/reads.js'

// Only the verified desktop window can manage grants. No credential goes to its renderer.
export function connections({
  hub,
  account,
  file,
  clipboard,
  mcp,
  notify,
  charts,
}) {
  const access = new Access(account, auditFile(file))
  registerReads(access, hub)
  if (charts) registerCharts(access, hub, charts)
  let service,
    working = false,
    auditError = false
  access.on('auditFailure', () => {
    auditError = true
    notify()
  })
  access.on('audit', (row) =>
    notify(row.action !== 'grant' && row.action !== 'revoke'),
  )
  function state() {
    access.accountChanged()
    return {
      url: service?.url,
      mode: account()?.mode,
      auditError,
      clients: [...access.clients.values()].map(
        ({ id, label, scopes, expires, lastSeen, account }) => ({
          id,
          label,
          scopes,
          expires,
          lastSeen,
          mode: account?.mode,
        }),
      ),
      history: access.history,
    }
  }
  async function manage(action, data) {
    if (action === 'state') return state()
    if (working) throw Error('BUSY')
    working = true
    try {
      if (action === 'start') {
        service ??= await listenLocal(access, mcp)
      } else if (action === 'stop') {
        await service?.close()
        service = null
      } else if (action === 'grant' && service) {
        await access.grant(data)
      } else if (service && data?.id) {
        const entry = [...access.clients].find(
          ([, client]) => client.id === data.id,
        )
        if (!entry || !access.valid(entry[1])) throw Error('REVOKED')
        if (action === 'revoke') await access.revoke(data.id)
        else if (action === 'config')
          await clipboard.writeText(
            JSON.stringify(
              {
                mcpServers: {
                  pulse: {
                    type: 'http',
                    url: service.url + '/mcp',
                    headers: { Authorization: 'Bearer ' + entry[0] },
                  },
                },
              },
              null,
              2,
            ),
          )
        else if (action === 'copy') await clipboard.writeText(entry[0])
        else throw Error('INVALID_ACTION')
      } else throw Error('DISABLED')
      return state()
    } finally {
      working = false
    }
  }
  return {
    manage,
    accountChanged: () => {
      access.accountChanged()
      notify()
    },
    close: () => service?.close(),
  }
}
