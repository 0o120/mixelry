import { clamp } from '../../domain'
import { RATE } from '../../model'
import { normalizedCorrelations, Transform } from '../fft'
import { view as readView, type Region } from '../read'
import type { Probe } from './types'

/** A long offset search can span a lot of native PCM on multichannel
 * streams. Keep each decoder read below a conservative working budget
 * and never extrapolate a warped source beyond the visible clip. */
async function view(region: Region, start: number, count: number, rate: number, channel: number) {
  const step = RATE / rate
  const from = Math.max(0, Math.ceil(-start / step))
  const to = Math.min(count, Math.ceil((region.clip.length - start) / step))
  const channels = region.pcm.stream?.channels ?? region.pcm.channels.length
  const nativeStride = (region.pcm.rate * region.clip.speed) / rate
  const capacity = Math.max(1, Math.floor(((8 * 1024 ** 2) / (channels * 4) - 514) / nativeStride))
  if (!from && to === count && count <= capacity) return readView(region, start, count, rate, channel)
  const samples = new Float32Array(count)
  for (let index = from; index < to;) {
    let length = Math.min(capacity, to - index)
    for (;;) {
      try {
        samples.set(await readView(region, start + index * step, length, rate, channel), index)
        break
      } catch (error) {
        if (length < 2 || !(error instanceof Error) || !error.message.includes('shorter analysis interval'))
          throw error
        length = Math.floor(length / 2)
      }
    }
    index += length
  }
  return samples
}

function maximum(values: Float32Array, exclude = -1e9, radius = 0) {
  let index = -1,
    best = 0
  for (let i = 0; i < values.length; i++) {
    const score = Math.abs(values[i])
    if (score > best && Math.abs(i - exclude) > radius) {
      index = i
      best = score
    }
  }
  return { index, best }
}

function ambiguity(window: Float32Array, rate: number) {
  let mean = 0
  for (const sample of window) mean += sample
  mean /= window.length
  const blocks = new Float64Array(8)
  let sum = 0,
    fourth = 0
  for (let i = 0; i < window.length; i++) {
    const v = (window[i] - mean) ** 2
    sum += v
    fourth += v * v
    blocks[Math.floor((i * 8) / window.length)] += v
  }
  if (!(sum > window.length * 1e-10)) return 'Quiet or constant'
  if (
    (sum * sum) / fourth < Math.max(8, window.length * 0.025) ||
    blocks.filter((v) => v > sum * 0.01).length < 4
  )
    return 'Sparse signal'
  const from = Math.floor(window.length / 4)
  const self = normalizedCorrelations(window.subarray(from, window.length - from), window)
  if (maximum(self, from, Math.floor(rate * 0.002)).best > 0.963) return 'Repetitive signal'
  return ''
}

export async function globallyRepetitive(region: Region, probes: Probe[], channel: number) {
  const rate = 4000
  const size = 2 * Math.floor(Math.min(0.24 * rate, (region.clip.length * rate) / RATE / 5) / 2)
  const radius = Math.floor(Math.min(12, (region.clip.length / RATE) * 0.65) * rate)
  let repeats = 0,
    total = 0
  for (const position of [0, 0.25, 0.5, 0.75, 1]) {
    const probe = probes[Math.round(position * (probes.length - 1))]
    if (!probe) continue
    const samples = await view(
      region,
      probe.at - ((radius + size / 2) * RATE) / rate,
      size + 2 * radius,
      rate,
      channel,
    )
    const self = normalizedCorrelations(samples.subarray(radius, radius + size), samples)
    const other = maximum(self, radius, Math.ceil(rate * 0.006))
    if (other.best > 0.97) repeats++
    else if (other.best > 0.34) {
      const lag = ((other.index - radius) * RATE) / rate
      const repeat = await refine(region, region, probe.at, lag, 0, 24, channel)
      if (repeat && Math.abs(repeat.score) > 0.97) repeats++
    }
    total++
  }
  return total > 0 && repeats / total >= 0.8
}

function bestResult(values: Float32Array, guard: number) {
  const { index, best } = maximum(values)
  const runnerUp = maximum(values, index, guard).best
  return { index, best, runnerUp, score: values[index] ?? 0 }
}

/** Reuse the long operand's FFT and lag normalizers when a whole window
 * decorrelates at nontrivial clock drift. No source PCM is modified. */
