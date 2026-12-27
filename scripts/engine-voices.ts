import { cpus } from 'node:os'
import { performance } from 'node:perf_hooks'
import type { MidiClip } from '../src/model'
import { Renderer } from '../src/engine/render'
import { testSession } from './engine-fixtures'

/** Same-key synthetic stereo noise voices under a channel pitch override.
 * No sound device. Keep fixed-rate buffers and include every render call. */
const rate = 48000,
  quantum = 128
const seconds = Number(process.env.MIXELRY_ENGINE_SECONDS ?? 2)
const period = (1000 * quantum) / rate
const frames = Math.ceil((rate * seconds) / quantum)
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600)
  throw new RangeError('Invalid simulated duration')
function run(voices: number, shift: number, type = 'sampler') {
  const { song, track, sources } = testSession(32768)
  const clip: MidiClip = {
    kind: 'midi',
    name: 'probe',
    id: 'probe',
    start: 0,
    startTick: 0,
    length: 1200 * rate,
    lengthTicks: 1200 * 1920,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    controllers: [
      [101, 0],
      [100, 2],
      [6, 64 + shift],
    ].map(([cc, value]) => ({ cc, value, channel: 0, tick: 0 })),
    notes: Array.from({ length: voices }, (_, i) => ({
      id: 'n' + i,
      duration: 1200 * 1920,
      velocity: 120,
      pitch: 60,
      tick: 0,
    })),
  }
  track.clips = [clip]
  track.kind = 'instrument'
  track.instrument =
    type === 'sampler'
      ? {
          type,
          params: { gainDb: -30, attack: 0, voices },
          zones: [{ assetId: 'fixture', root: 60, low: 60, high: 60, loopStart: 0, loopEnd: 32768 }],
        }
      : {
          type,
          params: {
            gainDb: -36,
            attack: 0,
            voices,
            wave: 1,
            resonance: 0.45,
            ratio: 2,
            index: 6,
            color: 0.8,
            skew: 0.31,
          },
        }
  const l = new Float32Array(quantum),
    r = new Float32Array(l.length)
  const times = new Float64Array(frames)
  const start = performance.now()
  const engine = new Renderer(song, sources, rate)
  const prepare = performance.now() - start
  for (let i = 0; i < 128; i++) engine.render(l, r)
  let late = 0,
    max = 0
  for (let i = 0; i < times.length; i++) {
    const t = performance.now()
    engine.render(l, r)
    const elapsed = (times[i] = performance.now() - t)
    if (elapsed > period) late++
    for (let j = 0; j < l.length; j++) max = Math.max(max, Math.abs(l[j]), Math.abs(r[j]))
  }
  if (!(max > 0) || engine.faults) throw new Error('Invalid output')
  times.sort()
  const p = (n: number) => +times[Math.ceil(times.length * n) - 1].toFixed(4)
  console.log(
    JSON.stringify({
      voices,
      type,
      shift,
      prepare: +prepare.toFixed(4),
      p50: p(0.5),
      p95: p(0.95),
      p99: p(0.99),
      max: p(1),
      late,
    }),
  )
}
console.log(
  JSON.stringify({ rate, quantum, seconds, frames, period, cpu: cpus()[0].model, node: process.version }),
)
for (const n of process.argv.length > 2 ? process.argv.slice(2).map(Number) : [8, 16, 32]) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 64) throw new RangeError('Use 1 to 64 simultaneous voices')
  if (process.env.MIXELRY_ENGINE_TONES === 'modal') {
    for (const type of ['piano', 'acoustic', 'mallet']) run(n, 0, type)
  } else if (process.env.MIXELRY_ENGINE_TONES === '1') {
    for (const type of ['synth', 'fm', 'phase', 'analog']) run(n, 0, type)
  } else for (const shift of [-5, 0, 2, 12, 24]) run(n, shift)
}
