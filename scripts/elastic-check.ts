/** Independent quadrature measurement on nonmusical multiplexed probes.
 * The channels deliberately have different levels, phase and background. */
import { readFileSync } from 'node:fs'
import { strict as a } from 'node:assert'
import { processStretch } from '../src/engine/stretch-core'
const library = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
const wrap = (v: number) => Math.atan2(Math.sin(v), Math.cos(v))
function demodulate(values: Float32Array, rate: number, frequency: number, start: number) {
  const length = Math.round(0.072 * rate),
    index = Math.floor(start * rate)
  const omega = (2 * Math.PI * frequency) / rate
  let cos = 0,
    sin = 0,
    power = 0
  for (let i = 0; i < length; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1)),
      x = w * values[index + i]
    power += w
    cos += x * Math.cos(omega * (index + i))
    sin -= x * Math.sin(omega * (index + i))
  }
  return { level: (2 * Math.hypot(cos, sin)) / power, phase: Math.atan2(sin, cos) }
}
const tones = [
  { hz: 413.5, phase: 0.6, ratio: 0.69, gain: 0.205 },
  { hz: 1721, phase: -1.13, ratio: 1.09, gain: 0.113 },
  { hz: 4879.25, phase: 1.82, ratio: 0.91, gain: 0.098 },
]
for (const rate of [44100, 48000, 96000]) {
  let seed = 713
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  const channels = [new Float32Array(rate * 3), new Float32Array(rate * 3)]
  for (let i = 0; i < channels[0].length; i++) {
    const t = i / rate
    const burst = [0.192, 0.851, 1.688, 2.413, 2.85].reduce(
      (v, s) => (t < s ? v : v + 0.35 * Math.exp(-(t - s) / 0.009)),
      0,
    )
    for (let ch = 0; ch < 2; ch++) {
      let v = random() * (0.0015 + burst)
      for (const tone of tones)
        v += Math.cos(2 * Math.PI * tone.hz * t + (ch ? tone.phase : 0)) * tone.gain * (ch ? tone.ratio : 1)
      channels[ch][i] = v
    }
  }
  const original = channels.map((v) => v.slice())
  for (const semitones of [-3.25, 0, 2.75]) {
    const length = Math.round(3.55 * rate)
    const start = performance.now()
    const output = processStretch(
      library,
      { rate, channels },
      {
        length,
        semitones,
        quality: 'studio',
        anchors: [
          { source: Math.round(rate * 0.8), frame: Math.round(rate * 0.99) },
          { source: Math.round(rate * 2.1), frame: Math.round(rate * 2.31) },
        ],
      },
    )
    let phase = 0,
      balance = 0,
      minimum = 1,
      cents = 0,
      observed = 0
    for (const tone of tones) {
      const hz = tone.hz * 2 ** (semitones / 12)
      for (const t of [0.416, 0.599, 1.27, 1.493, 2.09, 2.56, 3.05]) {
        const l = demodulate(output.channels[0], rate, hz, t)
        const r = demodulate(output.channels[1], rate, hz, t)
        const later = demodulate(output.channels[0], rate, hz, t + 0.04)
        const shift = wrap(later.phase - l.phase) / (2 * Math.PI * 0.04)
        phase = Math.max(phase, Math.abs(wrap(r.phase - l.phase - tone.phase)))
        balance = Math.max(balance, Math.abs(20 * Math.log10(r.level / l.level / tone.ratio)))
        minimum = Math.min(minimum, l.level / tone.gain)
        cents = Math.max(cents, Math.abs(1200 * Math.log2((hz + shift) / hz)))
        observed++
      }
    }
    a.equal(observed, tones.length * 7)
    a.ok(cents < 3, 'Excess tuning error ' + cents + ' cents')
    a.ok((phase * 180) / Math.PI < 0.25, 'Stereo phase error ' + (phase * 180) / Math.PI + ' degrees')
    a.ok(balance < 0.05, 'Stereo balance error ' + balance + ' dB')
    a.ok(minimum > 0.9, 'Unexpected level loss ' + minimum)
    a.equal(output.channels[0].length, length)
    a.equal(output.channels[1].length, length)
    for (let i = 0; i < 2; i++) a.ok(output.channels[i].every(Number.isFinite))
    console.log(
      JSON.stringify({
        rate,
        semitones,
        outputFrames: length,
        observed,
        phaseDegrees: (phase * 180) / Math.PI,
        balanceDb: balance,
        minimum,
        cents,
        ms: performance.now() - start,
      }),
    )
  }
  for (let i = 0; i < 2; i++) a.deepEqual(channels[i], original[i])
}
