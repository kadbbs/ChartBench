import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  page.setDefaultTimeout(18000)
  await page.goto(process.env.URL || 'http://127.0.0.1:3001')
  for (const feed of [
    'BITGET:SPOT',
    'BITGET:PERP',
    'BINANCE:SPOT',
    'BINANCE:PERP',
  ]) {
    await page.selectOption('#market', feed)
    await page.waitForSelector('#state.up')
    await page.waitForSelector('#legend b')
    await page.waitForSelector('.middle')
    assert.equal(await page.locator('.row').count(), 12)
    assert.equal(
      await page.locator('#contractInfo').isVisible(),
      feed.endsWith(':PERP'),
    )
    if (feed.endsWith(':PERP'))
      await page.waitForFunction(() =>
        document.getElementById('funding').textContent.includes('%'),
      )
    await page.click('#trades')
    await page.waitForSelector('#detail .depth')
    console.log(
      feed,
      await page.innerText('#last'),
      await page.innerText('#notice'),
    )
    await page.click('#book')
    await page.waitForSelector('.middle')
    await page.screenshot({ path: '/tmp/' + feed.replace(':', '-') + '.png' })
  }
  await page.setViewportSize({ width: 390, height: 840 })
  await page.screenshot({ path: '/tmp/markets-mobile.png' })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
