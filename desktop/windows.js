import { screen } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Persist only geometry. Account data and window contents never enter this file.
export function windowLayout(directory) {
  const file = join(directory, 'windows-v1.json')
  const windows = new Map()
  let saved = {}
  try {
    saved = JSON.parse(readFileSync(file, 'utf8')) ?? {}
  } catch {}
  function bounds(slot) {
    const rect = saved[slot]
    if (
      !rect ||
      !['x', 'y', 'width', 'height'].every(
        (k) => Number.isSafeInteger(rect[k]) && Math.abs(rect[k]) < 100000,
      )
    )
      return {}
    const area = screen.getDisplayMatching(rect).workArea
    const width = Math.min(area.width, Math.max(slot ? 820 : 1100, rect.width))
    const height = Math.min(
      area.height,
      Math.max(slot ? 540 : 750, rect.height),
    )
    return {
      width,
      height,
      x: Math.min(Math.max(rect.x, area.x), area.x + area.width - width),
      y: Math.min(Math.max(rect.y, area.y), area.y + area.height - height),
    }
  }
  function register(slot, win) {
    windows.set(slot, win)
    if (saved[slot]?.maximized) win.maximize()
    win.on('closed', () => windows.delete(slot))
  }
  function save() {
    const next = {}
    for (const [slot, win] of windows)
      next[slot] = { ...win.getNormalBounds(), maximized: win.isMaximized() }
    try {
      writeFileSync(file, JSON.stringify(next))
    } catch {}
  }
  return {
    bounds,
    register,
    save,
    slots: Object.keys(saved)
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0)
      .slice(0, 8),
  }
}
