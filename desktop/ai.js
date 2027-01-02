export function aiPanel(api) {
  const $ = (id) => document.getElementById(id)
  const dialog = $('aiDialog')
  const labels = {
    market: '行情',
    account: '账户',
    review: '复盘',
    chart: '图表',
    capture: '截图',
  }
  const time = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false })
  const actions = {
    grant: '创建授权',
    revoke: '撤销授权',
    'tools.list': '读取工具清单',
  }
  const status = {
    issued: '已授权',
    revoked: '已撤销',
    ok: '成功',
    FORBIDDEN: '权限不足',
    CHART_BUSY: '图表操作中，请稍后重试',
    CHART_CHANGED: '品种或周期已变化',
    CHART_NOT_READY: '等待图表就绪',
    INVALID_ARGUMENTS: '参数无效',
  }
  let running = false
  const scopes = [
    ...document.querySelectorAll('#aiScopes input,#aiChartScopes input'),
  ]
  function render({ url, mode, clients, history, auditError }) {
    running = !!url
    $('aiOpen').classList.toggle('active', running)
    $('aiOpen').textContent = running ? 'AI · ' + clients.length : 'AI 接入'
    $('aiToggle').textContent = running ? '停用并撤销全部' : '开启本机服务'
    $('aiAccess').hidden = !running
    $('aiUrl').textContent = url ? url + '/mcp' : '服务已关闭'
    $('aiMode').textContent =
      mode === 'live' ? '实盘' : mode ? '模拟盘' : '未连接'
    for (const input of scopes.filter((input) =>
      ['account', 'review'].includes(input.value),
    )) {
      input.disabled = !mode
      if (!mode) input.checked = false
    }
    $('aiClients').replaceChildren(
      ...clients.map((c) => {
        const row = document.createElement('div')
        row.className = 'aiRow aiClient'
        const text = document.createElement('span')
        text.textContent =
          c.label +
          ' · ' +
          c.scopes.map((s) => labels[s]).join(' / ') +
          '\n' +
          time(c.expires) +
          ' 到期 · ' +
          (c.lastSeen ? '最近访问 ' + time(c.lastSeen) : '尚未连接')
        row.append(text)
        for (const [action, label] of [
          ['config', '复制 MCP 配置'],
          ['copy', '复制令牌'],
          ['revoke', '撤销'],
        ]) {
          const button = document.createElement('button')
          button.textContent = label
          button.onclick = () => run(action, { id: c.id })
          row.append(button)
        }
        return row
      }),
    )
    $('aiHistory').replaceChildren(
      ...history.map((row) => {
        const line = document.createElement('div')
        line.textContent = [
          time(row.time),
          row.label,
          actions[row.action] ?? row.action,
          status[row.status] ?? row.status,
        ].join(' · ')
        return line
      }),
    )
    if (!history.length) $('aiHistory').textContent = '暂无记录'
    if (auditError)
      $('aiMessage').textContent = '审计文件写入失败，请检查本机文件权限'
  }
  async function run(action, data) {
    const value = await api.ai(action, data)
    if (action !== 'state')
      $('aiMessage').textContent =
        value.error ||
        (['copy', 'config'].includes(action)
          ? '已复制，内容含访问令牌，请仅粘贴至可信客户端配置。'
          : '')
    if (!value.error) render(value)
  }
  $('aiOpen').onclick = () => {
    dialog.showModal()
    run('state')
  }
  $('aiClose').onclick = () => dialog.close()
  $('aiToggle').onclick = () => run(running ? 'stop' : 'start')
  $('aiGrant').onclick = () =>
    run('grant', {
      label: $('aiLabel').value,
      minutes: Number($('aiTime').value),
      scopes: scopes
        .filter((input) => input.checked)
        .map((input) => input.value),
    })
  api.aiChanged((historyOnly) => {
    if (!historyOnly || dialog.open) run('state')
  })
}
