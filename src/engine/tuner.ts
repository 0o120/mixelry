import { bound } from './math'

export type Tuning = {
  hz: number
  midi: number
  cents: number
  name: string
  confidence: number
  rmsDb: number
}
export type TunerOptions = { minHz?: number; maxHz?: number; threshold?: number }
const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']

function difference(samples: Float32Array, offset: number, length: number, lag: number, stride = 1) {
  let energy = 0
  const until = offset + length
  for (let i = offset; i < until; i += stride) {
    const delta = samples[i] - samples[i + lag]
    energy += delta * delta
  }
  return energy
}

/** Monophonic YIN-style difference detector. Search a low-rate averaged
 * waveform, then refine the nearest minima at native rate. No harmonic
 * assertion is made for noisy, silent or insufficiently periodic windows. */
export function tune(samples: Float32Array, rate: number, options: TunerOptions = {}): Tuning | null {
  const min = options.minHz ?? 40,
    max = options.maxHz ?? 1400,
    threshold = options.threshold ?? 0.16
  if (
    !Number.isFinite(rate) ||
    rate < 4000 ||
    rate > 384000 ||
    !(min >= 20 && max <= 4000 && min < max && max < rate * 0.48)
  )
    return null
  if (!(threshold > 0 && threshold <= 0.5)) return null
  const stride = Math.max(1, Math.floor(rate / Math.max(10000, max * 9)))
  const effectiveRate = rate / stride
  const count = Math.min(Math.floor(samples.length / stride), Math.max(1024, Math.ceil(effectiveRate * 0.16)))
  const window = Math.floor(count / 2) - 2
  const shortest = Math.max(2, Math.floor(effectiveRate / max))
  const longest = Math.min(window - 1, Math.ceil(effectiveRate / min))
  if (window < 48 || longest <= shortest) return null
  const input = new Float32Array(count)
  const begin = samples.length - count * stride
  let dc = 0,
    power = 0
  for (let i = 0; i < count; i++) {
    let sum = 0
    for (let k = 0; k < stride; k++) sum += samples[begin + i * stride + k]
    const x = sum / stride
    dc += x
    power += x * x
    input[i] = x
  }
  power = power / count - (dc / count) ** 2
  if (!(power > 1e-9 && Number.isFinite(power))) return null
  const scores = new Float64Array(longest + 2)
  let total = 0,
    candidate = 0
  for (let lag = 1; lag <= longest + 1; lag++) {
    const delta = difference(input, 0, window, lag)
    total += delta
    scores[lag] = total > 1e-20 ? (delta * lag) / total : 1
    if (lag > shortest && !candidate && scores[lag - 1] < threshold && scores[lag - 1] <= scores[lag]) {
      candidate = lag - 1
    }
  }
  if (!candidate) return null
  // Resolve strong second/third harmonics when a later fundamental is
  // measurably less ambiguous. A pure sinusoid keeps the first period.
  const initial = candidate
  for (let multiple = 2; multiple <= 3; multiple++) {
    const center = initial * multiple
    if (center > longest + 1) break
    for (let i = Math.max(shortest, center - 2); i <= Math.min(longest, center + 2); i++) {
      if (scores[candidate] > 0.045 && scores[i] < scores[candidate] * 0.18) candidate = i
    }
  }
  const length = window * stride
  let best = candidate * stride
  let low = Infinity
  const from = Math.max(2, best - stride),
    until = Math.min(samples.length - begin - length - 2, best + stride)
  for (let lag = from; lag <= until; lag++) {
    const value = difference(samples, begin, length, lag, stride)
    if (value < low) {
      low = value
      best = lag
    }
  }
  const a = difference(samples, begin, length, best - 1)
  const b = difference(samples, begin, length, best)
  const c = difference(samples, begin, length, best + 1)
  const curvature = a - 2 * b + c
  if (!(curvature > 0)) return null
  const lag = best + bound((a - c) / (2 * curvature), -0.5, 0.5)
  const hz = rate / lag
  if (!Number.isFinite(hz) || hz < min * 0.999 || hz > max * 1.001) return null
  const note = 69 + Math.log2(hz / 440) * 12
  const midi = Math.round(note)
  const name = names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1)
  return {
    hz,
    midi,
    cents: (note - midi) * 100,
    name,
    confidence: bound(1 - scores[candidate], 0, 1),
    rmsDb: 10 * Math.log10(power),
  }
}
