// rows excludes the live candle, including on same-time revisions.
function ema(x, prev, n) {
  return prev == null ? x : prev + (2 / (n + 1)) * (x - prev)
}
function wma(rows, value, n, key = 'close') {
  if (value == null || rows.length < n - 1) return
  let sum = n * value
  for (let i = 1; i < n; i++) {
    const x = rows.at(-i)[key]
    if (x == null) return
    sum += (n - i) * x
  }
  return (sum * 2) / (n * (n + 1))
}
function hull(rows, s, mode, length) {
  const prev = rows.at(-1)
  const n = mode === 1 ? Math.floor(length / 2) : length
  const half = Math.floor(n / 2)
  const root = Math.round(Math.sqrt(n))
  if (mode === 2) {
    s.eHalf = ema(s.close, prev?.eHalf, half)
    s.eFull = ema(s.close, prev?.eFull, n)
    return ema(2 * s.eHalf - s.eFull, prev?.out.mhull, root)
  }
  if (rows.length >= n - 1) {
    const short = wma(rows, s.close, half)
    const long = wma(rows, s.close, n)
    s.hullRaw =
      mode === 1
        ? 3 * wma(rows, s.close, Math.floor(n / 3)) - short - long
        : 2 * short - long
  }
  return wma(rows, s.hullRaw, mode === 1 ? n : root, 'hullRaw')
}
function cross(a, b, oldA, oldB) {
  if (oldA == null || oldB == null) return 0
  if (a > b && oldA <= oldB) return 1
  if (a < b && oldA >= oldB) return -1
  return 0
}
export function combined(rows, s, [mode, length, mult, a, c, ha]) {
  const out = s.out,
    prev = rows.at(-1)
  const { open, close, high, low } = out
  s.close = close
  s.w = (3 * close + high + low + open) / 6
  // Pine nz(W[i]) pads the first 19 samples with zero.
  let d = 20 * s.w
  for (let i = 1; i < 20; i++) d += (20 - i) * (rows.at(-i)?.w ?? 0)
  out.dkxD = d / 210
  if (rows.length >= 9) {
    let k = out.dkxD
    for (let i = 1; i < 10; i++) k += rows.at(-i).out.dkxD
    out.dkxK = k / 10
  }
  out.dkxSignal = cross(out.dkxD, out.dkxK, prev?.out.dkxD, prev?.out.dkxK)
  out.mhull = hull(rows, s, mode, Math.trunc(length * mult))
  out.shull = rows.at(-2)?.out.mhull

  const last = prev?.out.close ?? close
  const tr = Math.max(high, last) - Math.min(low, last)
  const prior = prev?.utAtr ?? 0
  s.utAtr = prior + (tr - prior) / Math.min(rows.length + 1, c)
  s.utSrc = ha ? (open + high + low + close) / 4 : close
  if (rows.length < c - 1) return
  const old = prev?.utStop ?? 0,
    src = s.utSrc,
    loss = a * s.utAtr
  if (src > old && prev?.utSrc > old) s.utStop = Math.max(old, src - loss)
  else if (src < old && prev?.utSrc < old) s.utStop = Math.min(old, src + loss)
  else s.utStop = src > old ? src - loss : src + loss
  out.utSignal = cross(src, s.utStop, prev?.utSrc, prev?.utStop)
}

function stochastic(rows, key, value, n, fallback) {
  let lo = value,
    hi = value
  for (let i = 1; i < n && i <= rows.length; i++) {
    const v = rows.at(-i)[key]
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  return hi > lo ? ((value - lo) / (hi - lo)) * 100 : (fallback ?? 0)
}
// [SHK] Schaff Trend Cycle. Keep both unsmoothed values on flat windows.
export function schaff(rows, s, [n, fast, slow, alpha]) {
  const prev = rows.at(-1)
  s.stcFast = ema(s.out.close, prev?.stcFast, fast)
  s.stcSlow = ema(s.out.close, prev?.stcSlow, slow)
  s.spread = s.stcFast - s.stcSlow
  s.firstK = stochastic(rows, 'spread', s.spread, n, prev?.firstK)
  const smooth = (x, last) => (last == null ? x : last + alpha * (x - last))
  s.firstD = smooth(s.firstK, prev?.firstD)
  s.secondK = stochastic(rows, 'firstD', s.firstD, n, prev?.secondK)
  const last = prev?.out.stc,
    two = rows.at(-2)?.out.stc,
    three = rows.at(-3)?.out.stc
  const value = (s.out.stc = smooth(s.secondK, last))
  s.out.stcUp = value > last
  s.out.stcAlert =
    three <= two && two > last && value > 75
      ? -1
      : three >= two && two < last && value < 25
        ? 1
        : 0
}
