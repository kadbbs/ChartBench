export const seconds = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1H': 3600,
  '4H': 14400,
  '1Dutc': 86400,
}

// Canonical point frames are local to the engine, never exchange intervals.
export function points(frame) {
  if (
    typeof frame !== 'string' ||
    !/^P(?:0|[1-9]\d{0,6})(?:\.\d{0,5}[1-9])?$/.test(frame)
  )
    return 0
  const n = Number(frame.slice(1))
  return n > 0 && n <= 1e6 ? n : 0
}

export function acceptsFrame(m, frame) {
  if (!m) return false
  if (m.frames.includes(frame)) return true
  const n = points(frame)
  return (
    !!n &&
    !!m.channels?.includes('trade') &&
    (frame.split('.')[1]?.length ?? 0) <= m.precision
  )
}