class LagSearch {
  private readonly plan: Transform
  private readonly yr: Float64Array
  private readonly yi: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array
  private readonly scale: Float64Array
  private readonly result: Float32Array
  constructor(target: Float32Array, size: number) {
    const length = 2 ** Math.ceil(Math.log2(target.length + size))
    this.plan = new Transform(length)
    this.yr = new Float64Array(length)
    this.yi = new Float64Array(length)
    this.re = new Float64Array(length)
    this.im = new Float64Array(length)
    this.yr.set(target)
    this.plan.run(this.yr, this.yi)
    this.scale = new Float64Array(target.length - size + 1)
    this.result = new Float32Array(this.scale.length)
    let sum = 0,
      squares = 0
    for (let i = 0; i < size; i++) {
      sum += target[i]
      squares += target[i] ** 2
    }
    for (let offset = 0; offset < this.scale.length; offset++) {
      const energy = squares - sum ** 2 / size
      if (energy > size * 1e-10) this.scale[offset] = 1 / Math.sqrt(energy)
      if (offset + size < target.length) {
        sum += target[offset + size] - target[offset]
        squares += target[offset + size] ** 2 - target[offset] ** 2
      }
    }
  }
  test(reference: Float32Array) {
    const { re, im, yr, yi, scale, plan, result } = this
    let mean = 0,
      energy = 0
    for (const x of reference) mean += x
    mean /= reference.length
    re.fill(0)
    im.fill(0)
    for (let i = 0; i < reference.length; i++) {
      const level = reference[i] - mean
      re[i] = level
      energy += level * level
    }
    if (!(energy > reference.length * 1e-10)) return result.fill(0)
    plan.run(re, im)
    for (let i = 0; i < re.length; i++) {
      const r = re[i] * yr[i] + im[i] * yi[i]
      im[i] = re[i] * yi[i] - im[i] * yr[i]
      re[i] = r
    }
    plan.run(re, im, true)
    const norm = 1 / Math.sqrt(energy)
    for (let i = 0; i < result.length; i++) result[i] = clamp(re[i] * norm * scale[i], -1, 1)
    return result
  }
}

function average(samples: Float32Array, center: number, index: number, step: number) {
  let value = 0
  for (let i = 0; i < step; i++) value += samples[center + index * step + i]
  return value / step
}

/** A secondary rate sweep covers ±3% in short neighborhoods. The full
 * selected-rate, long-window search remains the normal path. */
function scanRates(x: Float32Array, y: Float32Array, rate: number, seek: number) {
  const step = Math.max(1, Math.floor(rate / 8000))
  const n = Math.floor(x.length / 2 / step) - 1
  const half = Math.min(192, Math.floor((n - 1) * 0.94))
  const limit = Math.floor(seek / step)
  const ref = Float32Array.from({ length: n * 2 }, (_, i) => average(x, x.length / 2, i - n, step))
  const target = Float32Array.from({ length: 2 * (half + limit) }, (_, i) =>
    average(y, y.length / 2, i - half - limit, step),
  )
  const bank = new LagSearch(target, 2 * half)
  const fragment = new Float32Array(2 * half)
  let result = { lag: 0, best: 0, runnerUp: 0, score: 0, slope: 0 }
  for (const change of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6]) {
    const slope = change * 0.005
    for (let j = 0; j < fragment.length; j++) {
      const t = n + (j - half) / (1 + slope),
        i = Math.floor(t),
        f = t - i
      fragment[j] = ref[i] + f * (ref[i + 1] - ref[i])
    }
    const trial = bestResult(bank.test(fragment), Math.max(2, Math.round((rate * 0.004) / step)))
    if (trial.best > result.best)
      result = { ...trial, slope, lag: ((trial.index - limit) * step * RATE) / rate }
    if (result.best > 0.87 && result.runnerUp < 0.7) break
  }
  return result
}

function localPeak(
  x: Float32Array,
  y: Float32Array,
  pad: number,
  center: number,
  width: number,
  slope: number,
  offset: number,
  radius: number,
) {
  const start = x.length / 2 + center - width
  const end = start + width * 2
  let mean = 0,
    energy = 0
  for (let i = start; i < end; i++) {
    mean += x[i]
    energy += x[i] * x[i]
  }
  mean /= 2 * width
  energy -= mean * mean * 2 * width
  if (!(energy > 2 * width * 1e-10)) return { score: 0, offset: 0, boundary: true }
  let best = -1,
    score = 0
  const scores = new Float64Array(2 * radius + 1)
  for (let v = -radius; v <= radius; v++) {
    let sum = 0,
      square = 0,
      dot = 0
    const shift = pad + offset + v
    for (let i = start; i < end; i++) {
      const pos = i + shift + (i - x.length / 2) * slope
      const j = Math.floor(pos),
        f = pos - j
      const sample = y[j] + f * (y[j + 1] - y[j])
      sum += sample
      square += sample * sample
      dot += x[i] * sample
    }
    const yy = square - (sum * sum) / (2 * width)
    const value = yy > 1e-10 * 2 * width ? clamp((dot - mean * sum) / Math.sqrt(energy * yy), -1, 1) : 0
    scores[v + radius] = value
    if (Math.abs(value) > Math.abs(score)) {
      score = value
      best = v + radius
    }
  }
  const boundary = best <= 0 || best >= scores.length - 1
  let delta = 0
  if (!boundary && Math.abs(score) < 0.99999999) {
    const a = scores[best - 1],
      b = score,
      c = scores[best + 1]
    const d = a - 2 * b + c
    if (d) delta = clamp((0.5 * (a - c)) / d, -0.5, 0.5)
  }
  return { score, offset: offset + best - radius + delta, boundary }
}

