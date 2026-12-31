export function shortcuts(run) {
  const key = 'pulse.shortcuts.v1'
  let bindings = {}
  try {
    bindings = JSON.parse(localStorage.getItem(key)) || {}
  } catch {}
  bindings.closePos ??= bindings.closeLong || bindings.closeShort || ''
  delete bindings.closeLong
  delete bindings.closeShort
  const combo = (e) =>
    (e.altKey ? 'Alt+' : '') +
    (e.ctrlKey ? 'Ctrl+' : '') +
    (e.shiftKey ? 'Shift+' : '') +
    e.code.slice(3)
  const valid = (e) =>
    !e.metaKey && (e.altKey || e.ctrlKey) && /^Key[A-Z]$/.test(e.code)
  for (const [id, name] of Object.entries({
    buy: '开多 / 买入',
    sell: '开空 / 卖出',
    closePos: '平仓',
    submit: '提交当前委托',
    lock: '锁定交易',
  })) {
    const label = document.createElement('label')
    const input = document.createElement('input')
    input.readOnly = true
    input.placeholder = '未绑定'
    input.value = bindings[id] || ''
    input.id = 'bind-' + id
    input.onkeydown = (e) => {
      if (e.key === 'Tab' || e.key === 'Escape') return
      e.preventDefault()
      const next = ['Backspace', 'Delete'].includes(e.key)
        ? ''
        : valid(e)
          ? combo(e)
          : null
      if (next === null) return
      const notice = document.getElementById('deskNotice')
      if (
        next &&
        Object.entries(bindings).some(([k, v]) => v === next && k !== id)
      ) {
        notice.textContent = '此快捷键已被使用'
        return
      }
      bindings[id] = input.value = next
      localStorage.setItem(key, JSON.stringify(bindings))
      notice.textContent = '快捷键已保存'
    }
    label.append(name, input)
    document.getElementById('bindings').append(label)
  }
  document.addEventListener('keydown', (e) => {
    if (
      !valid(e) ||
      e.repeat ||
      e.isComposing ||
      e.defaultPrevented ||
      document.querySelector('dialog[open]') ||
      e.target.closest('input,textarea,[contenteditable]')
    )
      return
    const id = Object.keys(bindings).find((k) => bindings[k] === combo(e))
    if (id) {
      e.preventDefault()
      run(id)
    }
  })
}
