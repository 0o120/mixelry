import type { PCM } from './model'
type Level = { size: number; min: Float32Array; max: Float32Array }
const cache = new WeakMap<Float32Array, Level[]>()
const workerPeaks = new WeakMap<Float32Array, { values: Float32Array; stride: number }>()

/** The media worker already measured exact min/max pairs for each
 * pageable file. Preserve raw edges and skip the expensive first scan. */
export function rememberPeaks(data: Float32Array, values: Float32Array, stride: number) {
  if (
    cache.has(data) ||
    !Number.isSafeInteger(stride) ||
    stride < 1 ||
    values.length !== 2 * Math.ceil(data.length / stride)
  )
    return
  workerPeaks.set(data, { values, stride })
}
/** A 64-sample leaf and fan-out four use < 4.2% of source PCM.
 * Edges are read from the actual source so isolated peaks never leak across a cut. */
export function pyramid(data: Float32Array) {
  const known = cache.get(data)
  if (known) return known
  const levels: Level[] = []
  let step = 64,
    low = data,
    high = data,
    size = 64
  const seed = workerPeaks.get(data)
  if (seed) {
    const n = seed.values.length / 2
    const min = new Float32Array(n),
      max = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      min[i] = seed.values[2 * i]
      max[i] = seed.values[2 * i + 1]
    }
    levels.push({ size: seed.stride, min, max })
    low = min
    high = max
    size = seed.stride * 4
    step = 4
    workerPeaks.delete(data)
  }
  while (low.length > 1) {
    const n = Math.ceil(low.length / step)
    const min = new Float32Array(n),
      max = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      let a = Infinity,
        b = -Infinity
      for (let j = i * step, end = Math.min(low.length, j + step); j < end; j++) {
        a = Math.min(a, low[j])
        b = Math.max(b, high[j])
      }
      min[i] = a
      max[i] = b
    }
    levels.push({ size, min, max })
    step = 4
    size *= 4
    low = min
    high = max
  }
  cache.set(data, levels)
  return levels
}
export function buildPeaks(pcm: PCM) {
  for (const c of pcm.channels) pyramid(c)
}
export function extrema(data: Float32Array, a: number, b: number, levels = pyramid(data), out = [0, 0]) {
  let lo = Infinity,
    hi = -Infinity
  let start = Math.max(0, Math.floor(Math.min(a, b)))
  const end = Math.min(data.length, Math.max(start + 1, Math.ceil(Math.max(a, b))))
  const leaf = levels[0]?.size ?? 64
  while (start < end) {
    let i = 0
    const phase = start % leaf
    if (phase === 0)
      while (i < levels.length && start + levels[i].size <= end && start % levels[i].size === 0) i++
    if (i) {
      const l = levels[i - 1],
        index = start / l.size
      lo = Math.min(lo, l.min[index])
      hi = Math.max(hi, l.max[index])
      start += l.size
    } else {
      const stop = Math.min(end, start + leaf - phase)
      while (start < stop) {
        const x = data[start++]
        lo = Math.min(lo, x)
        hi = Math.max(hi, x)
      }
    }
  }
  out[0] = lo === Infinity ? 0 : lo
  out[1] = hi === -Infinity ? 0 : hi
  return out
}
