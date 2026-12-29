import { RATE } from '../../model'
import { Spectrum, Transform } from '../fft'

// A curve is indexed by delay in 10 ms steps, not by tempo. Keeping each
// section separate distinguishes a moving tempo from scattered offbeats.
export const HOP = RATE / 100
const HZ = RATE / HOP
const MAX_LAG = Math.ceil((4 * HZ * 60) / 35) + 3
const sizeFor = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)))
const smooth = (x: number) => Math.max(0, Math.min(1, x))

export type PulseSection = {
  curve: Float32Array
  envelope: Float32Array
}

function correlation(x: Float32Array, plan: Transform) {
  const re = new Float64Array(plan.size),
    im = new Float64Array(plan.size)
  re.set(x)
  plan.run(re, im)
  for (let i = 0; i < re.length; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i]
    im[i] = 0
  }
  plan.run(re, im, true)
  const out = new Float32Array(MAX_LAG)
  if (re[0] < 1e-8) return out
  for (let lag = 1; lag < Math.min(x.length / 2, MAX_LAG); lag++) out[lag] = smooth(re[lag] / re[0])
  return out
}

// Normalize against the local noise floor. A loud chorus should not get
// more votes merely for being loud. Silence contributes no evidence.
function normalize(x: Float32Array) {
  const prefix = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) prefix[i + 1] = prefix[i] + x[i]
  const floor = (prefix[x.length] / x.length) * 0.25 + 1e-6
  const mean = (i: number, r: number) => {
    const a = Math.max(0, i - r),
      b = Math.min(x.length, i + r + 1)
    return (prefix[b] - prefix[a]) / (b - a)
  }
  let power = 0
  for (let i = 0; i < x.length; i++) {
    const v = (x[i] - mean(i, 10)) / (floor + mean(i, 100))
    x[i] = Math.max(-4, Math.min(12, v))
    power += x[i] ** 2
  }
  if (power < 1e-6 * x.length) {
    x.fill(0)
    return
  }
  const scale = Math.sqrt(x.length / power)
  for (let i = 0; i < x.length; i++) x[i] *= scale
}

/** Positive spectral changes in bass, midrange and percussion. Compare
 * each bin with its neighbours in the preceding spectrum so a moving
 * partial needn't register as a new hit. No left/right waveform summing. */
export function spectralPulse(signal: Float32Array, from: number, count: number): PulseSection {
  const fft = new Spectrum(1024)
  const bands = [new Float32Array(count), new Float32Array(count), new Float32Array(count)]
  // Box-filter to 24 kHz. Only analyse bins below 10 kHz.
  const samples = new Float32Array(Math.ceil(signal.length / 2) + 1024)
  for (let i = 0; i < signal.length - 1; i += 2) samples[512 + (i >> 1)] = (signal[i] + signal[i + 1]) * 0.5
  let last = new Float64Array(430),
    next = last.slice()
  for (let j = -1; j < count; j++) {
    const center = from + j * HOP
    if (center < 0) continue
    fft.transform(samples, center >> 1)
    let bass = 0,
      mid = 0,
      high = 0
    for (let k = 1; k <= 428; k++) {
      const power = fft.re[k] ** 2 + fft.im[k] ** 2
      next[k] = Math.log1p(3 * Math.sqrt(power))
      const rise = next[k] - Math.max(last[k - 1], last[k], last[k + 1])
      if (rise <= 0) continue
      if (k <= 8) bass += rise
      else if (k <= 94) mid += rise
      else high += rise
    }
    if (j >= 0) {
      bands[0][j] = bass / 8
      bands[1][j] = mid / 86
      bands[2][j] = high / 334
    }
    const tmp = last
    last = next
    next = tmp
  }
  const envelope = new Float32Array(count)
  for (const band of bands) {
    normalize(band)
    for (let i = 0; i < count; i++) envelope[i] += band[i] / 3
  }
  const plan = new Transform(sizeFor(count * 2))
  const curves = bands.map((b) => correlation(b, plan))
  const curve = correlation(envelope, plan)
  for (let i = 1; i < MAX_LAG; i++) {
    const a = curves[0][i],
      b = curves[1][i],
      c = curves[2][i]
    curve[i] = 0.4 * curve[i] + 0.12 * (a + b + c) + 0.24 * Math.max(a, b, c)
  }
  return { curve, envelope }
}

export function combineChannels(parts: PulseSection[]): PulseSection {
  if (parts.length === 1) return parts[0]
  const { curve, envelope } = parts[0]
  const other = parts[1]
  for (let i = 0; i < curve.length; i++)
    curve[i] = 0.7 * Math.max(curve[i], other.curve[i]) + 0.3 * Math.min(curve[i], other.curve[i])
  for (let i = 0; i < envelope.length; i++) envelope[i] = (envelope[i] + other.envelope[i]) * 0.5
  return { curve, envelope }
}

export function support(curve: Float32Array, bpm: number) {
  const lag = (60 * HZ) / bpm
  function at(x: number) {
    const k = Math.round(x)
    let peak = 0
    const radius = Math.max(1, Math.floor(x * 0.012))
    for (let i = k - radius; i <= k + radius; i++) peak = Math.max(peak, curve[i] ?? 0)
    return peak
  }
  // Require a pulse at this level, not only at its slower multiples.
  const base = at(lag)
  return 0.64 * base + 0.24 * Math.min(base * 1.6, at(2 * lag)) + 0.12 * Math.min(base * 1.6, at(4 * lag))
}

export function lagPeaks(curve: Float32Array) {
  const peaks: { bpm: number; value: number }[] = []
  for (let i = 20; i <= 172; i++) {
    if (curve[i] < 0.065 || curve[i] < curve[i - 1] || curve[i] <= curve[i + 1]) continue
    const delta = (0.5 * (curve[i - 1] - curve[i + 1])) / (curve[i - 1] - 2 * curve[i] + curve[i + 1])
    const bpm = (60 * HZ) / (i + delta)
    peaks.push({ bpm, value: support(curve, bpm) })
  }
  return peaks.sort((a, b) => b.value - a.value)
}

/** Long-baseline periodicity supplies precise seeds without quantizing
 * to autocorrelation lags or the 0.1 BPM interval-vote histogram. */
export function frequencyPeaks(envelope: Float32Array) {
  if (envelope.length < 400) return []
  const size = sizeFor(envelope.length * 4)
  if (size > 2 ** 20) return [] // Local lag evidence remains available.
  const plan = new Transform(size),
    re = new Float64Array(size),
    im = new Float64Array(size)
  for (let i = 0; i < envelope.length; i++)
    re[i] = envelope[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / envelope.length))
  plan.run(re, im)
  const step = (HZ * 60) / size,
    a = Math.floor(35 / step),
    b = Math.ceil(310 / step)
  for (let i = a - 1; i <= b + 1; i++) re[i] = Math.hypot(re[i], im[i])
  const peaks: { bpm: number; value: number }[] = []
  for (let i = a; i < b; i++) {
    if (!re[i] || re[i] < re[i - 1] || re[i] <= re[i + 1]) continue
    const d = (0.5 * (re[i - 1] - re[i + 1])) / (re[i - 1] - 2 * re[i] + re[i + 1])
    peaks.push({ bpm: (i + d) * step, value: re[i] })
  }
  return peaks.sort((a, b) => b.value - a.value).slice(0, 8)
}
