import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await import('../scripts/build-web.js')
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
})
const dir = await mkdtemp(join(tmpdir(), 'pulse-panel-'))
const server = spawn(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    `
  import {Bitget} from './market/bitget.js'
  Bitget.prototype.tickers=async()=>[]
  Bitget.prototype.history=async()=>[]
  Bitget.prototype.connect=function(emit){
    emit('online',null,true)
    return (symbol,k,on)=>{
      if(k==='trade'&&on)queueMicrotask(()=>emit('trade',symbol,[
        {ts:1700000000000,price:70000,size:1,id:'1'},
        {ts:1700000000100,price:70500,size:1,id:'2'}
      ]))
    }
  }
  await import('./server.js')
`,
  ],
  {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      POINT_DIR: dir,
      POINT_LIMIT: '2',
      POINT_ADMIN_TOKEN: 'fixture',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  },
)
try {
  const [start] = await once(server.stdout, 'data')
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.goto(
    'http://127.0.0.1:' + start.toString().match(/port: (\d+)/)[1],
  )
  const open = () => page.click('#pointFrame')
  const row = (n) => page.locator('.pmRow').filter({ hasText: n + ' 点' })
  async function add(n) {
    await open()
    await page.getByLabel('每根点数').fill(String(n))
    await page.click('.pmAdd button')
    await page.waitForFunction(
      (n) => document.querySelector('#legend').textContent.includes(n + '点'),
      n,
    )
  }
  await add(50)
  await add(310)
  await open()
  await page.getByText('全站常驻 2 / 2').waitFor()
  await page
    .locator('.pointManager')
    .screenshot({ path: '/tmp/pulse-point-panel.png' })
  assert.match(await row(310).innerText(), /2 根/)
  assert.match(await row(50).innerText(), /11 根/)
  assert.ok(await row(310).getByText('删除').isDisabled())
  await page.getByLabel('每根点数').fill('210')
  assert.ok(await page.locator('.pmAdd button').isDisabled())
  await row(50).getByText('切换').click()
  await page.waitForSelector('#legend b')
  await open()
  await row(310).getByText('删除').click()
  await page.getByLabel('管理口令').fill('wrong')
  await page.getByText('确认删除').click()
  await page.getByText(/管理口令不正确/).waitFor()
  await page.getByLabel('管理口令').fill('fixture')
  await page.getByText('确认删除').click()
  await page.getByText('全站常驻 1 / 2').waitFor()
  assert.equal(await row(310).count(), 0)
  await page.setViewportSize({ width: 375, height: 720 })
  await page.getByLabel('每根点数').fill('210')
  await page.click('.pmAdd button')
  await page.waitForFunction(() =>
    document.querySelector('#legend').textContent.includes('210点'),
  )
  await open()
  await page.getByText('全站常驻 2 / 2').waitFor()
  await page
    .locator('.pointManager')
    .screenshot({ path: '/tmp/pulse-point-small.png' })
  assert.ok(
    await page
      .locator('.pointManager')
      .evaluate((d) => d.scrollWidth <= d.clientWidth),
  )
  assert.deepEqual(errors, [])
  console.log('Web point panel passed')
} finally {
  server.kill()
  if (server.exitCode === null && server.signalCode === null)
    await once(server, 'exit')
  await browser.close()
  await rm(dir, { recursive: true, force: true })
}
