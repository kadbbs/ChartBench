import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { serveMcp } from '../interfaces/mcp.js'
import { connections } from '../desktop/connections.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('MCP client can discover and execute only granted tools, isolated across clients', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pulse-mcp-'))
  let text,
    account = {
      mode: 'demo',
      call: async (method, path) => {
        assert.equal(method, 'GET')
        if (path.endsWith('/assets'))
          return { assets: [{ coin: 'USDT', balance: '42' }] }
        return { list: [] }
      },
      guard: {
        positions: async () => [
          {
            symbol: 'BTCUSDT',
            posSide: 'long',
            total: '1',
            credentials: 'hidden',
          },
        ],
      },
    }
  const id = 'BITGET:PERP:BTCUSDT'
  const hub = {
    instruments: new Map([[id, { id, frames: ['1m', '5m'] }]]),
    markets: new Map([[id, { category: 'USDT-FUTURES', symbol: 'BTCUSDT' }]]),
  }
  const service = connections({
    hub,
    charts: async (action, args) =>
      action === 'screenshot'
        ? { png: 'iVBORw0KGgo=', pane: 1 }
        : { action, args },
    account: () => account,
    file: join(dir, 'audit'),
    clipboard: { writeText: (s) => (text = s) },
    mcp: serveMcp,
    notify: () => {},
  })
  const { manage } = service
  t.after(async () => {
    await service.close()
    await rm(dir, { recursive: true, force: true })
  })
  assert.equal((await manage('state')).url, undefined)
  await manage('start')
  async function connect(scopes) {
    const state = await manage('grant', { label: 'Test', scopes, minutes: 15 })
    const grant = state.clients.at(-1)
    await manage('config', { id: grant.id })
    const { url, headers } = JSON.parse(text).mcpServers.pulse
    assert.ok(
      !JSON.stringify(state).includes(headers.Authorization.split(' ')[1]),
    )
    const client = new Client({ name: 'pulse-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers },
      }),
    )
    t.after(() => client.close())
    return client
  }
  const pub = await connect(['market'])
  const priv = await connect(['account', 'review'])
  const tools = await pub.listTools()
  assert.equal(tools.tools.length, 8)
  assert.ok(tools.tools.every((tool) => tool.annotations.readOnlyHint))
  assert.equal((await priv.listTools()).tools.length, 5)
  assert.equal(
    (await pub.callTool({ name: 'market.list' })).structuredContent.data[0].id,
    id,
  )
  assert.equal((await pub.callTool({ name: 'account.balance' })).isError, true)
  const result = await priv.callTool({ name: 'account.balance' })
  assert.equal(result.structuredContent.data.assets[0].balance, '42')
  const positions = await priv.callTool({
    name: 'account.positions',
    arguments: { id },
  })
  assert.equal(positions.structuredContent.data[0].total, '1')
  assert.ok(!JSON.stringify(positions).includes('hidden'))
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)
  const review = await priv.callTool({
    name: 'review.month',
    arguments: { id, month },
  })
  assert.equal(review.structuredContent.data.month, month)
  assert.equal((await priv.callTool({ name: 'trade.place' })).isError, true)
  account = null
  service.accountChanged()
  await assert.rejects(priv.listTools())
  assert.equal((await pub.listTools()).tools.length, 8)
  const charts = await connect(['chart'])
  const clientTools = await charts.listTools()
  assert.equal(clientTools.tools.length, 12)
  assert.equal(
    clientTools.tools.find((t) => t.name === 'chart.set_layout').annotations
      .readOnlyHint,
    false,
  )
  const invoke = (c, action, args = {}) =>
    c.callTool({ name: 'chart.' + action, arguments: args })
  assert.equal((await invoke(pub, 'state')).isError, true)
  assert.equal((await invoke(charts, 'screenshot')).isError, true)
  assert.equal(
    (
      await invoke(charts, 'set_layout', {
        layout: 'quad',
        panes: [{ id, frame: '1m' }],
      })
    ).isError,
    true,
  )
  assert.equal(
    (await invoke(charts, 'draw_zone', { id, frame: '1m', low: 80, high: 75 }))
      .isError,
    true,
  )
  assert.equal(
    (
      await invoke(charts, 'draw_line', {
        id,
        frame: '1m',
        price: 1,
        color: 'unsafe',
      })
    ).isError,
    true,
  )
  assert.equal((await invoke(charts, 'open', { id: '' })).isError, true)
  const opened = await invoke(charts, 'open', { id, frame: '5m', pane: 2 })
  assert.equal(opened.structuredContent.data.args.pane, 2)
  const capture = await connect(['capture'])
  assert.equal((await invoke(capture, 'open', { id })).isError, true)
  const shot = await invoke(capture, 'screenshot')
  assert.equal(shot.content[1].type, 'image')
  assert.equal(shot.content[1].mimeType, 'image/png')
  assert.equal(shot.structuredContent.data.png, undefined)
  await manage('stop')
  await assert.rejects(pub.listTools())
})
