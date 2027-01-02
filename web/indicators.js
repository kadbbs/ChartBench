import { trendControls } from './trend.js'
import { normalizePlugins } from './plugins.js'
import { pluginEditor } from './plugin-editor.js'
import { studies, settingsFor } from '../market/studies.js'
const storageKey = 'chart.visibility.v1'
const library = 'pulse.templates.v1'
function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key))
  } catch {
    return null
  }
}
export function loadVisibility(key = storageKey, saved = read(key)) {
  const config = {}
  const result = {
    config,
    grid: saved?.grid !== false,
    plugins: normalizePlugins(saved?.plugins),
  }
  for (const k of Object.keys(studies)) {
    result[k] =
      typeof saved?.[k] === 'boolean'
        ? saved[k]
        : ['ma7', 'ma25', 'ma99', 'vol', 'macd'].includes(k)
    config[k] = settingsFor(k, saved?.config?.[k])
  }
  return result
}
export function indicatorPanel(container, chart, settings = false) {
  container.replaceChildren()
  const root = document.createElement('div')
  root.className = 'studyPanel'
  container.append(root)
  function node(parent, type, text = '') {
    const n = document.createElement(type)
    n.textContent = text
    parent.append(n)
    return n
  }
  const bar = node(root, 'div')
  bar.className = 'studyBar'
  const select = node(bar, 'select')
  select.title = '载入指标模板'
  const list = () => {
    const a = read(library)
    return Array.isArray(a) ? a : []
  }
  function refresh(name = '') {
    select.replaceChildren()
    node(select, 'option', '指标模板').value = ''
    for (const t of list()) node(select, 'option', t.name).value = t.name
    select.value = name
  }
  refresh()
  const name = node(bar, 'input')
  name.placeholder = '模板名称'
  name.maxLength = 24
  const save = node(bar, 'button', '保存'),
    del = node(bar, 'button', '删除'),
    reset = node(bar, 'button', '默认')
  const notice = node(root, 'small')
  const all = node(root, 'button')
  all.className = 'toggleIndicators'
  const keys = Object.keys(studies)
  const sync = () => {
    all.textContent = keys.some((k) => chart.visible[k])
      ? '隐藏全部指标'
      : '显示全部指标'
  }
  function update(changes) {
    const before = chart.profile()
    chart.setVisibility(changes)
    if (before !== chart.profile()) chart.onStudies?.()
    sync()
    try {
      localStorage.setItem(
        chart.visibilityKey || storageKey,
        JSON.stringify(chart.visible),
      )
    } catch {
      notice.textContent = '本机设置保存失败'
      return false
    }
  }
  all.onclick = () => {
    const show = !keys.some((k) => chart.visible[k])
    update(Object.fromEntries(keys.map((k) => [k, show])))
    for (const input of root.querySelectorAll('.studyRow input[type=checkbox]'))
      input.checked = chart.visible[input.name]
  }
  sync()
  function apply(data) {
    update(loadVisibility(null, data))
    indicatorPanel(container, chart, settings)
  }
  select.onchange = () => {
    const t = list().find((x) => x.name === select.value)
    if (!t) return
    apply(t.value)
    container.querySelector('select').value = t.name
    container.querySelector('.studyBar input').value = t.name
  }
  function write(items, label) {
    try {
      localStorage.setItem(library, JSON.stringify(items))
      refresh(name.value)
      notice.textContent = label
    } catch {
      notice.textContent = '保存失败，请检查本机存储'
    }
  }
  save.onclick = () => {
    name.value = name.value.trim()
    if (!name.value) {
      notice.textContent = '请输入模板名称'
      return
    }
    write(
      [
        ...list().filter((t) => t.name !== name.value),
        { name: name.value, value: chart.visible },
      ],
      '已保存 · ' + name.value,
    )
  }
  del.onclick = () => {
    const id = select.value
    if (!id) {
      notice.textContent = '请先选择模板'
      return
    }
    name.value = ''
    write(
      list().filter((t) => t.name !== id),
      '已删除 · ' + id,
    )
  }
  reset.onclick = () => apply({})
  for (const k of [...keys, ...(settings ? ['grid'] : [])]) {
    const row = node(root, 'div')
    row.className = 'studyRow'
    const label = node(row, 'label'),
      check = node(label, 'input')
    check.type = 'checkbox'
    check.name = k
    check.checked = chart.visible[k]
    check.onchange = () => update({ [k]: check.checked })
    node(label, 'span', studies[k]?.[0] ?? '网格')
    if (k === 'grid') continue
    const opt = structuredClone(chart.visible.config[k])
    const set = () => update({ config: { ...chart.visible.config, [k]: opt } })
    if (k === 'combo' || k === 'stc') {
      trendControls(row, k, opt, node, set, notice)
      continue
    }
    const fields = node(row, 'div')
    const params = {
      boll: ['周期', '标准差倍数'],
      kdj: ['周期', 'K 平滑', 'D 平滑'],
      macd: ['快线', '慢线', '信号'],
      vwap: ['滚动周期'],
    }
    opt.params.forEach((v, i) => {
      const x = node(fields, 'input')
      x.type = 'number'
      x.value = v
      x.name = k + '-' + i
      x.title = params[k]?.[i] ?? '周期'
      const mult = k === 'boll' && i === 1
      x.min = x.step = mult ? '0.1' : '1'
      x.max = mult ? '10' : '500'
      x.onchange = () => {
        if (!x.value || !x.validity.valid) {
          x.value = opt.params[i]
          notice.textContent = x.title + ' 范围 ' + x.min + '–' + x.max
          return
        }
        opt.params[i] = +x.value
        set()
      }
    })
    const palette = node(row, 'div')
    opt.colors.forEach((v, i) => {
      const x = node(palette, 'input')
      x.type = 'color'
      x.value = v
      x.title = (
        { macd: ['DIF', 'DEA', '正柱', '负柱'], vol: ['涨', '跌'] }[k]?.[i] ??
        studies[k][2][i]
      ).toUpperCase()
      x.onchange = () => {
        opt.colors[i] = x.value
        set()
      }
    })
    if (k !== 'vol') {
      const width = node(row, 'select')
      width.title = '线宽'
      for (const w of [1, 2, 3, 4]) node(width, 'option', w + ' px').value = w
      width.value = opt.width
      width.onchange = () => {
        opt.width = +width.value
        set()
      }
    }
  }
  const tabs = document.createElement('div')
  tabs.className = 'pluginTabs'
  for (const [label, custom] of [
    ['内置指标', false],
    ['自定义 JavaScript', true],
  ]) {
    const button = document.createElement('button')
    button.textContent = label
    button.type = 'button'
    button.onclick = () => {
      root.classList.toggle('customMode', custom)
      for (const b of tabs.children) b.classList.toggle('active', b === button)
    }
    if (!custom) button.classList.add('active')
    tabs.append(button)
  }
  root.prepend(tabs)
  pluginEditor(root, chart, update)
  node(root, 'small', 'VWAP 使用滚动周期 · 参数和样式仅应用于当前图表')
}
