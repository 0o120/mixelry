import { RATE, type PCM } from '../src/model'
import type { Source } from '../src/vocal/backing/state'

export const leadMs = [180, 582, 897, 1462, 1755, 2226, 2820, 3242]
export const takeMs = [217, 596, 966, 1507, 1789, 2300, 2845, 3307]
export const durations = [224, 153, 353, 196, 255, 383, 293, 186]
export function synthetic(at: number[], version = 0, repeat = false) {
  const x = new Float32Array(RATE * 4)
  let seed = 14282 + version
  const points: number[] = []
  for (const [k, ms] of at.entries()) {
    const from = ms * 48
    const i = repeat ? 0 : k
    const size = Math.round((durations[i] + (version ? 7 * Math.sin(i * 2) : 0)) * 48)
    const breath = 48 * (12 + ((i * 17) % 33))
    const hz = (version ? 249.9 : 178.3) * (1 + 0.109 * Math.sin(i * 1.39))
    points.push(hz)
    for (let j = 0; j < breath; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      x[from + j] = (seed / 2147483648 - 1) * 0.12
    }
    for (let j = breath; j < size; j++) {
      const t = (j - breath) / RATE
      const phase = 2 * Math.PI * t * hz + version * 2.195
      const gain = (0.24 + 0.08 * Math.cos(i * 1.42)) * Math.min(1, (j - breath) / 750, (size - j) / 420)
      x[from + j] =
        gain * (Math.sin(phase) + 0.15 * Math.sin(2 * phase + 0.3) + 0.091 * Math.sin(3 * phase + version))
    }
  }
  return { samples: x, points }
}
export function audio(samples: Float32Array, stereo = false, rate = RATE): PCM {
  return { rate, channels: stereo ? [samples, samples.map((v) => -v)] : [samples] }
}
export function source(pcm: PCM, start = 0): Source {
  return {
    assetId: 'a'.repeat(64),
    speed: 1,
    offset: 0,
    start,
    length: Math.round((pcm.channels[0].length * RATE) / pcm.rate),
    name: 'Generated probe',
  }
}
export function hz(samples: Float32Array, from = RATE * 0.25, to = RATE * 0.75) {
  const points: number[] = []
  for (let i = Math.max(1, Math.round(from)); i < Math.round(to); i++)
    if (samples[i] >= 0 && samples[i - 1] < 0) points.push(i - samples[i] / (samples[i] - samples[i - 1]))
  if (points.length < 5) throw Error('Insufficient zero crossings')
  return (RATE * (points.length - 1)) / (points.at(-1)! - points[0])
}
