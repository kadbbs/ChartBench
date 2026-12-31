import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

// Each request has its own server. Never reuse a handler bound to another grant.
export async function serveMcp(access, client, req, res, body) {
  if (Array.isArray(body)) {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    return res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Single request required' },
      }),
    )
  }
  const server = new Server(
    { name: 'pulse', version: '0.9.2' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await access.discover(client)).map(
      ({ name, description, inputSchema, readOnly }) => ({
        name,
        description,
        inputSchema,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: name === 'chart.clear_drawings',
        },
      }),
    ),
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const result = await access.call(
      client,
      params.name,
      params.arguments ?? {},
    )
    if (params.name === 'chart.screenshot' && result.ok) {
      const { png, ...info } = result.data
      const summary = { ...result, data: info }
      return {
        content: [
          { type: 'text', text: JSON.stringify(summary) },
          { type: 'image', mimeType: 'image/png', data: png },
        ],
        structuredContent: summary,
      }
    }
    return {
      isError: !result.ok,
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
    }
  })
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.once('close', () => server.close().catch(() => {}))
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}
