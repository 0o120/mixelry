import { RATE, type Job } from '../../model'
import { names } from '../../notes'
import { Spectrum } from '../fft'

export type KeyEstimate = { root: number; minor: boolean; label: string; score: number }

const majorWeights = [1, 0, 0.44, 0, 0.83, 0.49, 0, 0.88, 0, 0.38, 0.08, 0.31]
const minorWeights = [1, 0, 0.4, 0.83, 0, 0.49, 0, 0.88, 0.39, 0, 0.35, 0.16]

/** Estimate twelve pitch classes from local spectral maxima. Discard weak
 * noise bins and discount integer harmonics of stronger lower peaks. */
export function tonalKey(signal: Float32Array, job: Job = {}) {
  const size = 8192,
    fft = new Spectrum(size)
  const chroma = new Float64Array(12)
  const power = new Float64Array(size / 2 + 1)
  const hop = Math.max(size / 2, Math.ceil(signal.length / 480))
  let timed = 0,
    energy = 0,
    tonal = 0
  for (let start = 0; start + size <= signal.length; start += hop) {
    job.signal?.throwIfAborted()
    fft.transform(signal, start)
    power.fill(0)
    fft.addPower(power)
    let strongest = 0,
      sum = 0
    const high = Math.floor((size * 3500) / RATE)
    for (let i = 8; i <= high; i++) {
      sum += power[i]
      strongest = Math.max(strongest, power[i])
    }
    if (strongest < 1e-9) continue
    timed++
    energy += sum
    const accepted: { bin: number; strength: number }[] = []
    for (let i = 8; i <= high; i++) {
      if (
        power[i] < strongest * 0.002 ||
        power[i] < sum * 0.012 ||
        power[i] <= power[i - 1] ||
        power[i] < power[i + 1]
      )
        continue
      const a = Math.log(power[i - 1] + 1e-30),
        b = Math.log(power[i]),
        c = Math.log(power[i + 1] + 1e-30)
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * b + c || 1)))
      const bin = i + delta
      const midi = 69 + 12 * Math.log2((bin * RATE) / (440 * size))
      const note = Math.round(midi)
      if (!Number.isFinite(note) || Math.abs(midi - note) > 0.42) continue
      const strength = Math.sqrt(power[i])
      const overtone = accepted.some((p) => {
        const ratio = bin / p.bin
        return (
          ratio < 9 &&
          ratio > 1.9 &&
          Math.abs(ratio - Math.round(ratio)) < 0.025 &&
          p.strength > strength * 0.7
        )
      })
      if (overtone) continue
      accepted.push({ bin, strength })
      chroma[(note + 120) % 12] += strength / Math.sqrt(Math.max(1, bin / 100))
      tonal += power[i]
    }
  }
  const stability = Math.min(1, (tonal / (energy || 1)) * 3) * Math.min(1, timed / 3)
  return keyProfile(chroma, stability)
}

export function keyProfile(chroma: Float64Array, stability: number) {
  const total = chroma.reduce((a, b) => a + b, 0)
  if (total) for (let i = 0; i < 12; i++) chroma[i] /= total
  const usable = chroma.filter((p) => p > 0.055).length
  const keys: KeyEstimate[] = []
  for (let root = 0; root < 12; root++)
    for (const minor of [false, true]) {
      const profile = minor ? minorWeights : majorWeights
      let score = 0
      for (let i = 0; i < 12; i++) score += profile[i] * chroma[(root + i) % 12]
      keys.push({ root, minor, label: names[root] + (minor ? ' minor' : ' major'), score })
    }
  keys.sort((a, b) => b.score - a.score)
  const rank = keys[0].score,
    gap = rank - keys[1].score
  const confidence = usable >= 3 ? Math.min(1, Math.max(0, (rank - 0.42) * 3), gap * 7) * stability : 0
  return {
    key: confidence < 0.16 ? 'Uncertain' : keys[0].label,
    keyScore: confidence,
    keys: usable >= 3 && stability > 0.25 ? keys.slice(0, 3) : [],
    chroma: [...chroma],
  }
}
