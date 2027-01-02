import { chromium } from 'playwright'
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { PointBars } from '../market/points.js'
import { Series } from '../market/indicators.js'
await import('../scripts/build-web.js')
const asset = {
  id: 'LOCAL:TEST:BTC',
  feed: 'LOCAL:TEST',
  symbol: 'BTC',
  base: 'BTC',
  quote: 'USD',
  precision: 2,
  label: 'Fixture',
  frames: ['1H'],
  channels: ['trade'],
}
const series = new Series()
const bars = Array.from({ length: 100 }, (_, i) =>
  series.update({
    time: 1700000000 + i * 3600,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 10,
  }),
)
const files = {
  '/': 'web/index.html',
  '/app.js': 'dist/app.js',
  '/style.css': 'web/style.css',
  '/plugin-host.html': 'dist/plugin-host.html',
}
const server = http.createServer(async (req, res) => {
  if (req.url === '/config') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ assets: { [asset.id]: asset } }))
  }
  const file = files[req.url]
  if (!file) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader(
    'Content-Type',
    file.endsWith('.html')
      ? 'text/html'
      : file.endsWith('.css')
        ? 'text/css'
        : 'text/javascript',
  )
  res.end(await readFile(file))
})
const ws = new WebSocketServer({ server })
const points = new PointBars(50)
const pointRows = new Map()
const pointSeries = new Series()
for (const [ts, price] of [
  [1700000000000, 1000],
  [1700000000123, 1120],
]) {
  points.push({ ts, price }, (bar) =>
    pointRows.set(bar.time, pointSeries.update(bar)),
  )
}
const pointBars = [...pointRows.values()]
async function selectPoints(page) {
  await page.click('#pointFrame')
  await page.getByLabel('每根点数').fill('50')
  await page.click('.pointSettings button[type=submit]')
}
let pointClient
ws.on('connection', (client, req) => {
  if (
    new URL(req.url, 'http://localhost').searchParams.get('frame') === 'P50'
  ) {
    pointClient = client
    client.send(JSON.stringify({ online: true, bars: pointBars }))
    return
  }
  client.send(
    JSON.stringify({
      online: true,
      bars,
      quotes: { [asset.id]: { price: 200, change: 1 } },
    }),
  )
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH,
})
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.waitForSelector('#legend b')
  await page.evaluate(() => {
    window.pluginReplies = []
    addEventListener('message', (e) => {
      if (e.data?.points || e.data?.error) window.pluginReplies.push(e.data)
    })
  })
  await page.click('#ind')
  await page.getByText('自定义 JavaScript', { exact: true }).click()
  await page.getByText('＋ 新建', { exact: true }).click()
  await page.locator('.pluginEditor input[type=checkbox]').check()
  await page.getByText('保存并应用 · Ctrl/⌘ Enter', { exact: true }).click()
  await page.waitForFunction(() =>
    window.pluginReplies.some((x) => x.points?.length === 100),
  )
  assert.equal(await page.locator('.pluginStatus').textContent(), '')
  const value = await page.evaluate(
    () => window.pluginReplies.at(-1).points.at(-1).values.dif,
  )
  assert.ok(value > 0)
  for (const client of ws.clients)
    client.send(JSON.stringify({ patch: [{ ...bars.at(-1), close: 201 }] }))
  await page.waitForFunction(() => window.pluginReplies.at(-1)?.full === false)
  const patch = await page.evaluate(() => window.pluginReplies.at(-1).points)
  assert.equal(patch.length, 1)
  assert.ok(Math.abs(patch[0].values.dif - value - (2 / 13 - 2 / 27)) < 1e-8)
  await page.screenshot({ path: '/tmp/pulse-plugin-editor.png' })
  // Reconfigure overlay and the output style, preserving built-in pane geometry.
  await page.getByLabel('指标位置').selectOption('overlay')
  await page.getByLabel('fast', { exact: true }).fill('26')
  await page.getByText('保存并应用 · Ctrl/⌘ Enter', { exact: true }).click()
  await page.waitForFunction(() => window.pluginReplies.length >= 3)
  assert.equal(
    await page.evaluate(
      () => window.pluginReplies.at(-1).points.at(-1).values.dif,
    ),
    0,
  )
  await page
    .getByLabel('JavaScript 指标代码')
    .fill('return {calculate(){while(true){} }}')
  await page.getByText('保存并应用 · Ctrl/⌘ Enter', { exact: true }).click()
  await page.waitForFunction(() =>
    document.querySelector('.pluginStatus').textContent.includes('停止'),
  )
  assert.ok(await page.locator('#close').isEnabled())
  await page
    .getByLabel('JavaScript 指标代码')
    .fill(
      'return {calculate({bar}){return {dif:bar.close, signal:null,histogram:0}}}',
    )
  await page.getByText('保存并应用 · Ctrl/⌘ Enter', { exact: true }).click()
  await page.waitForFunction(
    () => window.pluginReplies.at(-1)?.points?.at(-1)?.values.dif === 201,
  )
  assert.equal(await page.locator('.pluginStatus').textContent(), '')
  await page
    .locator('.pluginCode')
    .fill(
      'return {calculate({bar,state}){state.n=(state.n??0)+1;return {dif:bar.close,signal:state.n,histogram:null}}}',
    )
  await page.click('.pluginApply')
  await page.click('#close')
  await selectPoints(page)
  await page.waitForFunction(
    () => window.pluginReplies.at(-1)?.points?.at(-1)?.values.dif === 1120,
  )
  assert.equal(
    await page.evaluate(
      () => window.pluginReplies.at(-1).points.at(-1).values.signal,
    ),
    3,
  )
  pointClient.send(JSON.stringify({ bars: [] }))
  await page.getByText('等待实时成交…', { exact: true }).waitFor()
  pointClient.send(
    JSON.stringify({
      patch: [{ ...pointBars[0], time: 1700000002, close: 1020 }],
    }),
  )
  await page.waitForFunction(
    () => window.pluginReplies.at(-1)?.points?.at(-1)?.values.dif === 1020,
  )
  assert.equal(
    await page.evaluate(
      () => window.pluginReplies.at(-1).points.at(-1).values.signal,
    ),
    1,
  )

  await page.reload()
  await page.waitForSelector('#legend b')
  await page.waitForFunction(
    () => document.querySelectorAll('iframe').length === 1,
  )
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.pluginStatus').textContent(), '')
  assert.deepEqual(errors, [])
  await import('../desktop/build.js')
  // Load the shipped desktop page and its actual CSP with a local IPC fixture.
  const local = await browser.newPage()
  local.on('pageerror', (e) => errors.push(e.message))
  local.setDefaultTimeout(6000)
  await local.addInitScript(
    ({ bars, asset, pointBars }) => {
      if (window !== top) return
      let listener
      window.pulse = {
        aiChanged() {},
        onChart() {},
        instruments: async () => [
          {
            ...asset,
            feed: 'BITGET:SPOT',
            symbol: 'BTCUSDT',
            id: 'BITGET:SPOT:BTCUSDT',
            frames: ['1H', '5m'],
          },
        ],
        listen(fn) {
          listener = fn
        },
        async select(routes, rev) {
          for (const { id, frame } of routes)
            listener(
              rev,
              frame,
              JSON.stringify({
                bars:
                  frame === 'P50'
                    ? pointBars
                    : frame === '5m'
                      ? bars.slice(-1)
                      : bars,
                online: true,
              }),
              id,
            )
        },
      }
    },
    { bars, asset, pointBars },
  )
  await local.goto(pathToFileURL(resolve('dist/desktop/index.html')).href)
  await local.waitForSelector('#legend b')
  await local.click('#ind')
  await local.click('.pluginTabs button:last-child')
  await local.getByText('＋ 新建', { exact: true }).click()
  await local.locator('.pluginEditor input[type=checkbox]').check()
  await local
    .locator('.pluginCode')
    .fill(
      'return {calculate({history}){return {dif:history.length,signal:typeof pulse==="undefined"?0:1,histogram:typeof process==="undefined"?0:1}}}',
    )
  await local.click('.pluginApply')
  await local
    .getByText('dif 100 · signal 0 · histogram 0', { exact: true })
    .waitFor()
  await local.click('#indClose')
  await local.click('#frames [value="5m"]')
  await local.click('#ind')
  await local.click('.pluginTabs button:last-child')
  await local
    .getByText('dif 1 · signal 0 · histogram 0', { exact: true })
    .waitFor()
  await local.click('#indClose')
  await selectPoints(local)
  await local.click('#ind')
  await local.click('.pluginTabs button:last-child')
  await local
    .getByText('dif 3 · signal 0 · histogram 0', { exact: true })
    .waitFor()
  await local.close()
  assert.deepEqual(errors, [])
  console.log(
    'Plugin browser: calculation, styles, timeout, recovery, persistence and desktop file sandbox passed',
  )
} finally {
  await browser.close()
  for (const c of ws.clients) c.terminate()
  ws.close()
  server.close()
}