/** Estimate lag and local rate near an independent candidate. The side
 * windows constrain slope, the center constrains the actual offset. */
export async function refine(
  ref: Region,
  target: Region,
  at: number,
  lag: number,
  slope: number,
  radius: number,
  channel: number,
) {
  const half = Math.min(
    2160,
    Math.floor(Math.min(at, ref.clip.length - at, (target.clip.length - at - lag) * 0.96, (at + lag) * 0.96)),
  )
  if (half < 192) return
  const prediction = Math.round(lag)
  const distance = Math.floor(half * 0.68)
  const width = Math.floor(Math.min(320, half * 0.22))
  const pad = radius + Math.ceil(half * 0.08) + 16
  const a = await view(ref, at - half, half * 2, RATE, channel)
  const b = await view(target, at - half + prediction - pad, half * 2 + 2 * pad, RATE, channel)
  const mid = localPeak(a, b, pad, 0, width, slope, 0, radius)
  if (mid.boundary || Math.abs(mid.score) < 0.35) return
  const edge = Math.min(20, Math.max(6, Math.ceil(distance * 0.009)))
  const left = localPeak(a, b, pad, -distance, width, slope, mid.offset, edge)
  const right = localPeak(a, b, pad, distance, width, slope, mid.offset, edge)
  let estimate = slope
  if (
    !left.boundary &&
    !right.boundary &&
    left.score * mid.score > 0 &&
    right.score * mid.score > 0 &&
    Math.abs(left.score) > 0.42 &&
    Math.abs(right.score) > 0.42
  ) {
    estimate = clamp(slope + (right.offset - left.offset) / (2 * distance), -0.035, 0.035)
  }
  const stable = localPeak(a, b, pad, 0, Math.min(864, Math.floor(half * 0.72)), estimate, mid.offset, 4)
  if (stable.boundary) return
  const final = prediction + stable.offset
  return {
    score: stable.score,
    lag: Math.abs(final - Math.round(final)) < 1e-7 ? Math.round(final) : final,
    localSlope: estimate,
  }
}

export async function probe(
  ref: Region,
  target: Region,
  at: number,
  rate: number,
  seek: number,
  channel: number,
  half: number,
  centerLag = 0,
): Promise<Probe> {
  const step = RATE / rate
  const start = at - half * step
  const result: Probe = { at, score: 0, lag: 0, residual: 0, runnerUp: 0, accepted: false }
  const x = await view(ref, start, half * 2, rate, channel)
  const why = ambiguity(x, rate)
  if (why) return { ...result, reason: why }
  const shifted = Math.round(centerLag / step) * step
  const y = await view(target, start + shifted - seek * step, half * 2 + 2 * seek, rate, channel)
  const coarse = bestResult(normalizedCorrelations(x, y), Math.max(2, Math.round(rate * 0.004)))
  let found = { ...coarse, lag: (coarse.index - seek) * step, slope: 0 }
  if (found.best < 0.55 && x.length >= 160) {
    const sweep = scanRates(x, y, rate, seek)
    if (sweep.best > found.best) found = { ...found, ...sweep }
  }
  found.lag += shifted
  result.score = found.score
  result.runnerUp = found.runnerUp
  result.lag = found.lag
  if (found.best < 0.43) return { ...result, reason: 'Weak correlation' }
  if (found.best - found.runnerUp < 0.07 || found.runnerUp > found.best * 0.92)
    return { ...result, reason: 'Ambiguous lag' }
  const detail = await refine(
    ref,
    target,
    at,
    found.lag,
    found.slope,
    Math.max(20, Math.ceil(step * 3)),
    channel,
  )
  if (!detail || Math.abs(detail.score) < 0.55 || detail.score * found.score <= 0)
    return { ...result, reason: 'No stable fine peak' }
  return { ...result, ...detail }
}
