import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { seconds } from './engine.js'

export const messages = {
  auth: '快期账号或密码验证失败，请重新输入。',
  contract: '无法订阅合约，请检查代码、大小写及行情权限。',
  service: '天勤服务连接失败，请检查网络或稍后重试。',
  sdk: '无法启动天勤 SDK，请检查服务端 Python 环境。',
  timeout: '天勤连接超时，请稍后重试。',
}

export class Tianqin {
  intervals = ['1m', '5m', '15m', '30m', '1H', '1Dutc']
  channels = ['book']
  pending = new Map()
  books = new Map()
  watching = new Set()
  login(credentials, onExit) {
    return new Promise((resolve, reject) => {
      const python =
        process.env.TQ_PYTHON ||
        fileURLToPath(new URL('../.venv/bin/python', import.meta.url))
      const child = (this.child = spawn(
        python,
        ['-u', fileURLToPath(new URL('./tq_worker.py', import.meta.url))],
        {
          stdio: ['pipe', 'pipe', 'ignore'],
          env: {
            ...process.env,
            OPENBLAS_NUM_THREADS: '1',
            OMP_NUM_THREADS: '1',
          },
        },
      ))
      const timer = setTimeout(() => fail('timeout'), 45000)
      const fail = (reason) => {
        if (this.closed) return
        clearTimeout(timer)
        this.close()
        reject(new Error(messages[reason] || messages.service))
        onExit()
      }
      child.on('error', () => fail('sdk'))
      child.on('exit', () => fail(this.emit ? 'service' : 'sdk'))
      child.stdin.on('error', () => fail('service'))
      const lines = createInterface({ input: child.stdout })
      lines.on('line', (line) => {
        if (this.closed) return
        try {
          const data = JSON.parse(line)
          if (data.error) return fail(data.error)
          if (data.added) {
            this.adding?.(data.added)
            return
          }
          if (data.products) {
            clearTimeout(timer)
            resolve({
              source: this,
              venue: 'TQ',
              market: 'FUTURES',
              label: '天勤期货',
              products: data.products,
            })
          } else if (!this.emit) {
            // Several complete packets can arrive in one IPC read.
            this.early ??= []
            this.early.push(data)
          } else this.receive(data)
        } catch {
          fail('service')
        }
      })
      child.stdin.write(JSON.stringify(credentials) + '\n')
      credentials = null
      this.cancel = () => fail('service')
    })
  }
  add(symbols) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.adding = null
        reject(new Error(messages.timeout))
      }, 30000)
      this.adding = (products) => {
        clearTimeout(timeout)
        this.adding = null
        if (!products.length) return reject(new Error(messages.contract))
        resolve(products)
      }
      this.write({ op: 'add', symbols })
    })
  }
  connect(emit) {
    this.emit = emit
    emit('online', null, true)
    for (const data of this.early ?? []) this.receive(data)
    this.early = null
    return (symbol, kind, enabled) => {
      if (kind === 'book') {
        if (enabled) {
          this.watching.add(symbol)
          if (this.books.has(symbol))
            emit('book', symbol, this.books.get(symbol))
        } else this.watching.delete(symbol)
      } else if (!enabled && kind !== 'ticker')
        this.write({ op: 'stop', symbol, frame: kind })
    }
  }
  write(command) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(command) + '\n')
  }
  history(symbol, frame) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Session closed'))
      const key = symbol + ':' + frame
      const timer = setTimeout(() => {
        this.pending.delete(key)
        this.write({ op: 'stop', symbol, frame })
        reject(new Error('K-line timeout'))
      }, 45000)
      this.pending.set(key, { resolve, reject, timer })
      this.write({ op: 'start', symbol, frame, seconds: seconds[frame] })
    })
  }
  receive({ symbol, frame, bars, patch, tick, book }) {
    if (tick) this.emit('ticker', symbol, tick)
    if (book) {
      this.books.set(symbol, book)
      if (this.watching.has(symbol)) this.emit('book', symbol, book)
    }
    if (bars) {
      const key = symbol + ':' + frame
      const request = this.pending.get(key)
      if (!request) return
      clearTimeout(request.timer)
      this.pending.delete(key)
      if (bars.length) request.resolve(bars)
      else {
        this.write({ op: 'stop', symbol, frame })
        request.reject(new Error('Empty K-line data'))
      }
    }
    if (patch) for (const bar of patch) this.emit(frame, symbol, bar)
  }
  close() {
    this.closed = true
    this.adding?.([])
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('Session closed'))
    }
    this.pending.clear()
    this.child?.kill()
  }
}
