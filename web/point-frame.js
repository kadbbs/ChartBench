import { points, acceptsFrame } from '../market/frames.js'

export function pointControl(container, select) {
  const button = document.createElement('button')
  button.id = 'pointFrame'
  button.title = '按开盘价的涨跌点数收线'
  container.append(button)
  const dialog = document.createElement('dialog')
  dialog.className = 'pointSettings'
  dialog.innerHTML = `<form>
  <b>点数 K 线</b>
  <p>从开盘价上涨或下跌指定价差后收线，保留影线。<br>实时成交开始累计，跨档时按边界补线。</p>
  <label>每根点数 <input required type="number" max="1000000" aria-label="每根点数"></label>
  <footer><button type="button">取消</button><button type="submit" class="active">应用</button></footer>
  </form>`
  document.body.append(dialog)
  const input = dialog.querySelector('input')
  let current,
    last = localStorage.getItem('pulse.pointFrame') || 'P50'
  button.onclick = () => {
    input.min = input.step = '1e-' + Math.min(6, current.precision)
    input.value = acceptsFrame(current, last) ? points(last) : 50
    dialog.showModal()
    input.select()
  }
  dialog.querySelector('button').onclick = () => dialog.close()
  dialog.querySelector('form').onsubmit = (e) => {
    e.preventDefault()
    const frame = 'P' + input.valueAsNumber
    if (!acceptsFrame(current, frame)) return
    last = frame
    localStorage.setItem('pulse.pointFrame', frame)
    dialog.close()
    select(frame)
  }
  return (asset, frame) => {
    current = asset
    button.hidden = !asset.channels?.includes('trade')
    if (points(frame)) last = frame
    button.classList.toggle('active', !!points(frame))
    button.textContent = points(frame) ? points(frame) + '点 ▾' : '点数 ▾'
  }
}
