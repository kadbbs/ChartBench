import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = await mkdtemp(join(tmpdir(), 'pulse-chart-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  env,
  args: ['--user-data-dir=' + profile, 'dist/desktop'],
})
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => console.error(e.message))
  await page.waitForSelector('#legend b')
  await page.click('#aiOpen')
  await page.click('#aiToggle')
  await page.check('[value=chart]')
  await page.check('[value=capture]')
  await page.click('#aiGrant')
  await page.getByText('复制 MCP 配置', { exact: true }).click()
  await page.waitForSelector('#aiMessage:not(:empty)')
  const { url, headers } = await app.evaluate(
    async ({ clipboard }) =>
      JSON.parse(await clipboard.readText()).mcpServers.pulse,
  )
  const call = async (name, args = {}, expected) => {
    const res = await fetch(url.replace('/mcp', '/v1/call'), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'chart.' + name, arguments: args }),
    })
    const result = await res.json()
    assert.equal(result.error, expected, name + ' ' + (result.error ?? 'ok'))
    return result.data
  }
  await call('set_layout', { layout: 'quad' }, 'CHART_BUSY')
  await page
    .locator('#aiDialog')
    .screenshot({ path: '/tmp/pulse-chart-access.png' })
  await page.click('#aiClose')
  const { id, frame } = (await call('state')).panes[0]
  const target = { id, frame }
  const bars = await fetch(url.replace('/mcp', '/v1/call'), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'market.candles', arguments: target }),
  })
    .then((r) => r.json())
    .then((r) => r.data.bars)
  const price = bars.at(-1).close
  const spread =
    Math.max(...bars.map((b) => b.high)) - Math.min(...bars.map((b) => b.low))
  await page.locator('.pane-tools:visible [title="水平线"]').click()
  await page.locator('#plot').click({ position: { x: 120, y: 80 } })
  await call('draw_line', { ...target, price, label: '最新价参考' })
  await call('draw_zone', {
    ...target,
    low: price - spread * 0.22,
    high: price - spread * 0.12,
    label: '示例区域',
    color: '#33cfaa',
  })
  await call('draw_line', {
    ...target,
    from: { time: bars.at(-47).time, price: bars.at(-47).low },
    to: { time: bars.at(-2).time, price: bars.at(-2).high },
    color: '#65baff',
  })
  const mark = await call('add_marker', {
    ...target,
    time: bars.at(-25).time,
    price: bars.at(-25).high,
    label: '观察点',
  })
  await page.waitForSelector('.aiLayer:visible')
  await page.locator('#plot').screenshot({ path: '/tmp/pulse-chart-layer.png' })
  const shot = await call('screenshot')
  assert.ok(shot.png.startsWith('iVBOR') && shot.png.length > 10000)
  await writeFile(
    '/tmp/pulse-chart-capture.png',
    Buffer.from(shot.png, 'base64'),
  )
  await call('set_layer', { visible: false })
  assert.equal(await page.isVisible('.aiLayer'), false)
  await page.getByText('AI · 4 显示').click()
  await call('clear_drawings', { ...target, drawingId: mark.drawingId })
  const changed = await call('set_timeframe', { frame: '5m' })
  assert.equal(changed.panes[0].layer.drawings.length, 0)
  await call('draw_line', { ...target, price }, 'CHART_CHANGED')
  assert.equal(
    (await call('set_timeframe', { frame })).panes[0].layer.drawings.length,
    3,
  )
  await call('clear_drawings', target)
  assert.equal(await page.locator('.pane-draw line').count(), 1)
  await call('set_layout', {
    layout: 'quad',
    panes: ['1m', '5m', '15m', '1H'].map((frame) => ({ frame, id })),
  })
  const multi = await call('open', { pane: 2, id: 'BITGET:PERP:ETHUSDT' })
  assert.equal(multi.panes[0].id, id)
  assert.equal(multi.panes[1].id, 'BITGET:PERP:ETHUSDT')
  const study = await call('set_indicator', {
    pane: 2,
    key: 'ema',
    enabled: true,
    params: [21],
    width: 3,
    colors: ['#55ddff'],
  })
  assert.equal(study.panes[1].indicators.ema.params[0], 21)
  assert.equal(
    (await call('set_indicator', { pane: 2, key: 'ema', enabled: false }))
      .panes[1].indicators.ema,
    undefined,
  )
  const newWindow = app.waitForEvent('window')
  const viewer = await call('new_window')
  const other = await newWindow
  await other.waitForSelector('#legend b')
  assert.deepEqual(await call('list'), [0, viewer.window])
  await call('set_layout', { ...viewer, layout: 'stack' })
  assert.equal((await call('state', viewer)).layout, 'stack')
  assert.equal((await call('state')).layout, 'quad')
  console.log(
    'Chart operations, layers, screenshots and secondary windows passed',
  )
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}
