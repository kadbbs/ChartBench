import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  env,
  executablePath: process.env.PULSE_BINARY || undefined,
  args: process.env.PULSE_BINARY ? [] : ['dist/desktop'],
  timeout: 20000,
})
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e)
    console.error(e)
  })
  page.setDefaultTimeout(18000)
  await page.waitForSelector('#legend b')
  await page.waitForSelector('#state.up')
  await page.waitForFunction(
    () => document.querySelector('#depth button').value !== '',
  )
  await page.screenshot({ path: '/tmp/pulse-desktop.png' })
  await page.click('#depth button')
  assert.ok(await page.inputValue('#price'))
  await page.fill('#qty', '1')
  await page.selectOption('#type', 'market')
  assert.equal(await page.inputValue('#qty'), '')
  assert.equal(await page.innerText('#qtyUnit'), 'USDT')
  await page.click('#sell')
  assert.equal(await page.innerText('#qtyUnit'), 'BTC')
  await page.selectOption('#venue', 'PERP')
  await page.click('#reduce')
  assert.match(await page.innerText('#submit'), /平多/)
  await page.waitForSelector('#legend b')
  assert.equal(await page.isDisabled('#submit'), true)
  await page.click('#keys')
  assert.equal(await page.inputValue('#mode'), 'demo')
  await page.selectOption('#mode', 'live')
  assert.equal(await page.isVisible('#liveLabel'), true)
  assert.equal(
    await page.evaluate(() =>
      document.querySelector('#credentials').checkValidity(),
    ),
    false,
  )
  await page.click('#dismiss')
  // Replace requests in this test process only, before providing fictitious credentials.
  await app.evaluate(({ dialog }) => {
    const real = globalThis.fetch
    globalThis.mockOrders = []
    globalThis.fetch = async (url, options) => {
      if (!url.startsWith('https://api.bitget.com/api/v3/'))
        return real(url, options)
      if (options.headers.paptrading !== '1') throw Error('Expected demo')
      const out = (data) => Response.json({ code: '00000', data })
      if (url.includes('/market/instruments'))
        return out([
          {
            category: 'USDT-FUTURES',
            symbol: 'BTCUSDT',
            status: 'online',
            quantityPrecision: '4',
            pricePrecision: '1',
            minOrderQty: '0.0001',
          },
        ])
      if (url.includes('/unfilled-orders'))
        return out({ list: globalThis.mockOrders })
      if (url.endsWith('/place-order')) {
        const item = {
          ...JSON.parse(options.body),
          orderId: '123',
          cumExecQty: '0',
        }
        globalThis.mockOrders.push(item)
        return out(item)
      }
      if (url.endsWith('/cancel-order')) return out(globalThis.mockOrders.pop())
      throw Error('unexpected test request')
    }
    dialog.showMessageBox = async (_win, opts) => {
      globalThis.confirmation = opts
      return { response: 1 }
    }
  })
  await page.click('#keys')
  for (const name of ['key', 'secret', 'phrase'])
    await page.fill('#' + name, 'fixture')
  await page.click('#connect')
  await page.waitForSelector('#settingsDialog', { state: 'hidden' })
  await page.fill('#qty', '0.001')
  await page.click('#submit')
  await page.waitForSelector('.order button')
  const state = await app.evaluate(() => [
    globalThis.mockOrders,
    globalThis.confirmation,
  ])
  assert.equal(state[0][0].side, 'sell')
  assert.equal(state[0][0].posSide, 'long')
  assert.match(state[1].message, /模拟盘/)
  assert.equal(state[1].defaultId, 0)
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.click('#keys')
  await page.waitForFunction(
    () => document.getElementById('keys').textContent === '连接 API',
  )
  assert.deepEqual(errors, [])
  console.log('Desktop UI checks passed')
} finally {
  await app.close()
}
