import { examplePlugin, normalizePlugins } from './plugins.js'
export function pluginEditor(root, chart, update) {
  const section = document.createElement('section')
  section.className = 'pluginEditor'
  root.append(section)
  const node = (tag, text, parent = section) => {
    const el = document.createElement(tag)
    el.textContent = text || ''
    parent.append(el)
    return el
  }
  node('h3', 'JavaScript 自定义指标')
  node(
    'p',
    '最多 4 个指标，每个最多 8 条输出。代码只接收当前图表 OHLCV；计算在独立线程运行。',
  )
  let items = structuredClone(chart.visible.plugins || [])
  const toolbar = node('div')
  toolbar.className = 'pluginToolbar'
  const select = node('select', '', toolbar)
  const add = node('button', '＋ 新建', toolbar)
  const remove = node('button', '删除', toolbar)
  const exportButton = node('button', '导出', toolbar)
  const importButton = node('button', '导入', toolbar)
  const file = node('input')
  file.type = 'file'
  file.accept = '.json'
  file.hidden = true
  const title = node('input')
  title.placeholder = '指标名称'
  title.maxLength = 40
  title.setAttribute('aria-label', '指标名称')
  const enabledLabel = node('label', '在当前图表启用 ')
  const enabled = node('input', '', enabledLabel)
  enabled.type = 'checkbox'
  const pane = node('select')
  pane.setAttribute('aria-label', '指标位置')
  for (const [v, t] of [
    ['separate', '独立副图'],
    ['overlay', '主图叠加'],
  ]) {
    const o = node('option', t, pane)
    o.value = v
  }
  const workspace = node('div')
  workspace.className = 'pluginWorkspace'
  const codeColumn = node('div', '', workspace)
  const settingsColumn = node('div', '', workspace)
  settingsColumn.className = 'pluginSettings'
  settingsColumn.append(title, enabledLabel, pane)
  node('label', 'JavaScript · calculate', codeColumn)
  const code = node('textarea', '', codeColumn)
  code.className = 'pluginCode'
  code.spellcheck = false
  code.setAttribute('aria-label', 'JavaScript 指标代码')
  code.onkeydown = (e) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const a = code.selectionStart,
        b = code.selectionEnd
      code.setRangeText('  ', a, b, 'end')
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      apply.click()
    }
  }
  const controls = node('div', '', settingsColumn)
  controls.className = 'pluginParams'
  const advanced = node('details', '', settingsColumn)
  node('summary', '添加或修改参数名（JSON）', advanced)
  const params = node('textarea', '', advanced)
  params.rows = 2
  params.setAttribute('aria-label', '指标参数')
  function renderParams() {
    controls.replaceChildren()
    let values
    try {
      values = JSON.parse(params.value)
    } catch {
      return
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) return
    for (const [key, value] of Object.entries(values).slice(0, 20)) {
      if (!Number.isFinite(value)) continue
      const label = node('label', key, controls)
      const input = node('input', '', label)
      input.type = 'number'
      input.step = 'any'
      input.value = value
      input.oninput = () => {
        values[key] = input.valueAsNumber
        params.value = JSON.stringify(values, null, 2)
      }
    }
  }
  params.oninput = renderParams
  node('label', '输出样式', settingsColumn)
  const plots = node('div', '', settingsColumn)
  plots.className = 'pluginPlots'
  const addPlot = node('button', '＋ 输出', settingsColumn)
  function plotRow(p = {}) {
    if (plots.children.length >= 8) return
    const row = node('div', '', plots)
    const key = node('input', '', row)
    key.value = p.key || ''
    key.placeholder = '输出名'
    key.setAttribute('aria-label', '输出名')
    const type = node('select', '', row)
    for (const [v, t] of [
      ['line', '曲线'],
      ['histogram', '柱状图'],
    ]) {
      const o = node('option', t, type)
      o.value = v
    }
    type.value = p.type || 'line'
    const color = node('input', '', row)
    color.type = 'color'
    color.value = p.color || '#60a5fa'
    const width = node('select', '', row)
    for (const n of [1, 2, 3, 4]) {
      const o = node('option', n + ' px', width)
      o.value = n
    }
    width.value = p.width || 2
    node('button', '×', row).onclick = () => row.remove()
  }
  addPlot.onclick = () => plotRow()
  const apply = node('button', '保存并应用 · Ctrl/⌘ Enter')
  apply.className = 'pluginApply'
  const preview = node('output', '', codeColumn)
  preview.className = 'pluginPreview'
  let subscription
  const dialog = root.closest('dialog')
  dialog?.addEventListener('close', () => subscription?.abort(), { once: true })
  const notice = node('p')
  notice.setAttribute('role', 'status')
  const help = node('details')
  node('summary', '插件 API 与状态规则', help)
  node(
    'pre',
    'return { calculate({ bar, history, state, params, ta }) {\n  return { outputName: 数值或null };\n}}\n\nhistory：最多600根，含当前K线；时间为UTC秒。\nstate：保存递推值，每次从上一根已收盘状态恢复。\nta.sma(values, n) / ta.ema(value, previous, n)\nta.ref(values, n=1)\n\n支持JavaScript函数、循环和递归。递推状态请全部放入state，\n不要使用模块闭包变量累积；重新加载历史时从头计算。\n运行错误显示在图表顶部。导入后默认禁用。',
    help,
  )
  const selected = () => items.find((x) => x.id === select.value)
  function refresh(id) {
    select.replaceChildren()
    for (const x of items) {
      const o = node('option', x.name, select)
      o.value = x.id
    }
    if (id) select.value = id
    load()
  }
  function load() {
    const x = selected()
    subscription?.abort()
    preview.textContent = ''
    if (x?.enabled) {
      subscription = new AbortController()
      chart.watchPlugin(
        x.id,
        (text) => {
          preview.textContent = text || '等待行情计算…'
        },
        subscription.signal,
      )
    }
    for (const el of [
      title,
      enabled,
      pane,
      code,
      params,
      apply,
      remove,
      exportButton,
      addPlot,
    ])
      el.disabled = !x
    title.value = x?.name || ''
    enabled.checked = !!x?.enabled
    pane.value = x?.pane || 'separate'
    code.value = x?.source || ''
    params.value = JSON.stringify(x?.params || {}, null, 2)
    renderParams()
    advanced.open = false
    plots.replaceChildren()
    for (const p of x?.plots || []) plotRow(p)
    notice.textContent = x
      ? '编辑后点击保存并应用。切换指标会放弃未保存的编辑。'
      : '新建指标开始编写，或导入 JSON 文件。'
  }
  select.onchange = load
  add.onclick = () => {
    if (items.length >= 4) {
      notice.textContent = '每张图最多 4 个自定义指标'
      return
    }
    const x = {
      id: crypto.getRandomValues(new Uint32Array(4)).join('-'),
      name: '双 EMA 动量',
      enabled: false,
      pane: 'separate',
      source: examplePlugin,
      params: { fast: 12, slow: 26, signal: 9 },
      plots: [
        { key: 'dif', type: 'line', color: '#60a5fa', width: 2 },
        { key: 'signal', type: 'line', color: '#fbbf24', width: 2 },
        { key: 'histogram', type: 'histogram', color: '#34d399', width: 2 },
      ],
    }
    items.push(x)
    refresh(x.id)
  }
  apply.onclick = () => {
    try {
      const p = JSON.parse(params.value)
      if (
        !p ||
        Array.isArray(p) ||
        typeof p !== 'object' ||
        Object.keys(p).length > 20 ||
        Object.entries(p).some(
          ([k, v]) => !/^[a-zA-Z_]\w{0,31}$/.test(k) || !Number.isFinite(v),
        )
      )
        throw Error('参数须为最多20个有效名称与有限数值')
      if (
        !title.value.trim() ||
        !code.value.trim() ||
        code.value.length > 32768
      )
        throw Error('请填写名称和代码，代码最多32768 个字符')
      const outputs = [...plots.children].map((row) => {
        const [k, t, c, w] = row.children
        return {
          key: k.value.trim(),
          type: t.value,
          color: c.value,
          width: +w.value,
        }
      })
      if (
        !outputs.length ||
        outputs.some((p) => !/^[a-zA-Z_]\w{0,31}$/.test(p.key)) ||
        new Set(outputs.map((p) => p.key)).size !== outputs.length
      )
        throw Error('输出名须有效且不重复，至少配置一条输出')
      Object.assign(selected(), {
        name: title.value.trim(),
        source: code.value,
        params: p,
        pane: pane.value,
        enabled: enabled.checked,
        plots: outputs,
      })
      const saved = update({ plugins: items })
      chart.retryPlugins()
      refresh(select.value)
      notice.textContent =
        saved === false
          ? '本次更改已生效，但本机保存失败'
          : '已应用；启用后在图表查看结果，计算错误会显示在图表顶部。'
    } catch (e) {
      notice.textContent = e.message
    }
  }
  remove.onclick = () => {
    items = items.filter((x) => x.id !== select.value)
    update({ plugins: items })
    refresh()
  }
  exportButton.onclick = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, plugin: selected() }, null, 2)], {
        type: 'application/json',
      }),
    )
    const a = node('a')
    a.href = url
    a.download = 'pulse-indicator.json'
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  importButton.onclick = () => file.click()
  file.onchange = async () => {
    try {
      if (items.length >= 4) throw Error('每张图最多4个指标')
      const f = file.files[0]
      if (!f || f.size > 262144) throw Error('文件不得超过256 KiB')
      const data = JSON.parse(await f.text())
      if (data.version !== 1) throw Error('不支持的指标文件版本')
      const [x] = normalizePlugins([data.plugin])
      if (!x || !x.plots.length) throw Error('指标文件格式无效')
      x.id = crypto.getRandomValues(new Uint32Array(4)).join('-')
      x.enabled = false
      items.push(x)
      update({ plugins: items })
      refresh(x.id)
    } catch (e) {
      notice.textContent = e.message
    } finally {
      file.value = ''
    }
  }
  refresh()
}
