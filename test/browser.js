import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  await page.addInitScript(() => {
    const Native = WebSocket
    window.WebSocket = class extends Native {
      constructor(url) {
        super(url)
        window.current = this
        this.addEventListener('message', ({ data }) => {
          const d = JSON.parse(data)
          if (d.bars) window.last = d.bars.at(-1)
          if (d.patch) window.last = d.patch.at(-1)
        })
      }
    }
  })
  await page.goto(process.env.URL || 'http://127.0.0.1:3000')
  await page.waitForSelector('#legend b')
  await page.waitForSelector('.barCountdown')
  assert.match(
    await page.innerText('.barCountdown'),
    /^(?:\d{2}:)?\d{2}:\d{2}$/,
  )
  await page.waitForSelector('.middle')
  await page.waitForSelector('#state.up')
  assert.equal(await page.locator('.row').count(), 12)
  assert.ok(
    await page.evaluate(() =>
      [...document.images].every((i) => i.naturalWidth),
    ),
  )
  await page.waitForTimeout(600)
  await page.screenshot({ path: '/tmp/pulse.png' })
  console.log(
    'synthetic burst',
    await page.evaluate(async () => {
      const intervals = []
      let lastTime,
        events = 0
      const start = performance.now()
      const bar = window.last
      await new Promise((resolve) => {
        function frame(t) {
          if (lastTime) intervals.push(t - lastTime)
          lastTime = t
          for (let j = 0; j < 20; j++) {
            current.onmessage({
              data: JSON.stringify({
                patch: [{ ...bar, close: bar.close + j * 0.01 }],
              }),
            })
            events++
          }
          if (performance.now() - start < 5000) requestAnimationFrame(frame)
          else resolve()
        }
        requestAnimationFrame(frame)
      })
      intervals.sort((a, b) => a - b)
      return {
        events,
        elapsed: performance.now() - start,
        p95FrameMs: intervals[Math.floor(intervals.length * 0.95)],
        fps: (1000 * intervals.length) / (performance.now() - start),
      }
    }),
  )
  await page.click('#trades')
  await page.waitForSelector('#detail .depth')
  await page.click('#book')
  await page.waitForSelector('.middle')
  await page.click('#kind')
  await page.click('#ind')
  await page.uncheck('#body input[name=vol]')
  await page.uncheck('#body input[name=ma7]')
  assert.doesNotMatch(await page.innerText('#legend'), /MA7/)
  assert.match(await page.innerText('#legend'), /MA25/)
  await page.click('#close')
  await page.waitForSelector('#vol', { state: 'hidden' })
  await page.locator('.row').nth(1).click()
  await page.waitForFunction(() =>
    document.querySelector('#legend').textContent.includes('ETHUSDT'),
  )
  assert.equal(await page.isVisible('#vol'), false)
  assert.doesNotMatch(await page.innerText('#legend'), /MA7/)
  await page.click('#ind')
  await page.click('.toggleIndicators')
  await page.click('#close')
  assert.equal(await page.isVisible('#macd'), false)
  await page.click('#ind')
  await page.click('.toggleIndicators')
  await page.click('#close')
  await page.waitForSelector('#macd')
  assert.match(await page.innerText('#legend'), /MA7/)
  await page.waitForFunction(
    () =>
      Number.isFinite(last.ema) &&
      Number.isFinite(last.rsi) &&
      Number.isFinite(last.atr) &&
      Number.isFinite(last.upper) &&
      Number.isFinite(last.j) &&
      Number.isFinite(last.vwap),
  )
  await page.click('#ind')
  await page.fill('input[name=ema-0]', '37')
  await page.press('input[name=ema-0]', 'Tab')
  await page.fill('.studyBar input', '复盘模板')
  await page.click('.studyBar button:text("保存")')
  await page.click('.studyBar button:text("默认")')
  await page.selectOption('.studyBar select', '复盘模板')
  await page.waitForFunction(() =>
    document.querySelector('#legend').textContent.includes('EMA (37)'),
  )
  await page.click('#close')
  await page.getByText('5分', { exact: true }).click()
  await page.waitForFunction(() =>
    document.querySelector('#legend').textContent.includes('5分'),
  )
  await page.click('[title="趋势线"]')
  const mainPane = await page.locator('#draw').boundingBox()
  await page.mouse.click(mainPane.x + 130, mainPane.y + mainPane.height * 0.42)
  await page.mouse.click(mainPane.x + 360, mainPane.y + mainPane.height * 0.75)
  await page.waitForSelector('#draw line')
  await page.click('[title="撤销"]')
  await page.waitForSelector('#draw line', { state: 'detached' })
  await page.evaluate(() => {
    window.before = current
    current.close()
  })
  await page.waitForFunction(
    () =>
      current !== before &&
      document.querySelector('#state.up') &&
      document.querySelector('#legend b'),
  )
  await page.setViewportSize({ width: 390, height: 820 })
  await page.click('#mobile')
  await page.click('#fav')
  await page.locator('.row').nth(0).click()
  await page.waitForSelector('#legend span')
  await page.waitForTimeout(500)
  await page.screenshot({ path: '/tmp/pulse-mobile.png' })
  assert.deepEqual(errors, [])
  console.log('Browser checks passed')
} finally {
  await browser.close()
}
