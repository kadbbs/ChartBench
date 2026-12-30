export function remaining(open, interval, now) {
  const left = open + interval - Math.floor(now / 1000)
  if (!(left > 0 && left <= interval)) return null
  const parts = [Math.floor(left / 60) % 60, left % 60]
  if (left >= 3600) parts.unshift(Math.floor(left / 3600))
  return {
    text: parts.map((part) => String(part).padStart(2, '0')).join(':'),
    urgent: left <= 10,
  }
}

// The chart stacks nearby price labels even when their lines coincide.
export function countdownTop(y, height, levels) {
  let below = y + 10,
    above = y - 28
  const sorted = levels
    .filter((v) => v != null && v >= 0 && v < height)
    .sort((a, b) => a - b)
  for (const v of sorted) {
    if (v >= y - 19 && v < below + 28) below = Math.max(v + 10, below + 19)
  }
  if (below + 18 <= height) return below
  for (let i = sorted.length - 1; i >= 0; i--) {
    const v = sorted[i]
    if (v <= y + 19 && v > above - 10) above = Math.min(v - 28, above - 19)
  }
  return above >= 0 ? above : null
}

// Only the text changes on the clock. Chart redraws drive geometry separately.
export function countdown(plot, geometry) {
  const node = document.createElement('div')
  node.className = 'barCountdown'
  node.hidden = true
  node.title = '本根 K 线剩余时间'
  plot.append(node)
  let timer, start, span
  function position() {
    if (!node.textContent || plot.hidden) return
    const { y, height, right, levels } = geometry()
    const top =
      y == null || y < 0 || y >= height || height < 40
        ? null
        : countdownTop(y, height, levels)
    if (node.hidden !== (top == null)) node.hidden = top == null
    if (node.hidden) return
    node.style.top = Math.round(top) + 'px'
    node.style.width = right + 'px'
  }
  function tick() {
    clearTimeout(timer)
    const now = Date.now()
    const value = remaining(start, span, now)
    if (!value || document.hidden || plot.hidden) {
      node.hidden = true
      node.textContent = ''
      return
    }
    node.textContent = value.text
    node.classList.toggle('urgent', value.urgent)
    position()
    timer = setTimeout(tick, 1000 - (now % 1000))
  }
  document.addEventListener('visibilitychange', tick)
  new MutationObserver(tick).observe(plot, { attributeFilter: ['hidden'] })
  return {
    position,
    set(open, interval) {
      start = open
      span = interval
      tick()
    },
  }
}
