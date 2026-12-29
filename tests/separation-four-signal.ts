/** Calibration-only source estimates. No recordings or music. */
import { BINS, ELEMENTS, FFT_SIZE, HOP, MODEL_RATE, WINDOWS } from '../src/separation/model'
import { SpectralBlock, Transform } from '../src/separation/spectrum'
import { profiles } from './separation-four-model'

export const frames = 11 * MODEL_RATE + 137
const count = Math.ceil(frames / HOP) + 3
const pad = FFT_SIZE - HOP
const length = (count - 1) * HOP + FFT_SIZE
const hann = Float64Array.from(
  { length: FFT_SIZE },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE),
)
const part = () => [new Float32Array(frames), new Float32Array(frames)]
const db = (x: number) => 10 * Math.log10(Math.max(x, 1e-20))
export type Calibration = ReturnType<typeof calibration>

export function calibration(seed: number) {
  let state = seed
  function noise() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 2147483648 - 1
  }
  const voice = part(),
    pulses = part(),
    low = part(),
    residual = part()
  const clean = [voice, pulses, low, residual]
  const input = part()
  const marks = [2.04, 2.37, 2.81, 6.57, 7.573, 8.9, 9.011, 10.2].map((t) => Math.round(t * MODEL_RATE))
  let impulse = -Infinity
  let filtered = 0
  let phase = 0
  for (let n = 0; n < frames; n++) {
    const t = n / MODEL_RATE
    const joint = t >= 6.28 && t < 10.85
    if (marks.includes(n)) impulse = n
    const age = n - impulse
    const f = 111 + (seed % 29) + 13 * Math.sin(t * 2.137) + 7 * Math.sin(t * 4.31)
    phase += (2 * Math.PI * f) / MODEL_RATE
    let harmonic = 0
    for (let k = 1; k < 26; k++) {
      const frequency = k * f
      const envelope =
        0.35 * Math.exp(-((frequency - 680) ** 2) / 72000) +
        0.19 * Math.exp(-((frequency - 1390) ** 2) / 42000) +
        0.1 * Math.exp(-((frequency - 2650) ** 2) / 135000)
      harmonic += envelope * Math.sin(phase * k + 0.031 * k * k)
    }
    const voiced = harmonic * (0.08 + 0.09 * (0.5 + 0.5 * Math.sin(19.1 * t)))
    const sub = 0.18 * Math.sin(2 * Math.PI * (36 * t + 1.87 * t * t))
    const noiseSample = noise()
    filtered = 0.96 * filtered + 0.04 * noiseSample
    const burst = age === 0 ? 0.68 : 0.36 * noiseSample * Math.exp(-age / 1290)
    for (let c = 0; c < 2; c++) {
      if (joint || (t >= 0.25 && t < 1.55)) voice[c][n] = voiced * (c ? 0.91 : 1)
      if (joint || (t >= 1.85 && t < 3.05)) pulses[c][n] = burst * (c ? 0.87 : 1)
      if (joint || (t >= 3.23 && t < 4.52)) low[c][n] = sub * (c ? 1 : 0.96)
      if (joint || (t >= 4.76 && t < 6.05))
        residual[c][n] =
          0.08 * (noiseSample - filtered) +
          0.015 * noise() +
          0.035 * Math.sin(t * (8873 + t * 4020) + c * 0.9)
      input[c][n] = voice[c][n] + pulses[c][n] + low[c][n] + residual[c][n]
    }
  }
  return { input, clean, marks }
}

export function features({ input }: Calibration) {
  const padded = input.map((samples) => {
    const channel = new Float32Array(length)
    channel.set(samples, pad)
    return channel
  })
  return new SpectralBlock().analyze(padded, count)
}

export function recover({ input }: Calibration, predictions: Float32Array[]) {
  if (predictions.length !== 4 || predictions.some((p) => p.length !== ELEMENTS))
    throw Error('Incomplete predictions.')
  const estimates = profiles.map(part)
  const forward = new Transform(),
    inverse = new Transform()
  const norms = new Float64Array(BINS)
  for (let c = 0; c < 2; c++)
    for (let frame = 0; frame < count; frame++) {
      const start = frame * HOP - pad
      const at = (c * WINDOWS + frame) * BINS
      forward.imag.fill(0)
      for (let i = 0; i < FFT_SIZE; i++) forward.real[i] = (input[c][start + i] ?? 0) * hann[i]
      forward.run(false)
      norms.fill(1e-10)
      for (const graph of predictions) {
        for (let k = 0; k < BINS; k++) norms[k] += graph[at + k] ** 2
      }
      for (const [s, graph] of predictions.entries()) {
        const { real, imag } = inverse
        let average = 0
        for (let k = 0; k <= FFT_SIZE / 2; k++) {
          const weight = k < BINS ? (graph[at + k] ** 2 + 2.5e-11) / norms[k] : average / BINS
          if (!Number.isFinite(weight)) throw Error('Non-finite prediction.')
          if (k < BINS) average += weight
          real[k] = forward.real[k] * weight
          imag[k] = forward.imag[k] * weight
          if (k > 0 && k < FFT_SIZE / 2) {
            real[FFT_SIZE - k] = real[k]
            imag[FFT_SIZE - k] = -imag[k]
          }
        }
        inverse.run(true)
        for (let i = Math.max(-start, 0); i < Math.min(FFT_SIZE, frames - start); i++)
          estimates[s][c][start + i] += (real[i] * hann[i]) / 1.5
      }
    }
  return estimates
}

export function statistics({ input, clean, marks }: Calibration, estimates: Float32Array[][]) {
  let peak = 0,
    residual = 0,
    stereoEnergy = 0
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (const channel of estimates) sum += channel[c][i]
      const e = sum - input[c][i]
      peak = Math.max(peak, Math.abs(e))
      residual += e * e
      stereoEnergy += input[c][i] ** 2
    }
  const solo = [
    [0.38, 1.45],
    [1.95, 2.99],
    [3.34, 4.41],
    [4.89, 5.93],
  ]
  const parts = profiles.map(({ name }, s) => {
    let target = 0,
      mixError = 0,
      partError = 0,
      leaked = 0,
      alone = 0
    for (let c = 0; c < 2; c++) {
      for (let i = Math.round(6.4 * MODEL_RATE); i < 10.76 * MODEL_RATE; i++) {
        const a = clean[s][c][i]
        target += a * a
        mixError += (input[c][i] - a) ** 2
        partError += (estimates[s][c][i] - a) ** 2
      }
      for (let i = Math.round(solo[s][0] * MODEL_RATE); i < solo[s][1] * MODEL_RATE; i++) {
        alone += clean[s][c][i] ** 2
        for (let j = 0; j < 4; j++) if (j !== s) leaked += estimates[j][c][i] ** 2
      }
    }
    return {
      name,
      mixedSnrDb: db(target / mixError),
      estimateSnrDb: db(target / partError),
      improvementDb: db(mixError / partError),
      soloLeakageDb: db(leaked / alone),
    }
  })
  const pulseOffsetFrames = marks.map((n) => {
    let largest = 0,
      offset = 0
    for (let d = -256; d <= 256; d++) {
      const a = Math.abs(estimates[1][0][n + d])
      if (a > largest) {
        largest = a
        offset = d
      }
    }
    return offset
  })
  return { parts, pulseOffsetFrames, reconstructionPeak: peak, reconstructionDb: db(residual / stereoEnergy) }
}
