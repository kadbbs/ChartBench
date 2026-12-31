const $ = (id) => document.getElementById(id)
const modes = {
  off: '关闭',
  maker: '提前挂单 · Post Only',
  trailing: '追踪止盈 · 市价',
  market: '触发市价',
  limit: '触发限价',
}
const units = {
  percent: '价格 %',
  price: '指定价格',
  distance: '固定价差',
  amount: '盈亏 USDT',
  atr: 'ATR 倍数',
  risk: 'R 倍数',
}
function options(map, exclude) {
  return Object.entries(map)
    .filter(
      ([k]) => k !== exclude && !(exclude === 'maker' && k === 'trailing'),
    )
    .map(([k, v]) => '<option value="' + k + '">' + v + '</option>')
    .join('')
}
export function guardPanel(chart, invoke, context, redraw) {
  const key = (direction) => {
    const { mode, asset, side } = context()
    return ['protect.v1', mode || 'demo', asset.id, direction ?? side].join('.')
  }
  const defaults = () => ({
    tp: { mode: 'off', trigger: 'market', unit: 'percent', share: 100 },
    sl: { mode: 'off', trigger: 'market', unit: 'percent' },
  })
  function read(direction) {
    try {
      return JSON.parse(localStorage.getItem(key(direction))) || defaults()
    } catch {
      return defaults()
    }
  }
  let draft = [],
    seq = 0
  const fields = (id, extra = false) => `<div class="legRow" id="${id}row">
    <span>${extra ? 'TP' + id.slice(-1) : '距离'}</span>
    <select aria-label="${id} 单位" id="${id}unit">${options(units, id === 'sl' ? 'risk' : '')}</select>
    <input aria-label="${id} 距离" id="${id}value" inputmode="decimal" placeholder="${extra ? '选填' : '正数'}">
    ${id === 'sl' ? '' : '<span class="share"><input type="number" min="1" max="100" aria-label="' + id + ' 比例" id="' + id + 'share">%</span>'}
    </div>`
  $('legs').innerHTML = ['tp', 'sl']
    .map(
      (id) => `<fieldset>
    <label><b class="${id === 'tp' ? 'up' : 'down'}">${id === 'tp' ? '止盈 TP' : '止损 SL'}</b>
    <select id="${id}mode">${options(modes, id === 'sl' ? 'maker' : '')}</select></label>
    <div id="${id}body">
      ${fields(id)}
      <label id="${id}triggerRow">触发依据<select id="${id}trigger"><option value="market">最新价</option><option value="mark">标记价格</option></select></label>
      <label id="${id}limitRow">触发后委托价<input id="${id}limit" inputmode="decimal" placeholder="USDT"></label>
      ${id === 'tp' ? '<label id="trailRow">激活后回撤 %<input id="tptrail" inputmode="decimal" placeholder="0.1 至 10"></label><div id="ladder">' + fields('tp2', true) + fields('tp3', true) + '<p>每档按已成交量向下取整，比例合计 ≤ 100%。分档距离递增。本机需保持在线，止盈可能因最小委托量或 Post Only 被拒。</p></div>' : ''}
      <p id="${id}hint">由交易所触发。市价有滑点，限价可能无法成交。</p>
    </div></fieldset>`,
    )
    .join('')
  function visibility() {
    for (const id of ['tp', 'sl']) {
      const mode = $(id + 'mode').value
      $(id + 'body').hidden = mode === 'off'
      $(id + 'triggerRow').hidden = $(id + 'hint').hidden = mode === 'maker'
      $(id + 'limitRow').hidden = mode !== 'limit'
      if (id === 'tp') {
        $('trailRow').hidden = mode !== 'trailing'
        $('tphint').textContent =
          mode === 'trailing'
            ? '成交后本机提交至交易所，请保持在线。激活后回撤触发市价平仓，可能滑点。'
            : '由交易所触发。市价有滑点，限价可能无法成交。'
      }
      if (id === 'tp')
        $('ladder').hidden = $('tpshare').parentElement.hidden =
          mode !== 'maker'
    }
    for (const input of $('legs').querySelectorAll('input'))
      input.disabled = !!input.closest('[hidden]')
  }
  for (const id of ['tp', 'sl']) $(id + 'mode').onchange = visibility
  function configure() {
    const p = read()
    const { asset, mode, side } = context()
    $('guardTitle').textContent =
      asset.symbol +
      (mode === 'live' ? ' 实盘' : ' 模拟盘') +
      (side === 'buy' ? ' · 开多' : ' · 开空')
    for (const id of ['tp', 'sl', 'tp2', 'tp3']) {
      const leg = p[id] ||
        p.tp.extra?.[+id.slice(-1) - 2] || { unit: 'percent' }
      for (const prop of [
        'unit',
        'value',
        'mode',
        'trigger',
        'limit',
        'share',
        'trail',
      ])
        if ($(id + prop)) $(id + prop).value = leg[prop] ?? ''
    }
    $('guardAlert').textContent = ''
    visibility()
    $('guardDialog').showModal()
  }
  $('protect').onclick = configure
  $('exitGuard').onclick = () => $('guardDialog').close()
  function save(p) {
    localStorage.setItem(key(), JSON.stringify(p))
    $('guardDialog').close()
    update()
  }
  $('clearGuard').onclick = () => save(defaults())
  $('guardForm').onsubmit = (e) => {
    e.preventDefault()
    try {
      const leg = (id) => {
        const obj = {}
        for (const prop of [
          'unit',
          'value',
          'mode',
          'trigger',
          'limit',
          'share',
          'trail',
        ])
          if ($(id + prop))
            obj[prop] =
              prop === 'share'
                ? Number($(id + prop).value)
                : $(id + prop).value.trim()
        if (
          obj.mode !== 'off' &&
          (!(Number(obj.value) > 0) ||
            (obj.mode === 'limit' && !(Number(obj.limit) > 0)))
        )
          throw Error('请填写正数距离及所需的执行价')
        return obj
      }
      const tp = leg('tp'),
        sl = leg('sl')
      if (tp.mode === 'trailing' && !(+tp.trail >= 0.1 && +tp.trail <= 10))
        throw Error('回撤比例须为 0.1% 至 10%')
      if (tp.mode === 'maker') {
        tp.extra = ['tp2', 'tp3']
          .filter((id) => $(id + 'value').value.trim())
          .map(leg)
        const shares = [tp, ...tp.extra].map((x) => x.share)
        if (shares.some((n) => !n) || shares.reduce((a, b) => a + b) > 100)
          throw Error('请填写每档平仓比例，合计不超过 100%')
      }
      if (
        tp.mode !== 'off' &&
        sl.mode === 'off' &&
        [tp, ...(tp.extra || [])].some((x) => x.unit === 'risk')
      )
        throw Error('R 倍数需要启用止损')
      save({ tp, sl })
    } catch (e) {
      $('guardAlert').textContent = e.message
    }
  }
  function selected(direction) {
    if (!direction && $('protect').hidden) return
    const p = read(direction)
    if (p.tp.mode !== 'off' || p.sl.mode !== 'off') return p
  }
  async function update() {
    const n = ++seq
    draft = []
    redraw()
    const p = selected()
    $('protect').textContent = p ? summary(p) + ' ›' : '＋ 预设止盈 / 止损'
    $('estimate').hidden = true
    const {
      busy,
      mode,
      frame,
      side,
      sizeMode,
      leverage,
      asset,
      orderType,
      bestPrice,
    } = context()
    if (
      (!p && sizeMode === 'base' && (!mode || asset.feed !== 'BITGET:PERP')) ||
      busy ||
      !side ||
      !$('qty').value
    )
      return
    const price =
      orderType === 'join'
        ? bestPrice
        : ['limit', 'post'].includes(orderType)
          ? $('price').value
          : ''
    if (!price && ['limit', 'post', 'join'].includes(orderType)) return
    try {
      const { tp, sl, targets, quantity, estimate } = await invoke('preview', {
        orderType,
        sizeMode,
        leverage,
        side,
        frame,
        price,
        qty: $('qty').value.trim(),
        positionMode: $('position').value,
        reduce: false,
        protection: p,
      })
      if (n !== seq) return
      const push = (code, price, index) => {
        if (price)
          draft.push({
            key: 'draft' + code + index,
            title: '预设 ' + code.toUpperCase() + (index + 1 || ''),
            price,
            color: code === 'tp' ? '#32c9a8' : '#ff7184',
            lineStyle: 1,
            code,
            index,
          })
      }
      push('sl', sl, -1)
      push('tp', tp, -1)
      targets.forEach((price, i) => push('tp', price, i))
      $('estimate').textContent = [
        sizeMode !== 'base' ? '预估 ' + quantity + ' ' + asset.base : '',
        p ? '可拖动预设线' : '',
        estimate,
      ]
        .filter(Boolean)
        .join(' · ')
      redraw()
    } catch (err) {
      if (n === seq) $('estimate').textContent = err.message
    }
    if (n === seq) $('estimate').hidden = !$('estimate').textContent
  }
  $('qty').oninput = $('price').oninput = update
  const plot = $('grid')
  let drag
  plot.addEventListener(
    'pointerdown',
    (e) => {
      if (
        context().busy ||
        !context().visible ||
        e.button !== 0 ||
        e.target.closest('.tradeChip') ||
        e.target.closest('.pane-draw') ||
        !chart.active().plot.contains(e.target)
      )
        return
      const y = e.clientY - chart.active().plot.getBoundingClientRect().top
      const target = draft.find((d) => {
        const at = chart.yForPrice(d.price)
        return at != null && Math.abs(y - at) < 6
      })
      if (!target) return
      e.stopPropagation()
      e.preventDefault()
      drag = { target, old: target.price }
      plot.setPointerCapture(e.pointerId)
    },
    true,
  )
  plot.addEventListener('pointermove', (e) => {
    if (!drag) return
    const price = chart.priceForY(
      e.clientY - chart.active().plot.getBoundingClientRect().top,
    )
    if (price > 0) {
      drag.target.price = price.toFixed(context().asset.precision)
      redraw()
    }
  })
  plot.addEventListener('pointercancel', () => {
    drag = null
    update()
  })
  plot.addEventListener('pointerup', () => {
    if (!drag) return
    const { target, old } = drag
    drag = null
    if (!draft.includes(target) || target.price === old) return
    const p = read()
    const part =
      target.index > 0 ? p.tp.extra[target.index - 1] : p[target.code]
    Object.assign(part, { unit: 'price', value: target.price })
    save(p)
  })
  function summary(p) {
    return '止盈 ' + modes[p.tp.mode] + ' · 止损 ' + modes[p.sl.mode]
  }
  return { selected, summary, update, lines: () => draft }
}
