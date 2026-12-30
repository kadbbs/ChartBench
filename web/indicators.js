const indicators = {
  ma7: '移动平均线 MA7',
  ma25: '移动平均线 MA25',
  ma99: '移动平均线 MA99',
  vol: '成交量 VOL',
  macd: 'MACD (12, 26, 9)',
}
const storageKey = 'chart.visibility.v1'

export function loadVisibility(key = storageKey) {
  let saved
  try {
    saved = JSON.parse(localStorage.getItem(key))
  } catch {}
  return Object.fromEntries(
    [...Object.keys(indicators), 'grid'].map((key) => [
      key,
      saved?.[key] !== false,
    ]),
  )
}

export function indicatorPanel(container, chart, settings = false) {
  const inputs = new Map()
  const all = document.createElement('button')
  all.type = 'button'
  all.className = 'toggleIndicators'
  container.replaceChildren(all)
  const keys = Object.keys(indicators)
  const anyVisible = () => keys.some((k) => chart.visible[k])
  function sync() {
    for (const [key, input] of inputs) input.checked = chart.visible[key]
    all.textContent = anyVisible() ? '隐藏全部指标' : '显示全部指标'
  }
  function update(changes) {
    chart.setVisibility(changes)
    sync()
    try {
      localStorage.setItem(
        chart.visibilityKey || storageKey,
        JSON.stringify(chart.visible),
      )
    } catch {}
  }
  all.onclick = () => {
    const show = !anyVisible()
    update(Object.fromEntries(keys.map((k) => [k, show])))
  }
  for (const [key, name] of Object.entries(
    settings ? { ...indicators, grid: '显示网格' } : indicators,
  )) {
    const label = document.createElement('label')
    label.textContent = name
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.name = key
    input.onchange = () => update({ [key]: input.checked })
    inputs.set(key, input)
    label.append(input)
    container.append(label)
  }
  sync()
}
