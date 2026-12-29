import { VocalKernel } from '../src/vocal/dsp/kernel'

export const hard = {
  mask: 4095,
  amount: 1,
  speed: 0,
  vibrato: 0,
  formant: 1,
  protect: 0.75,
  low: 40,
  high: 1600,
  wet: 1,
}
export type Settings = typeof hard
export type Reading = { frame: number; hz: number; cents: number; confidence: number }
export function processBlock(
  k: VocalKernel,
  l: Float32Array | Float64Array,
  r: Float32Array | Float64Array,
  n: number,
  s: Settings = hard,
) {
  k.process(l, r, n, s.mask, s.amount, s.speed, s.vibrato, s.formant, s.protect, s.low, s.high, s.wet)
}
export function run(
  rate: number,
  left: Float64Array,
  settings: Partial<Settings> = {},
  right = left,
  quanta = [128],
  control?: (at: number, s: Settings) => void,
) {
  const k = new VocalKernel(rate)
  const s = { ...hard, ...settings }
  const latency = k.latency
  const l = new Float64Array(left.length + latency)
  const r = new Float64Array(l.length)
  l.set(left)
  r.set(right)
  const readings: Reading[] = []
  for (let at = 0, q = 0; at < l.length; q++) {
    const n = Math.min(quanta[q % quanta.length], l.length - at)
    control?.(at - latency, s)
    processBlock(k, l.subarray(at, at + n), r.subarray(at, at + n), n, s)
    at += n
    readings.push({ frame: at - latency, hz: k.hz, cents: k.cents, confidence: k.confidence })
  }
  return { k, out: l.subarray(latency), right: r.subarray(latency), readings, latency }
}

export function noise(n: number, seed = 19628) {
  const a = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    a[i] = seed / 2147483648 - 1
  }
  return a
}
export const cents = (a: number, b: number) => 1200 * Math.log2(a / b)
export const nearest = (f: number) => 440 * 2 ** (Math.round(12 * Math.log2(f / 440)) / 12)
export function tone(rate: number, hz: number, seconds = 1, depth = 0, vibrato = 5, phase = 0) {
  const out = new Float64Array(Math.round(rate * seconds))
  for (let i = 0; i < out.length; i++) {
    const t = i / rate
    out[i] = 0.36 * Math.sin(phase)
    phase += (2 * Math.PI * hz * 2 ** ((depth * Math.sin(2 * Math.PI * vibrato * t)) / 1200)) / rate
  }
  return out
}
/** Synthetic periodic excitation with fixed spectral peaks. No recording. */
export function vowel(rate: number, hz: number, seconds = 1, formant = 1250, depth = 0, breath = 0) {
  const out = noise(Math.round(rate * seconds))
  const harmonics = Math.min(150, Math.floor(Math.min(rate * 0.42, 11200) / hz))
  const bell = (f: number, center: number, width: number) => Math.exp(-0.5 * ((f - center) / width) ** 2)
  let phase = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / rate
    const fundamental = hz * 2 ** ((depth * Math.sin(2 * Math.PI * 5.25 * t)) / 1200)
    let x = 0,
      m = 0
    const a = Math.cos(phase),
      b = Math.sin(phase)
    let real = 1,
      imag = 0
    for (let h = 1; h <= harmonics; h++) {
      const next = real * a - imag * b
      imag = real * b + imag * a
      real = next
      const f = fundamental * h
      const amp =
        (h === 1 ? 0.65 : 0.25 / h) +
        bell(f, formant, 135) +
        0.33 * bell(f, 3200, 205) +
        0.12 * bell(f, 4550, 360)
      m += amp
      x += real * amp
    }
    out[i] = (x * 0.7) / m + breath * out[i]
    phase += (2 * Math.PI * fundamental) / rate
  }
  return out
}
export function power(samples: Float64Array) {
  let sum = 0
  for (const x of samples) sum += x * x
  return sum / samples.length
}
export function crossingRate(samples: Float64Array, rate: number) {
  let n = 0,
    first = 0,
    last = 0
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) {
      const frame = i - samples[i] / (samples[i] - samples[i - 1])
      if (!n) first = frame
      last = frame
      n++
    }
  }
  return ((n - 1) * rate) / (last - first)
}
/** Narrow-band quadrature phase measurement independent of kernel F0. */
function projection(y: Float64Array, rate: number, hz: number, start: number, count: number) {
  let real = 0,
    imag = 0
  const step = (2 * Math.PI * hz) / rate
  for (let j = 0; j < count; j++) {
    const i = start + j
    const x = y[i] * (1 - Math.cos((2 * Math.PI * j) / count))
    real += x * Math.cos(step * i)
    imag -= x * Math.sin(step * i)
  }
  return { phase: Math.atan2(imag, real), power: (real * real + imag * imag) / (count * count) }
}
export function contour(y: Float64Array, rate: number, hz: number, size = 0.032, hop = 0.006) {
  const count = Math.round(size * rate),
    step = Math.round(hop * rate)
  const values: number[] = []
  let last = 0
  for (let start = 0; start + count < y.length; start += step) {
    const p = projection(y, rate, hz, start, count)
    const delta = p.phase - last
    if (start)
      values.push(
        cents(hz + (Math.atan2(Math.sin(delta), Math.cos(delta)) * rate) / (2 * Math.PI * step), hz),
      )
    last = p.phase
  }
  return values
}
export function centroid(y: Float64Array, rate: number, hz: number, low = 740, high = 2100) {
  let weighted = 0,
    sum = 0
  for (let f = hz; f <= high; f += hz)
    if (f >= low) {
      const m = projection(y, rate, f, 0, y.length).power
      weighted += f * m
      sum += m
    }
  return { center: weighted / sum, energy: Math.sqrt(sum) }
}
export function stats(values: number[]) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const std = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length)
  return { mean, std, low: Math.min(...values), high: Math.max(...values) }
}
