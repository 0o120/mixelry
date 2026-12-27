import { performance } from 'node:perf_hooks'
import { Tone } from '../src/engine/oscillator'

/** Coherent, isolated synthetic note probes. A coprime bin keeps folded
 * harmonics distinct from intended in-band partials. No device output. */
const n = 8192
export function probeTone(type: string, wave: number, bin: number) {
  const tone = new Tone(type, { wave, ratio: 2, index: 6, color: 0.7, skew: 0.31 }, 48000)
  const width = bin / n
  const samples = Float64Array.from({ length: n }, (_, i) => tone.value(i * width, width, 0, 0, 0))
  let total = 0,
    sum = 0,
    fundamental = 0
  for (const x of samples) total += x * x
  for (let harmonic = 1; harmonic * bin < n / 2; harmonic++) {
    let re = 0,
      im = 0
    for (let i = 0; i < n; i++) {
      const angle = 2 * Math.PI * i * width * harmonic
      re += Math.cos(angle) * samples[i]
      im += Math.sin(angle) * samples[i]
    }
    const energy = (2 * (re * re + im * im)) / n
    if (harmonic === 1) fundamental = Math.sqrt((energy * 2) / n)
    sum += energy
  }
  const residualDb = 10 * Math.log10(Math.max(1e-15, 1 - sum / total))
  return { type, wave, hz: width * 48000, residualDb, fundamental }
}

if (process.argv[1]?.endsWith('engine-synthesis.ts')) {
  for (const [type, wave] of [
    ['synth', 1],
    ['synth', 2],
    ['synth', 3],
    ['fm', 0],
    ['phase', 0],
  ] as const) {
    const probes = [79, 251, 473, 997, 1663].map((bin) => probeTone(type, wave, bin))
    const tone = new Tone(type, { wave, ratio: 2, index: 6, color: 0.7, skew: 0.31 }, 48000)
    let checksum = 0
    const timings: number[] = []
    for (let j = 0; j < 7; j++) {
      const start = performance.now()
      for (let i = 0; i < 128000; i++) {
        const width = 0.012 + (i % 16384) / 100000
        checksum += tone.value(width * i, width, i / 48000, 0, 0)
      }
      timings.push(performance.now() - start)
    }
    if (!Number.isFinite(checksum)) throw new Error('Invalid oscillator output')
    timings.sort((a, b) => a - b)
    console.log(
      JSON.stringify({
        type,
        wave,
        residualDb: probes.map((p) => +p.residualDb.toFixed(1)),
        fundamental: probes.map((p) => +p.fundamental.toFixed(4)),
        ns: +(timings[3] / 0.128).toFixed(2),
      }),
    )
  }
}
