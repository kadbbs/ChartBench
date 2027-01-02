import { points, acceptsFrame } from '../market/frames.js'

export function pointControl(container, select) {
  const button = document.createElement('button')
  button.id = 'pointFrame'
  button.title = '管理常驻点数 K 线'
  container.append(button)
  const panel = document.createElement('dialog')
  panel.className = 'pointSettings pointManager'
  panel.setAttribute('aria-labelledby', 'pointTitle')
  panel.innerHTML = `
    <div class="pmTop"><div><b id="pointTitle">点数 K 线</b><div class="pmAsset"></div></div>
      <button type="button" class="pmClose" aria-label="关闭点数面板">×</button></div>
    <div class="pmTop pmHeader"><b>已常驻点数</b><span class="pmUsage"></span></div>
    <div class="pmList"></div>
    <p class="pmHint"></p>
    <form class="pmAdd">
      <label for="pointValue">每根点数</label>
      <input id="pointValue" required type="number" max="1000000" aria-label="每根点数">
      <button type="submit">添加并切换</button>
    </form>
    <form class="pmDelete" hidden>
      <b></b><p>将停止后台累计，删除服务器上该组的全部 K 线。再次添加将重新累计。</p>
      <input type="password" placeholder="管理口令" aria-label="管理口令" autocomplete="off" hidden>
      <div><button type="button">取消</button><button type="submit">确认删除</button></div>
    </form>
    <div class="pmError" role="alert"></div>`
  document.body.append(panel)
  const find = (s) => panel.querySelector(s)
  const list = find('.pmList'),
    add = find('.pmAdd'),
    input = find('#pointValue'),
    remove = find('.pmDelete'),
    password = remove.querySelector('input'),
    error = find('.pmError')
  let asset,
    current,
    state,
    target,
    timer,
    revision = 0
  const url = () => '/points?symbol=' + encodeURIComponent(asset.id)
  function choose(frame) {
    localStorage.setItem('pulse.pointFrame', frame)
    panel.close()
    select(frame)
  }
  function promptDelete(row) {
    target = row.frame
    add.hidden = true
    remove.hidden = false
    remove.querySelector('b').textContent =
      '删除 ' + points(target) + ' 点的 ' + row.count + ' 根 K 线？'
    password.hidden = state.access !== 'token'
    password.required = !password.hidden
    error.textContent = ''
    if (password.hidden) remove.querySelector('button').focus()
    else password.focus()
  }
  function cancel() {
    target = null
    password.value = ''
    remove.hidden = true
    add.hidden = false
    error.textContent = ''
  }
  function updateAction() {
    const f = 'P' + input.valueAsNumber
    const exists = state?.items.some((r) => r.frame === f)
    const submit = add.querySelector('button')
    submit.textContent = exists
      ? f === current
        ? '当前'
        : '切换'
      : '添加并切换'
    const full = !!state && !exists && state.used >= state.limit
    submit.disabled = full || (exists && f === current)
    if (!target)
      error.textContent = full
        ? '常驻名额已满，切换已有点数或先删除闲置点数。'
        : ''
  }
  function render(data) {
    state = data
    find('.pmUsage').textContent = '全站常驻 ' + data.used + ' / ' + data.limit
    const hint =
      data.access === 'readonly'
        ? '远程删除需在服务端配置 POINT_ADMIN_TOKEN。'
        : '正在查看的点数需先切换到其他周期才能删除。'
    list.classList.toggle('pmOnline', data.online)
    find('.pmHint').textContent =
      (!data.online && data.items.length ? '行情源未连接，暂停累计。' : '') +
      '关闭网页后仍会累计，保留最近 600 根，含未收线。' +
      (data.items.length ? hint : '')
    const scroll = list.scrollTop
    list.replaceChildren()
    if (!data.items.length)
      list.textContent = '当前品种还没有常驻点数，添加后开始累计。'
    for (const row of data.items) {
      const active = row.frame === current
      const line = document.createElement('div')
      line.className = 'pmRow' + (active ? ' pmCurrent' : '')
      line.innerHTML =
        '<b></b><span></span><button type="button"></button><button type="button">删除</button>'
      const [name, count, go, del] = line.children
      name.textContent = points(row.frame) + ' 点'
      name.title = data.online ? '行情源已连接' : '行情源未连接'
      count.textContent = row.count + ' 根'
      go.textContent = active ? '当前' : '切换'
      go.disabled = active
      go.onclick = () => choose(row.frame)
      del.disabled = active || row.viewers > 0 || data.access === 'readonly'
      del.title = row.viewers
        ? row.viewers + ' 个页面正在查看'
        : data.access === 'readonly'
          ? '远程删除需要管理口令'
          : '删除常驻点数'
      del.onclick = () => promptDelete(row)
      list.append(line)
    }
    list.scrollTop = scroll
    updateAction()
  }
  async function refresh() {
    if (!panel.open || target) return
    const version = ++revision
    try {
      const response = await fetch(url(), {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (version !== revision || !panel.open || target) return
      if (
        JSON.stringify(data) !== JSON.stringify(state) ||
        error.textContent.startsWith('列表刷新失败')
      )
        render(data)
    } catch {
      if (version !== revision || !panel.open || target) return
      if (!state) list.textContent = '常驻列表暂不可用'
      error.textContent = '列表刷新失败，稍后自动重试。'
    }
  }
  remove.onsubmit = async (e) => {
    e.preventDefault()
    if (!target || remove.inert) return
    remove.inert = list.inert = true
    const version = ++revision
    const headers = password.hidden
      ? {}
      : { Authorization: 'Bearer ' + password.value }
    password.value = ''
    try {
      const r = await fetch(url() + '&frame=' + encodeURIComponent(target), {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(8000),
      })
      const data = await r.json()
      if (version !== revision) return
      if (!r.ok) throw Error(data.error)
      cancel()
      render(data)
    } catch (err) {
      if (version === revision) error.textContent = err.message
    } finally {
      if (version === revision) remove.inert = list.inert = false
    }
  }
  remove.querySelector('button').onclick = () => {
    cancel()
    refresh()
  }
  find('.pmClose').onclick = () => panel.close()
  input.oninput = updateAction
  add.onsubmit = (e) => {
    e.preventDefault()
    const frame = 'P' + input.valueAsNumber
    if (acceptsFrame(asset, frame)) choose(frame)
  }
  panel.onclose = () => {
    revision++
    clearInterval(timer)
    cancel()
  }
  button.onclick = () => {
    state = null
    remove.inert = list.inert = false
    cancel()
    const last = points(current)
      ? current
      : localStorage.getItem('pulse.pointFrame')
    input.min = input.step = '1e-' + Math.min(6, asset.precision)
    input.value = points(last) && acceptsFrame(asset, last) ? points(last) : 50
    find('.pmAsset').textContent = asset.label + ' · ' + asset.symbol
    find('.pmUsage').textContent = find('.pmHint').textContent = ''
    list.textContent = '正在读取常驻点数…'
    updateAction()
    panel.showModal()
    input.select()
    refresh()
    timer = setInterval(refresh, 6000)
  }
  return (next, frame) => {
    asset = next
    current = frame
    button.hidden = !asset.channels?.includes('trade')
    button.classList.toggle('active', !!points(frame))
    button.textContent = points(frame) ? points(frame) + '点 ▾' : '点数 ▾'
  }
}
