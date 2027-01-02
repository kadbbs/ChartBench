import { pluginRuntime } from '../market/plugin-runtime.js'
// This page has an opaque sandbox origin. Its Worker inherits a no-network CSP.
let worker, timer
const send = (packet) => parent.postMessage(packet, '*')
addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.type !== 'calculate') return
  clearTimeout(timer)
  if (data.reset) {
    worker?.terminate()
    const code = `const runtimeFactory = ${pluginRuntime.toString()};
let runtime;
onmessage = ({data}) => { try {
  if (data.reset) runtime = runtimeFactory(data.source, data.params);
  const points = runtime.update(data.bars, data.full);
  postMessage({id:data.id, points, full:data.full});
} catch(e) { postMessage({id:data.id, error:String(e.message).slice(0,500)}); } };`
    const url = URL.createObjectURL(
      new Blob([code], { type: 'text/javascript' }),
    )
    worker = new Worker(url)
    URL.revokeObjectURL(url)
  }
  if (!worker) return
  worker.onmessage = ({ data: result }) => {
    clearTimeout(timer)
    send(result)
  }
  worker.onerror = () => {
    clearTimeout(timer)
    worker.terminate()
    send({ id: data.id, error: '指标执行失败' })
  }
  timer = setTimeout(() => {
    worker.terminate()
    send({ id: data.id, error: '计算超过 1500 ms，已停止；请修改后重新应用' })
  }, 1500)
  worker.postMessage(data)
})
send({ ready: true })
