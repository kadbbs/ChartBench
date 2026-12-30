import { _electron as electron } from 'playwright'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const profile = await mkdtemp(join(tmpdir(), 'pulse-bench-'))
const app = await electron.launch({
  args: ['--user-data-dir=' + profile, 'dist/desktop'],
})
try {
  const main = await app.firstWindow()
  const pages = [main]
  const metrics = () =>
    app.evaluate(({ app }) =>
      app.getAppMetrics().reduce(
        (s, p) => ({
          rssMiB: s.rssMiB + p.memory.workingSetSize / 1024,
          cpu: s.cpu + p.cpu.percentCPUUsage,
        }),
        { rssMiB: 0, cpu: 0 },
      ),
    )
  const errors = []
  for (let i = 0; i < 4; i++) {
    if (i) {
      const next = app.waitForEvent('window')
      await main.click('#monitor')
      pages.push(await next)
    }
    const page = pages[i]
    page.on('pageerror', (e) => {
      console.error(e)
      errors.push(e.message)
    })
    await page.waitForSelector('body:not([inert]) #symbol option', {
      state: 'attached',
    })
    await page.selectOption('#layout', 'quad')
    await page.waitForFunction(
      () => document.querySelectorAll('.pane-legend b').length === 4,
    )
    if (process.env.ALL_STUDIES === '1') {
      for (const pane of await page.locator('.pane-plot').all()) {
        await pane.click({ position: { x: 80, y: 48 } })
        await page.click('#ind')
        await page.click('.toggleIndicators')
        await page.click('.toggleIndicators')
        await page.click('#indClose')
      }
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.pane-plot')].every(
          (p) =>
            /EMA \(20\) [0-9]/.test(
              p.querySelector('.pane-legend').textContent,
            ) &&
            /ATR \(14\)\s+[0-9]/.test(
              p.querySelector('.study-atr')?.textContent,
            ),
        ),
      )
    }
    if (i % 2 === 0) continue
    await metrics()
    const results = await Promise.all(
      pages.map((page) =>
        page.evaluate(async () => {
          const frames = [],
            latency = []
          const start = performance.now()
          let last = start
          const observer = new MutationObserver(() => {
            const now = performance.now()
            requestAnimationFrame(() => latency.push(performance.now() - now))
          })
          document
            .querySelectorAll('.pane-legend')
            .forEach((el) => observer.observe(el, { childList: true }))
          await new Promise((resolve) => {
            function step() {
              const now = performance.now()
              frames.push(now - last)
              last = now
              if (now - start < 5000) requestAnimationFrame(step)
              else resolve()
            }
            requestAnimationFrame(step)
          })
          observer.disconnect()
          const p95 = (list) =>
            list.sort((a, b) => a - b)[Math.floor(list.length * 0.95)]
          return {
            fps: (frames.length * 1000) / (last - start),
            frameP95: p95(frames),
            legendToFrameP95: p95(latency),
            updates: latency.length,
          }
        }),
      ),
    )
    console.log(
      JSON.stringify({
        charts: pages.length * 4,
        ...(await metrics()),
        results,
      }),
    )
  }
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'))
  await main.waitForSelector('#state.down')
  await main.waitForSelector('#state.up')
  assert.deepEqual(errors, [])
  console.log('Resume/reconnect passed')
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}
