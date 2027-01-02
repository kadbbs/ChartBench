import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { acceptsFrame, points } from './frames.js'
import { Series } from './indicators.js'

function candle({ time, open, high, low, close, volume }) {
  return { time, open, high, low, close, volume }
}

// Only public Web markets are registered here. A resident group owns the trade
// subscription even when there are no Gateway clients or custom study profiles.
export class PointStore {
  entries = new Map()
  constructor(hubs, dir, limit = 32) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw Error('POINT_LIMIT must be a positive integer')
    this.hubs = hubs
    this.dir = dir
    this.limit = limit
  }
  file(id, frame) {
    return id.replaceAll(':', '-') + '-' + frame + '.json'
  }
  async restore() {
    await mkdir(this.dir, { recursive: true })
    for (const file of (await readdir(this.dir)).sort()) {
      if (!file.endsWith('.json')) continue
      try {
        const { id, frame, bars, last, ids } = JSON.parse(
          await readFile(join(this.dir, file), 'utf8'),
        )
        const asset = this.hubs.get(id)?.engine.instruments.get(id)
        if (
          !asset ||
          !points(frame) ||
          !acceptsFrame(asset, frame) ||
          file !== this.file(id, frame)
        )
          throw Error('unknown point frame')
        if (
          !Array.isArray(bars) ||
          bars.length > 600 ||
          !Number.isSafeInteger(last) ||
          last < 0 ||
          !Array.isArray(ids) ||
          ids.length > 2048
        )
          throw Error('invalid point snapshot')
        const series = new Series()
        for (const raw of bars) {
          const bar = candle(raw)
          if (
            !Object.values(bar).every(Number.isFinite) ||
            bar.time <= (series.rows.at(-1)?.time ?? 0) ||
            bar.low <= 0 ||
            bar.volume < 0 ||
            bar.high < Math.max(bar.open, bar.close) ||
            bar.low > Math.min(bar.open, bar.close)
          )
            throw Error('invalid point candle')
          series.update(bar)
        }
        if (!this.ensure(id, frame, { series, last, ids }))
          throw Error('POINT_LIMIT reached')
      } catch (error) {
        console.warn('Point restore', file, error.message)
      }
    }
  }
  ensure(id, frame, saved) {
    const engine = this.hubs.get(id)?.engine
    const asset = engine?.instruments.get(id)
    if (!points(frame) || !acceptsFrame(asset, frame)) return false
    const file = this.file(id, frame)
    if (this.entries.has(file)) return !this.entries.get(file).deleting
    if (this.entries.size >= this.limit) return false
    engine.activate(asset.feed)
    const group = engine.group(id, frame)
    group.resident = true
    if (saved) {
      group.series = saved.series
      const { points } = group
      points.last = saved.last
      points.ids = new Set(saved.ids)
      const tail = saved.series.rows.at(-1)
      if (tail) points.bar = candle(tail.out)
    }
    const entry = { group, written: saved ? group.series.rows.at(-1) : null }
    this.entries.set(file, entry)
    if (!saved) this.save(file, entry)
    return true
  }
  list(id) {
    const items = []
    for (const { group, deleting } of this.entries.values()) {
      if (group.id !== id || deleting) continue
      items.push({
        frame: group.frame,
        count: group.series.rows.length,
        viewers: group.refs,
      })
    }
    items.sort((a, b) => points(a.frame) - points(b.frame))
    return { items, used: this.entries.size, limit: this.limit }
  }
  async remove(id, frame) {
    const file = this.file(id, frame)
    const entry = this.entries.get(file)
    if (!entry || entry.group.id !== id || entry.group.frame !== frame)
      return false
    const { group } = entry
    if (entry.deleting || group.refs) return false
    entry.deleting = true
    try {
      // Block new subscriptions and checkpoint writes until both files are gone.
      await entry.pending
      const path = join(this.dir, file)
      await rm(path + '.tmp', { force: true })
      await rm(path, { force: true })
      group.dropTrades()
      group.m.groups.delete(frame)
      this.entries.delete(file)
      return true
    } finally {
      if (this.entries.get(file) === entry) entry.deleting = false
    }
  }
  async save(file, entry) {
    // At most one outstanding write per group. A new trade replaces the tail
    // object even when it revises the same timestamp.
    if (entry.pending) await entry.pending
    if (entry.deleting) return
    if (entry.pending) return entry.pending
    const { series, points } = entry.group
    const tail = series.rows.at(-1)
    if (entry.written === tail) return
    const path = join(this.dir, file)
    const data = JSON.stringify({
      id: entry.group.id,
      frame: entry.group.frame,
      bars: series.rows.map((r) => candle(r.out)),
      last: points.last,
      ids: [...points.ids],
    })
    entry.pending = writeFile(path + '.tmp', data)
      .then(() => rename(path + '.tmp', path))
      .then(() => {
        entry.written = tail
      })
      .catch((error) => console.warn('Point save', file, error.message))
      .finally(() => {
        entry.pending = null
      })
    return entry.pending
  }
  flush() {
    return Promise.all(
      [...this.entries].map(([file, entry]) => this.save(file, entry)),
    )
  }
}
