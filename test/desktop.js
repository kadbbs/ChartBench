import { checkWorkspace } from './workspace.js'
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const profile = await mkdtemp(join(tmpdir(), 'pulse-test-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const launch = () =>
  electron.launch({
    env,
    executablePath: process.env.PULSE_BINARY || undefined,
    args: [
      '--user-data-dir=' + profile,
      ...(process.env.PULSE_BINARY ? [] : ['dist/desktop']),
    ],
    timeout: 20000,
  })
const app = await launch()
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e)
    console.error(e)
  })
  page.setDefaultTimeout(18000)
  await page.click('#aiOpen')
  await page.click('#aiToggle')
  await page.waitForSelector('#aiGrant')
  assert.ok(await page.isDisabled('#aiScopes [value=account]'))
  await page.click('#aiGrant')
  await page.getByText('复制 MCP 配置', { exact: true }).click()
  await page.waitForSelector('#aiMessage:not(:empty)')
  const config = await app.evaluate(
    async ({ clipboard }) =>
      JSON.parse(await clipboard.readText()).mcpServers.pulse,
  )
  const mcpTools = () =>
    fetch(config.url, {
      method: 'POST',
      headers: {
        ...config.headers,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
  assert.equal((await (await mcpTools()).json()).result.tools.length, 8)
  await page
    .locator('#aiClients')
    .getByText(/最近访问/)
    .waitFor()
  await page.locator('#aiDialog').screenshot({ path: '/tmp/pulse-ai.png' })
  await page.getByText('撤销', { exact: true }).click()
  await page.waitForSelector('#aiClients:empty', { state: 'attached' })
  assert.equal((await mcpTools()).status, 401)
  await page.click('#aiToggle')
  await page.click('#aiClose')
  await page.waitForSelector('#legend b')
  await page.waitForSelector('#state.up')
  await page.waitForFunction(
    () => document.querySelector('#depth button').value !== '',
  )
  await page.screenshot({ path: '/tmp/pulse-desktop.png' })
  await checkWorkspace(app, page, errors)
  await page.click('#ind')
  await page.screenshot({ path: '/tmp/studies8.png' })
  await page.uncheck('#indBody input[name=ma25]')
  assert.doesNotMatch(await page.innerText('#legend'), /MA25/)
  assert.match(await page.innerText('#legend'), /MA99/)
  await page.click('.toggleIndicators')
  await page.click('#indClose')
  assert.equal(await page.isVisible('#vol'), false)
  assert.equal(await page.isVisible('#macd'), false)
  assert.doesNotMatch(await page.innerText('#legend'), /MA7/)
  await page.click('#ind')
  await page.click('.toggleIndicators')
  await page.click('#indClose')
  await page.waitForSelector('#macd')
  await page.waitForSelector('#vol')
  await page.click('#depth button')
  assert.ok(await page.inputValue('#price'))
  await page.fill('#qty', '1')
  await page.click('#types [value="market"]')
  assert.equal(await page.inputValue('#qty'), '')
  assert.equal(await page.innerText('#qtyUnit'), 'USDT')
  await page.click('#sell')
  assert.equal(await page.innerText('#qtyUnit'), 'BTC')
  assert.equal(await page.isVisible('#leverageRow'), false)
  assert.equal(await page.isVisible('#sizeMode'), false)
  await page.selectOption('#venue', 'PERP')
  assert.equal(await page.isVisible('#leverageRow'), true)
  assert.deepEqual(await page.locator('#sizeMode button').allInnerTexts(), [
    '币数',
    '名义 USDT',
    '成本 USDT',
  ])
  assert.equal(await page.inputValue('#position'), 'one')
  assert.deepEqual(
    await page.locator('#ticket .choice button').allInnerTexts(),
    ['多', '空', '平'],
  )
  await page.click('#sell')
  assert.match(await page.innerText('#submit'), /开空/)
  await page.click('#closePos')
  assert.equal(await page.isVisible('#leverageRow'), false)
  assert.equal(await page.isVisible('#sizeMode'), false)
  assert.equal(await page.isDisabled('#submit'), true)
  assert.equal(await page.getAttribute('#closePos', 'aria-pressed'), 'true')
  await page.waitForSelector('#legend b')
  assert.equal(await page.isDisabled('#submit'), true)
  await page.click('#types [value="chase"]')
  await page.click('#policy')
  await page.click('#defaults')
  assert.equal(await page.inputValue('#seconds'), '5')
  assert.equal(await page.isChecked('#taker'), false)
  await page.check('#taker')
  await page.fill('#seconds', '8')
  await page.click('#policyForm button:last-child')
  await page.click('#sell')
  await page.click('#policy')
  assert.equal(await page.inputValue('#seconds'), '15')
  assert.equal(await page.isVisible('#takerRow'), false)
  await page.click('#exitPolicy')
  await page.click('#closePos')
  assert.match(await page.innerText('#policy'), /8 秒后转市价/)
  await page.selectOption('#symbol', 'ETHUSDT')
  await page.click('#closePos')
  assert.match(await page.innerText('#policy'), /5 秒后撤单/)
  await page.selectOption('#symbol', 'BTCUSDT')
  await page.click('#closePos')
  assert.match(await page.innerText('#policy'), /8 秒后转市价/)
  await page.click('#types [value="market"]')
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
  await app.evaluate(mockBitget)
  await page.click('#keys')
  for (const name of ['key', 'secret', 'phrase'])
    await page.fill('#' + name, 'fixture')
  await page.click('#connect')
  await page.waitForSelector('#settingsDialog', { state: 'hidden' })
  // Keep the HTTP response stale. Only the private channel can satisfy these.
  await page.waitForSelector('.holding')
  await app.evaluate(() => {
    const row = globalThis.mockPositions[0]
    globalThis.channels.position({
      ...row,
      size: '0',
      positionStatus: 'ended',
      updatedTime: '100',
    })
  })
  await page.waitForSelector('.holding', { state: 'detached' })
  assert.equal(await page.isDisabled('#submit'), true)
  assert.match(await page.innerText('#submit'), /无持仓/)
  await app.evaluate(() => {
    const { category, total, ...row } = globalThis.mockPositions[0]
    globalThis.channels.position({
      ...row,
      size: '0.005',
      available: '0.004',
      updatedTime: '101',
    })
  })
  await page.waitForSelector('.holdingInfo:has-text("可平 0.004")')
  assert.match(await page.innerText('.holdingInfo'), /多 0\.005/)
  await page.waitForSelector('.holdingInfo:has-text("≈")')
  await app.evaluate(() => {
    const row = globalThis.mockPositions[0]
    globalThis.channels.position({
      ...row,
      size: row.total,
      updatedTime: '102',
    })
  })
  await page.waitForSelector('.holdingInfo:has-text("可平 0.01")')
  await page.click('#reviewOpen')
  await page.waitForSelector('#fillList .fillRow')
  assert.match(await page.innerText('#reviewStats'), /12.34/)
  await page.click('#calendar button:enabled')
  await page.waitForSelector('#curvePlot canvas')
  await page.screenshot({ path: '/tmp/review8.png' })
  await page.selectOption('#reviewMode', 'positions')
  assert.match(await page.innerText('#reviewStats'), /净盈亏.*?\s+12\.3/)
  await page.selectOption('#reviewMode', 'fills')
  await page.selectOption('#curveType', 'curve')
  await page.click('#fillList button')
  await page.waitForSelector('#reviewDialog', { state: 'hidden' })
  assert.ok(Number(await page.getAttribute('#plot', 'data-fills')) > 0)
  await page.click('#kind')
  await page.click('#kind')
  assert.ok(Number(await page.getAttribute('#plot', 'data-fills')) > 0)
  await page.click('#reviewOpen')
  await page.waitForSelector('#fillList .fillRow')
  const currentFrame = await page.getAttribute('#plot', 'data-frame')
  await page.selectOption('#reviewMonth', { index: 2 })
  await page.click('#fillList button:text("日线")')
  await page.waitForSelector('#plot[data-frame="1Dutc"]')
  await page.waitForFunction(
    () => Number(document.querySelector('#plot').dataset.fills) > 0,
  )
  await page.click('#frames button[value="' + currentFrame + '"]')
  await page.waitForSelector('#plot .pane-legend b')
  await page.click('#reviewOpen')
  await page.waitForSelector('#fillList .fillRow')
  await page.selectOption('#reviewMonth', { index: 0 })
  await page.waitForSelector('#fillList .fillRow')
  await page.uncheck('#fillMarks')
  assert.equal(await page.getAttribute('#plot', 'data-fills'), '0')
  await page.click('#reviewClose')
  await page.click('#reset')
  await page.click('#lock')
  await page.waitForSelector('.tradeLocked')
  assert.equal(await page.isDisabled('.holding [data-kind=market]'), true)
  assert.equal(await page.isDisabled('#submit'), true)
  assert.match(
    await page.evaluate(
      async () =>
        (
          await window.pulse.trade('place', {
            mode: 'demo',
            id: 'BITGET:PERP:BTCUSDT',
          })
        ).error,
    ),
    /锁定/,
  )
  await page.click('#lock')
  await page.click('#deskOpen')
  await page.click('#hotkeys summary')
  await page.press('#bind-buy', 'Alt+J')
  await page.press('#bind-closePos', 'Alt+K')
  await page.click('#deskClose')
  await page.waitForSelector('#state.up')
  await page.waitForSelector('body:not(.tradeLocked) #buy:enabled')
  await page.focus('#deskOpen')
  await page.keyboard.press('Alt+J')
  assert.equal(await page.getAttribute('#buy', 'aria-pressed'), 'true')
  await page.keyboard.press('Alt+K')
  assert.match(await page.innerText('#submit'), /平多 · 只减仓/)
  await page.fill('#qty', '0.001')
  await page.click('#submit')
  await page.waitForSelector('.order button')
  const state = await app.evaluate(() => [
    globalThis.mockOrders,
    globalThis.confirmation,
  ])
  assert.equal(state[0][0].side, 'sell')
  assert.equal(state[0][0].reduceOnly, 'yes')
  assert.equal(state[0][0].posSide, undefined)
  assert.match(state[1].message, /模拟盘/)
  assert.equal(state[1].defaultId, 0)
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.click('#types [value="join"]')
  await page.waitForFunction(
    () => document.querySelector('#bestPrice').textContent === '50000.1',
  )
  await app.evaluate(() => {
    const row = globalThis.mockPositions[0]
    globalThis.channels.position({
      ...row,
      posSide: 'short',
      size: row.total,
      updatedTime: '103',
    })
  })
  await page.waitForSelector('#submit:has-text("双向持仓")')
  assert.equal(await page.isDisabled('#submit'), true)
  await app.evaluate(() => {
    const row = globalThis.mockPositions[0]
    globalThis.channels.position({ ...row, size: '0', updatedTime: '104' })
  })
  await page.waitForSelector('#submit:has-text("平空")')
  assert.equal(await page.innerText('#bestPrice'), '50000')
  await app.evaluate(() => {
    const row = globalThis.mockPositions[0]
    globalThis.channels.position({
      ...row,
      posSide: 'short',
      size: '0',
      updatedTime: '105',
    })
    globalThis.channels.position({
      ...row,
      size: row.total,
      updatedTime: '106',
    })
  })
  await page.waitForSelector('#submit:has-text("平多")')
  await app.evaluate(() => globalThis.pushBook('50001', '50001.1'))
  await page.waitForFunction(
    () => document.querySelector('#bestPrice').textContent === '50001.1',
  )
  await app.evaluate(() => {
    globalThis.confirmation = null
  })
  assert.match(await page.innerText('#submit'), /一键挂单/)
  await page.press('#qty', 'Enter')
  assert.equal(await app.evaluate(() => globalThis.placeCount), 1)
  await page.screenshot({ path: '/tmp/pulse-ticket.png' })
  await page.click('#submit')
  await page.waitForSelector('.order button')
  const once = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(await app.evaluate(() => globalThis.confirmation), null)
  assert.equal(once.price, '50001.1')
  assert.equal(once.timeInForce, 'post_only')
  assert.equal(once.reduceOnly, 'yes')
  assert.match(await page.innerText('#message'), /已挂单/)
  await app.evaluate(() => {
    globalThis.pushBook()
    globalThis.channels.order({
      ...globalThis.mockOrders.pop(),
      orderStatus: 'cancelled',
      cancelReason: 'post_only_fill_cancel',
    })
  })
  await page.waitForFunction(() =>
    document.querySelector('#message').textContent.includes('已撤销'),
  )
  await page.waitForSelector('.order', { state: 'detached' })
  assert.equal(await app.evaluate(() => globalThis.placeCount), 2)
  assert.equal(await page.innerText('#bestPrice'), '50000.1')
  await page.click('#submit')
  await page.waitForSelector('.order button')
  assert.equal(
    await app.evaluate(() => globalThis.mockOrders[0].price),
    '50000.1',
  )
  assert.equal(await app.evaluate(() => globalThis.confirmation), null)
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  const plot = await page.locator('#plot').boundingBox()
  const markAt = (offset) =>
    page.mouse.click(plot.x + 310, plot.y + offset, { button: 'right' })
  await markAt(plot.height - 52)
  assert.equal(await page.isVisible('#markDialog'), false)
  await markAt(120)
  await page.waitForSelector('#markDialog')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#markDialog', { state: 'hidden' })
  assert.equal(await app.evaluate(() => globalThis.placeCount), 3)
  await markAt(140)
  assert.deepEqual(await page.locator('#markChoices button').allInnerTexts(), [
    '多',
    '空',
    '平',
  ])
  await page.click('#markChoices [value=closePos]')
  assert.match(await page.innerText('#markSend'), /平多/)
  const price = (await page.innerText('#markPrice')).split(' ')[0]
  assert.equal(await page.inputValue('#markQty'), '0.001')
  await page.waitForSelector('#markEstimate:has-text("单边手续费")')
  await page.screenshot({ path: '/tmp/pulse-mark.png' })
  await app.evaluate(() => {
    globalThis.confirmation = null
  })
  await page.click('#markSend')
  await page.waitForSelector('.order button')
  const marked = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(marked.price, price)
  assert.equal(marked.timeInForce, 'post_only')
  assert.equal(marked.side, 'sell')
  assert.equal(marked.reduceOnly, 'yes')
  assert.equal(await app.evaluate(() => globalThis.confirmation), null)
  await page.waitForSelector('.tradeChip .amend')
  const chip = await page.locator('.tradeChip .amend').first().boundingBox()
  await page.mouse.move(chip.x + 8, chip.y + 8)
  await page.mouse.down()
  await page.mouse.move(chip.x + 8, chip.y + 38, { steps: 4 })
  await page.mouse.up()
  await page.waitForFunction(() =>
    document.querySelector('#message').textContent.includes('已核实改价'),
  )
  const edited = await app.evaluate(() => globalThis.mockOrders[0])
  assert.notEqual(edited.price, marked.price)
  assert.equal(edited.orderId, marked.orderId)
  await page.screenshot({ path: '/tmp/pulse-actions.png' })
  await page.click('.tradeChip .cancelLine')
  await page.waitForSelector('.order', { state: 'detached' })
  await markAt(130)
  const copied = (await page.innerText('#markPrice')).split(' ')[0]
  await page.click('#copyLevel')
  await page.waitForFunction(() =>
    document.querySelector('#message').textContent.includes('价格已复制'),
  )
  assert.equal(
    await app.evaluate(({ clipboard }) => clipboard.readText()),
    copied,
  )
  await markAt(135)
  await page.click('#markChoices [value=closePos]')
  const price25 = (await page.innerText('#markPrice')).split(' ')[0]
  await page.click('#markParts button:text("25%")')
  await page.waitForSelector('.order')
  const quarter = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(quarter.qty, '0.0025')
  assert.equal(quarter.price, price25)
  assert.equal(quarter.timeInForce, 'post_only')
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.waitForSelector('.holding [data-kind=maker]:enabled')
  await page.click('.parts button[value="50"]')
  await page.click('.holding [data-kind=maker]')
  await page.waitForSelector('.order')
  const half = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(half.qty, '0.005')
  assert.equal(half.price, '50000.1')
  assert.equal(half.timeInForce, 'post_only')
  assert.equal(half.reduceOnly, 'yes')
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.click('#zen')
  await page.click('.holding [data-kind=chase]')
  await page.waitForFunction(() =>
    document.querySelector('#stripProgress').textContent.includes('提交 1 次'),
  )
  assert.equal(await app.evaluate(() => globalThis.mockOrders[0].qty), '0.005')
  await page.click('#stripProgress button')
  await page.waitForSelector('.holding [data-kind=chase]:enabled')
  await page.click('#zen')
  await app.evaluate((_, price) => {
    const pos = globalThis.mockPositions[0]
    pos.avgPrice = price
    pos.markPrice = price
  }, price)
  await page.click('#refresh')
  await page.waitForSelector('.guardHandle.takeProfit')
  const tpHandle = await page.locator('.guardHandle.takeProfit').boundingBox()
  await page.mouse.move(tpHandle.x + 6, tpHandle.y + 7)
  await page.mouse.down()
  await page.mouse.move(tpHandle.x + 6, tpHandle.y - 35, { steps: 5 })
  await page.waitForSelector('.amendGuide:has-text("毛盈亏")')
  await page.waitForSelector('.riskZone .positive')
  await page.screenshot({ path: '/tmp/position-controls.png' })
  await page.mouse.up()
  await page.waitForFunction(() =>
    document.querySelector('#message').textContent.includes('已核实整仓'),
  )
  const trigger = await app.evaluate(() => globalThis.mockGuards[0])
  assert.ok(+trigger.takeProfit > +price)
  assert.equal(trigger.tpTriggerBy, 'mark')
  await page.click('.holding button:text("止损")')
  await page.fill(
    '#positionBody input',
    String(Math.floor(Number(price) - 100)),
  )
  await page.click('#positionBody button')
  await page.waitForFunction(() =>
    document.querySelector('#orderList').textContent.includes('止损'),
  )
  assert.equal(
    await app.evaluate(() => globalThis.mockGuards[0].takeProfit),
    trigger.takeProfit,
  )
  const ratio = page.locator('.riskZone:visible > span')
  await page.waitForSelector('.riskZone:visible > span:has-text("盈亏比")')
  const original = await ratio.innerText()
  await page.screenshot({ path: '/tmp/position-zones.png' })
  await page.click('#zones')
  assert.equal(await ratio.count(), 0)
  assert.ok(await page.isVisible('.guardHandle.takeProfit'))
  await page.click('#zones')
  const handle = await page
    .locator('.tradeChip .amend:text("止盈")')
    .boundingBox()
  await page.mouse.move(handle.x + 5, handle.y + 6)
  await page.mouse.down()
  await page.mouse.move(handle.x + 5, handle.y - 12, { steps: 4 })
  await page.waitForFunction(
    (before) => document.querySelector('.riskZone > span').innerText !== before,
    original,
  )
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForFunction(
    (before) => document.querySelector('.riskZone > span').innerText === before,
    original,
  )
  assert.equal(
    await app.evaluate(() => globalThis.mockGuards[0].takeProfit),
    trigger.takeProfit,
  )
  await app.evaluate(() => {
    globalThis.mockGuards = []
  })
  await page.click('#refresh')
  await page.waitForSelector('#refresh:enabled')
  await page.click('#types [value="chase"]')
  await page.fill('#qty', '0.001')
  await page.click('#submit')
  await page.waitForFunction(() =>
    document.querySelector('#progress').textContent.includes('提交 1 次'),
  )
  const maker = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(maker.timeInForce, 'post_only')
  assert.equal(maker.price, '50000.1')
  await page.click('#stop')
  await page.waitForFunction(() =>
    document.querySelector('#progress').textContent.includes('手动停止'),
  )
  assert.deepEqual(await app.evaluate(() => globalThis.mockOrders), [])
  await app.evaluate(() => {
    globalThis.mockPositions = []
  })
  await page.selectOption('#layout', 'pair')
  await page.waitForSelector('[data-index="1"] .pane-legend b')
  await page
    .locator('[data-index="1"]')
    .click({ button: 'right', position: { x: 130, y: 90 } })
  assert.equal(await page.locator('.focused').getAttribute('data-frame'), '15m')
  await page.click('#markChoices [value=sell]')
  await page.fill('#markQty', '0.002')
  await page.click('#markSend')
  await page.waitForSelector('.order button')
  const short = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(short.timeInForce, 'post_only')
  assert.equal(short.side, 'sell')
  assert.equal(short.reduceOnly, 'no')
  assert.equal(short.qty, '0.002')
  assert.equal(short.symbol, 'BTCUSDT')
  assert.equal(await page.isVisible('#positionBar'), false)
  await page.selectOption('#layout', 'one')
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.click('#buy')
  await page.click('#types [value="limit"]')
  await page.fill('#price', '50000')
  await page.fill('#qty', '0.002')
  await page.click('#sizeMode [value=quote]')
  assert.equal(await page.inputValue('#qty'), '')
  await page.fill('#qty', '1234')
  await page.click('#sell')
  assert.equal(await page.inputValue('#qty'), '1234')
  await page.click('#sizeMode [value=margin]')
  await page.waitForFunction(
    () => document.querySelector('#leverage').value === '10',
  )
  await page.fill('#qty', '50')
  await page.fill('#leverage', '5')
  assert.equal(await page.isDisabled('#submit'), true)
  await page.press('#leverage', 'Enter')
  assert.equal(await app.evaluate(() => globalThis.lev), '10')
  await page.click('#setLev')
  await page.waitForFunction(
    () => document.querySelector('#currentLev').textContent === '全仓 5×',
  )
  assert.equal(await app.evaluate(() => globalThis.mockOrders.length), 0)
  await page.waitForSelector(
    '#estimate:has-text("0.005 BTC"):has-text("名义价值 250 USDT")',
  )
  await page.screenshot({ path: '/tmp/pulse-cost.png' })
  await page.click('#submit')
  await page.waitForSelector('.order')
  const opened = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(opened.qty, '0.005')
  assert.equal(opened.side, 'sell')
  assert.equal(opened.reduceOnly, 'no')
  assert.equal(await page.inputValue('#qty'), '50')
  await page.click('.order button')
  await page.waitForSelector('.order', { state: 'detached' })
  await page.selectOption('#symbol', 'ETHUSDT')
  assert.equal(await page.inputValue('#qty'), '')
  await page.selectOption('#symbol', 'BTCUSDT')
  assert.equal(
    await page.locator('#sizeMode [aria-pressed=true]').getAttribute('value'),
    'margin',
  )
  assert.equal(await page.inputValue('#qty'), '50')
  await page.click('#sizeMode [value=base]')
  assert.equal(await page.inputValue('#qty'), '0.002')
  await page.click('#buy')
  await page.click('#protect')
  await page.selectOption('#tpmode', 'maker')
  await page.fill('#tpvalue', '1')
  await page.selectOption('#slmode', 'market')
  await page.selectOption('#sltrigger', 'mark')
  await page.fill('#slvalue', '0.5')
  assert.ok(
    await page
      .locator('#guardDialog')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  )
  await page.screenshot({ path: '/tmp/pulse-guard.png' })
  await page.click('#guardForm button:last-child')
  await page.fill('#price', '50000')
  await page.fill('#qty', '0.01')
  await page.waitForFunction(() =>
    document.querySelector('#estimate').textContent.includes('可拖动'),
  )
  await page.click('#submit')
  await page.waitForSelector('.order')
  const entry = await app.evaluate(() => globalThis.mockOrders[0])
  assert.equal(entry.stopLoss, '49750')
  assert.equal(entry.slTriggerBy, 'mark')
  assert.equal(entry.slOrderType, 'market')
  assert.equal(entry.takeProfit, undefined)
  await app.evaluate(() => {
    const row = globalThis.mockOrders[0]
    globalThis.mockPositions = [
      {
        ...row,
        posSide: 'long',
        holdMode: 'one_way_mode',
        avgPrice: row.price,
        available: '0.003',
        total: '0.003',
      },
    ]
    globalThis.mockGuards = [
      { ...row, side: 'sell', orderId: '999', qty: '0.003' },
    ]
    row.cumExecQty = '0.003'
    globalThis.channels.order({
      ...row,
      cumExecQty: '0.003',
      orderStatus: 'partially_filled',
    })
  })
  await page.waitForFunction(
    () => document.querySelectorAll('.order').length === 2,
  )
  const tp = await app.evaluate(() => globalThis.mockOrders[1])
  assert.equal(tp.timeInForce, 'post_only')
  assert.equal(tp.price, '50500')
  assert.equal(tp.side, 'sell')
  assert.equal(tp.posSide, undefined)
  assert.equal(tp.reduceOnly, 'yes')
  assert.equal(tp.qty, '0.003')
  assert.match(await page.innerText('#orderList'), /止损/)
  assert.match(await page.innerText('#orderList'), /止盈 卖出/)
  assert.equal(await page.isVisible('#audit'), false)
  await page.screenshot({ path: '/tmp/pulse-guard-orders.png' })
  await app.evaluate(() => {
    globalThis.mockGuards = []
    globalThis.channels['strategy-order']({
      ...globalThis.mockOrders[0],
      status: 'cancelled',
    })
  })
  await page.waitForSelector('#audit')
  assert.match(await page.innerText('#audit'), /止损/)
  await page.click('#lines')
  await page.click('#kind')
  await page.click('#lines')
  await page.click('#keys')
  await page.waitForFunction(
    () => document.getElementById('keys').textContent === '连接 API',
  )
  await page.click('#ind')
  await page.uncheck('#indBody input[name=macd]')
  await page.click('#indClose')
  await page.click('#keys')
  await page.waitForSelector('#savedRow')
  assert.equal(await page.isVisible('#secret'), false)
  assert.equal(await page.inputValue('#key'), '')
  await page.fill('#phrase', 'wrong')
  await page.click('#connect')
  await page.waitForFunction(() =>
    document.querySelector('#keyError').textContent.includes('Passphrase'),
  )
  await page.fill('#phrase', 'fixture')
  await page.click('#connect')
  await page.waitForSelector('#settingsDialog', { state: 'hidden' })
  await page.click('#keys')
  await page.waitForFunction(
    () => document.querySelector('#keys').textContent === '连接 API',
  )
  assert.deepEqual(errors, [])
  await page.click('#sizeMode [value=quote]')
  assert.equal(await page.inputValue('#qty'), '1234')
  await page.selectOption('#layout', 'quad')
  await page.click('#frames button[value="4H"]')
  const viewing = app.waitForEvent('window')
  await page.click('#monitor')
  const other = await viewing
  await other.waitForSelector('#symbol option', { state: 'attached' })
  await other.selectOption('#layout', 'pair')
  assert.equal(await other.inputValue('#symbol'), 'ETHUSDT')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((win) => !win.webContents.getURL().includes('?monitor='))
      .close(),
  )
} finally {
  await app.close()
}

const windows = JSON.parse(
  await readFile(join(profile, 'windows-v1.json'), 'utf8'),
)
assert.ok(windows[1], 'open observation window should be saved on exit')
const reopened = await launch()
try {
  await reopened.firstWindow()
  if (reopened.windows().length < 2)
    await reopened.waitForEvent('window', { timeout: 12000 })
  await Promise.all(reopened.windows().map((p) => p.waitForSelector('#layout')))
  const viewer = reopened.windows().find((p) => p.url().includes('?monitor='))
  await viewer.waitForSelector('#grid[data-layout="pair"]')
  assert.equal(await viewer.inputValue('#symbol'), 'ETHUSDT')
  const page = reopened.windows().find((p) => !p.url().includes('?monitor='))
  await viewer.close()
  await reopened.evaluate(mockBitget)
  await page.waitForSelector('#grid[data-layout="quad"]')
  assert.equal(await page.locator('.focused').getAttribute('data-frame'), '4H')
  assert.equal(await page.inputValue('#venue'), 'PERP')
  await page.waitForSelector('#symbol option', { state: 'attached' })
  await page.selectOption('#venue', 'PERP')
  assert.equal(
    await page.locator('#sizeMode [aria-pressed=true]').getAttribute('value'),
    'quote',
  )
  assert.equal(await page.inputValue('#qty'), '1234')
  await page.click('#sizeMode [value=margin]')
  assert.equal(await page.inputValue('#qty'), '50')
  await page.click('#closePos')
  assert.equal(await page.inputValue('#qty'), '0.001')
  await page.click('#ind')
  assert.equal(await page.isChecked('#indBody input[name=macd]'), false)
  assert.equal(await page.isVisible('#macd'), false)
  await page.click('#indClose')
  await page.click('#keys')
  await page.waitForSelector('#savedRow')
  assert.equal(await page.inputValue('#phrase'), '')
  await page.selectOption('#mode', 'live')
  assert.equal(await page.isVisible('#secret'), true)
  await page.selectOption('#mode', 'demo')
  assert.equal(await page.isVisible('#secret'), false)
  await page.fill('#phrase', 'fixture')
  await page.click('#connect')
  await page.waitForSelector('#settingsDialog', { state: 'hidden' })
  await page.click('#keys')
  await page.waitForFunction(
    () => document.querySelector('#keys').textContent === '连接 API',
  )
  await page.click('#keys')
  await page.click('#forgetKeys')
  await page.click('#forgetKeys')
  await page.waitForSelector('#secret')
  await page.click('#dismiss')
  await page.click('#keys')
  await page.waitForSelector('#key')
  await page.uncheck('#remember')
  for (const name of ['key', 'secret', 'phrase'])
    await page.fill('#' + name, 'fixture')
  await page.click('#connect')
  await page.waitForSelector('#settingsDialog', { state: 'hidden' })
  await page.waitForSelector('.positionClose')
  await page.waitForSelector('#state.up')
  await page.waitForSelector('#refresh:enabled')
  await page.click('.positionClose')
  await page.click('#fractions button:nth-child(2)')
  await page.waitForSelector('.order')
  const close = await reopened.evaluate(() => globalThis.mockOrders[0])
  assert.equal(close.reduceOnly, 'yes')
  assert.equal(close.qty, '0.005')
  await page.click('#keys')
  await page.waitForFunction(
    () => document.querySelector('#keys').textContent === '连接 API',
  )
  await page.click('#keys')
  await page.waitForSelector('#secret')
  console.log('Desktop UI and restart checks passed')
} finally {
  await reopened.close()
}

function mockBitget({ dialog }) {
  const real = globalThis.fetch
  globalThis.mockOrders = []
  globalThis.lev = '10'
  globalThis.channels = {}
  globalThis.mockPositions = [
    {
      category: 'USDT-FUTURES',
      symbol: 'BTCUSDT',
      holdMode: 'one_way_mode',
      posSide: 'long',
      avgPrice: '49900',
      markPrice: '50000',
      createdTime: String(Date.now() - 960000),
      unrealisedPnl: '1.00',
      available: '0.01',
      total: '0.01',
    },
  ]
  globalThis.mockGuards = []
  const Native = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor(url) {
      if (!url.startsWith('wss://wspap.bitget.com/v3/')) return new Native(url)
      this.readyState = 1
      queueMicrotask(() => this.onopen())
    }
    close() {
      this.readyState = 3
    }
    send(raw) {
      if (raw === 'ping') return this.onmessage({ data: 'pong' })
      const {
        op,
        args: [arg],
      } = JSON.parse(raw)
      const send = (msg) => this.onmessage({ data: JSON.stringify(msg) })
      if (op === 'login') return send({ event: 'login', code: '0' })
      send({ event: 'subscribe', arg })
      if (arg.topic === 'books1') {
        globalThis.pushBook = (bid = '50000', ask = '50000.1') =>
          send({
            arg,
            data: [{ a: [[ask]], b: [[bid]], ts: Date.now() }],
          })
        globalThis.pushBook()
      } else {
        const push = (row) => send({ arg, data: [row] })
        if (arg.topic === 'order') globalThis.pushOrder = push
        globalThis.channels[arg.topic] ??= push
      }
    }
  }
  globalThis.fetch = async (url, options) => {
    if (!url.startsWith('https://api.bitget.com/api/v3/'))
      return real(url, options)
    if (options.headers.paptrading !== '1') throw Error('Expected demo')
    const out = (data) => Response.json({ code: '00000', data })
    if (url.includes('/position/history-position')) {
      const t = Number(new URL(url).searchParams.get('endTime'))
      return out({
        list: [
          {
            category: 'USDT-FUTURES',
            symbol: 'BTCUSDT',
            positionId: '1',
            createdTime: String(t - 1000),
            updatedTime: String(t),
            posSide: 'long',
            openPriceAvg: '48500',
            closePriceAvg: '49734',
            closeTotalPos: '0.01',
            openFeeTotal: '-0.01',
            closeFeeTotal: '-0.01',
            totalFunding: '-0.02',
            netProfit: '12.30',
          },
        ],
      })
    }
    if (
      url.includes('/trade/fills') ||
      url.includes('/account/financial-records')
    ) {
      const t = Number(new URL(url).searchParams.get('endTime'))
      const fills = url.includes('/trade/fills')
      return out({
        list: [0, 1].map((i) => ({
          category: 'USDT-FUTURES',
          symbol: 'BTCUSDT',
          ...(fills
            ? {
                execId: String(i),
                createdTime: String(t - 1000 * i),
                side: i ? 'buy' : 'sell',
                tradeSide: i ? 'open' : 'close',
                execPrice: i ? '48500' : '49734',
                execQty: '0.01',
                execPnl: i ? '0' : '12.34',
                tradeScope: 'maker',
                feeDetail: [{ feeCoin: 'USDT', fee: '0.01' }],
              }
            : {
                id: String(i),
                coin: 'USDT',
                ts: String(t - 1000 * i),
                balance: i ? '1000' : '1012.34',
              }),
        })),
      })
    }
    if (url.includes('/market/tickers'))
      return out([
        {
          symbol: 'BTCUSDT',
          ts: String(Date.now()),
          bid1Price: '50000',
          ask1Price: '50000.1',
        },
      ])
    if (url.endsWith('/place-strategy-order')) {
      const row = { ...JSON.parse(options.body), orderId: '345', qty: '0' }
      delete row.tpslMode
      globalThis.mockGuards.push(row)
      return out(row)
    }
    if (url.endsWith('/modify-strategy-order')) {
      const row = globalThis.mockGuards[0]
      Object.assign(row, JSON.parse(options.body))
      return out(row)
    }
    if (url.includes('/market/instruments'))
      return out([
        {
          category: 'USDT-FUTURES',
          symbol: 'BTCUSDT',
          status: 'online',
          quantityPrecision: '4',
          makerFeeRate: '0.0002',
          takerFeeRate: '0.0006',
          pricePrecision: '1',
          minOrderQty: '0.0001',
        },
      ])
    if (url.includes('/account/settings'))
      return out({
        holdMode: 'one_way_mode',
        symbolConfigList: [
          {
            category: 'USDT-FUTURES',
            symbol: 'BTCUSDT',
            marginMode: 'crossed',
            leverage: globalThis.lev,
          },
        ],
      })
    if (url.endsWith('/account/set-leverage')) {
      globalThis.lev = JSON.parse(options.body).leverage
      return out('success')
    }
    if (url.includes('/current-position'))
      return out({ list: globalThis.mockPositions })
    if (url.includes('/unfilled-strategy-orders'))
      return out(globalThis.mockGuards)
    if (url.includes('/unfilled-orders'))
      return out({ list: globalThis.mockOrders })
    if (url.includes('/order-info'))
      return out({ ...globalThis.mockOrders.at(-1), orderStatus: 'live' })
    if (url.endsWith('/place-order')) {
      globalThis.placeCount = (globalThis.placeCount || 0) + 1
      const item = {
        ...JSON.parse(options.body),
        orderId: String(123 + globalThis.mockOrders.length),
        cumExecQty: '0',
      }
      globalThis.mockOrders.push(item)
      return out(item)
    }
    if (url.endsWith('/modify-order')) {
      const { orderId, price } = JSON.parse(options.body)
      globalThis.mockOrders.find((o) => o.orderId === orderId).price = price
      return out({ orderId })
    }
    if (url.endsWith('/cancel-order')) {
      const row = globalThis.mockOrders.pop()
      globalThis.pushOrder?.({
        ...row,
        orderStatus: 'cancelled',
        cancelReason: 'normal_cancel',
      })
      return out(row)
    }
    throw Error('unexpected test request')
  }
  dialog.showMessageBox = async (_win, opts) => {
    globalThis.confirmation = opts
    return { response: 1 }
  }
}
