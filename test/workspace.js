import assert from 'node:assert/strict'
export async function checkWorkspace(app, page, errors) {
  await page.selectOption('#layout', 'quad')
  const plots = page.locator('.pane-plot')
  await page.waitForFunction(
    () => document.querySelectorAll('.pane-legend b').length === 4,
  )
  assert.deepEqual(
    await plots.evaluateAll((nodes) => nodes.map((n) => n.dataset.frame)),
    ['1H', '15m', '5m', '1m'],
  )
  await page.waitForFunction(
    () => document.querySelectorAll('.barCountdown:not([hidden])').length === 4,
  )
  const split = await page.locator('.divider.x').boundingBox()
  const before = await plots.first().boundingBox()
  await page.mouse.move(split.x + 3, split.y + 50)
  await page.mouse.down()
  await page.mouse.move(split.x + 43, split.y + 50)
  await page.mouse.up()
  assert.ok((await plots.first().boundingBox()).width > before.width + 30)
  await page.locator('.divider.x').dblclick({ position: { x: 3, y: 50 } })
  await page.mouse.move(5, 5)
  await page.screenshot({ path: '/tmp/pulse-quad.png' })
  await plots.nth(3).hover({ position: { x: 150, y: 85 } })
  await page.waitForFunction(() => {
    const times = [...document.querySelectorAll('.pane-legend')].map((n) =>
      Number(n.dataset.time),
    )
    return times.every(
      (t, i) =>
        t ===
        Math.floor(times[3] / [3600, 900, 300, 60][i]) *
          [3600, 900, 300, 60][i],
    )
  })
  await plots.nth(2).click({ position: { x: 100, y: 80 } })
  assert.equal(await page.locator('.focused').getAttribute('data-frame'), '5m')
  await page.click('#ind')
  await page.uncheck('#indBody input[name=macd]')
  await page.click('#indClose')
  assert.equal(await plots.nth(2).locator('.pane-macd').isVisible(), false)
  assert.equal(await plots.first().locator('.pane-macd').isVisible(), true)
  await page.click('#frames button[value="1H"]')
  await page.waitForSelector('.focused .pane-legend b')
  assert.match(await plots.nth(2).innerText(), /1小时/)
  await page.locator('.pane-tools:visible [title="水平线"]').click()
  await plots.nth(2).click({ position: { x: 120, y: 80 } })
  assert.equal(await page.locator('.pane-draw line').count(), 4)
  await page.locator('.pane-tools:visible [title="撤销"]').click()
  assert.equal(await page.locator('.pane-draw line').count(), 0)
  await plots.nth(2).dblclick({ position: { x: 120, y: 80 } })
  assert.equal(await page.locator('.pane-plot:visible').count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.pane-plot:visible').count(), 4)
  await page.click('#frames button[value="5m"]')
  await page.click('#ind')
  await page.check('#indBody input[name=macd]')
  await page.click('#indClose')
  const waiting = app.waitForEvent('window')
  await page.click('#monitor')
  const viewer = await waiting
  viewer.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  await viewer.waitForSelector('#legend b')
  assert.equal(
    await viewer.evaluate(() => typeof window.pulse.trade),
    'undefined',
  )
  assert.equal(await viewer.isVisible('#ticket'), false)
  await viewer.locator('.pane-tools:visible [title="水平线"]').click()
  await viewer.locator('#plot').click({ position: { x: 120, y: 100 } })
  await page.waitForFunction(
    () => document.querySelectorAll('.pane-draw line').length === 4,
  )
  await viewer.locator('[title="撤销"]').click()
  await viewer.selectOption('#symbol', 'ETHUSDT')
  await viewer.waitForFunction(() =>
    document.querySelector('#legend').textContent.includes('ETHUSDT'),
  )
  assert.equal(await page.inputValue('#symbol'), 'BTCUSDT')
  await page.selectOption('#group', 'red')
  await viewer.selectOption('#group', 'red')
  await viewer.selectOption('#symbol', 'BTCUSDT')
  await viewer.selectOption('#symbol', 'ETHUSDT')
  await page.waitForFunction(
    () => document.querySelector('#symbol').value === 'ETHUSDT',
  )
  assert.equal(
    await plots.first().getAttribute('data-symbol'),
    'BITGET:SPOT:BTCUSDT',
  )
  await page.waitForSelector('.focused .pane-legend b')
  assert.match(await page.innerText('#orderScope'), /ETHUSDT/)
  await page.click('#deskOpen')
  await page.fill('#presetName', 'Mixed')
  await page.click('#saveDesk')
  await page.click('#deskClose')
  await page.selectOption('#layout', 'one')
  assert.equal(await page.inputValue('#symbol'), 'BTCUSDT')
  await page.click('#deskOpen')
  await page.click('#presetList button:first-of-type')
  assert.equal(await page.inputValue('#layout'), 'quad')
  assert.equal(await page.inputValue('#symbol'), 'ETHUSDT')
  await page.click('#zen')
  assert.equal(await page.isVisible('#ticket'), false)
  await page.click('#zen')
  await page.selectOption('#group', 'local')
  await page.selectOption('#symbol', 'BTCUSDT')
  await viewer.selectOption('#group', 'local')
  await viewer.close()
  await page.selectOption('#layout', 'three')
  assert.equal(await page.locator('.pane-plot:visible').count(), 3)
  await page.selectOption('#layout', 'stack')
  assert.equal(await page.locator('.pane-plot:visible').count(), 2)
  await page.selectOption('#layout', 'one')
}
