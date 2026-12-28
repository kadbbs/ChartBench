import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'

const server = spawn(process.execPath, ['server.js'], {
  env: {
    ...process.env,
    PORT: '0',
    HOST: '127.0.0.1',
    PYTHONPATH: resolve('test/fixtures'),
    PUBLIC_ORIGIN: '',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
})
try {
  const [started] = await once(server.stdout, 'data')
  const url = 'http://127.0.0.1:' + started.toString().match(/port: (\d+)/)[1]
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const other = await browser.newPage()
    const errors = []
    page.setDefaultTimeout(7000)
    page.on('pageerror', (e) => errors.push(e))
    await page.goto(url)
    await page.click('#tq')
    await page.screenshot({ path: '/tmp/tq-login.png' })
    await page.fill('[name=username]', 'fixture')
    await page.fill('[name=password]', 'bad')
    await page.click('#tq-form button')
    await page.waitForSelector('[role=alert]:not(:empty)')
    assert.match(await page.innerText('[role=alert]'), /验证失败/)
    await page.fill('[name=password]', 'demo-only')
    await page.click('#tq-form button')
    await page.waitForURL('**/?market=tq')
    await page.waitForSelector('#legend b')
    await page.waitForSelector('.middle')
    assert.match(await page.innerText('#pair'), /SHFE.rb/)
    assert.equal(await page.innerText('#change'), '+3.45%')
    assert.equal(await page.locator('.row').count(), 4)
    assert.equal(
      await page.evaluate(() => document.cookie.includes('pulse_tq')),
      false,
    )
    assert.equal(
      await page.evaluate(() =>
        JSON.stringify(localStorage).includes('demo-only'),
      ),
      false,
    )
    await page.screenshot({ path: '/tmp/tq-chart.png' })
    await other.goto(url)
    const config = await other.evaluate(() =>
      fetch('/config?tq').then((r) => r.json()),
    )
    assert.equal(config.tq, false)
    const code = await other.evaluate(
      () =>
        new Promise((r) => {
          const ws = new WebSocket(
            'ws://' +
              location.host +
              '/stream?symbol=TQ:FUTURES:KQ.m@SHFE.rb&frame=1H',
          )
          ws.onclose = (e) => r(e.code)
        }),
    )
    assert.equal(code, 4401)
    await page.getByText('5分', { exact: true }).click()
    await page.bringToFront()
    await page.waitForFunction(() =>
      document.querySelector('#legend').textContent.includes('5分'),
    )
    await page.click('#tq')
    await page.click('#switchFeed')
    await page.waitForURL(url + '/')
    await page.click('#tq')
    await page.click('#switchFeed')
    await page.waitForSelector('#legend b')
    await page.click('#tq')
    await page.click('#close')
    await page.click('#newContract')
    await page.fill('[name=symbols]', 'KQ.m@SHFE.cu')
    await page.click('#tq-form button')
    await page.waitForFunction(() =>
      document.querySelector('#pair')?.textContent.includes('SHFE.cu'),
    )
    await page.waitForSelector('#legend b')
    assert.equal(await page.locator('.row').count(), 5)
    await page.click('#tq')
    await page.click('#editLogin')
    await page.fill('[name=username]', 'fixture')
    await page.fill('[name=password]', 'demo-only')
    await page.fill('[name=symbols]', 'SHFE.rb2705')
    await page.click('#tq-form button')
    await page.waitForFunction(() =>
      document.querySelector('#pair')?.textContent.includes('SHFE.rb2705'),
    )
    await page.waitForSelector('#legend b')
    await page.click('#tq')
    await page.click('#logout')
    await page.waitForURL(url + '/', { timeout: 7000 })
    assert.equal(
      (await page.context().cookies()).some((c) => c.name === 'pulse_tq'),
      false,
    )
    assert.deepEqual(errors, [])
    console.log('Tianqin SDK double and browser checks passed')
  } finally {
    await browser.close()
  }
} finally {
  server.kill()
}
