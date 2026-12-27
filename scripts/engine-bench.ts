import { cpus, totalmem, release, platform } from 'node:os'
import { performance } from 'node:perf_hooks'
import { Deck } from '../src/engine/deck'
import { mixSession } from './engine-fixtures'

const rate = 48000,
  quantum = 128
const seconds = Number(process.env.MIXELRY_ENGINE_SECONDS ?? 12)
const frames = Math.ceil((rate * seconds) / quantum)
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
  throw new Error('Choose 0–3600 simulated seconds.')
const duration = (quantum * 1000) / rate

function measure(tracks: number) {
  const { song, sources } = mixSession(tracks)
  const start = performance.now()
  const deck = new Deck(song, sources, rate)
  deck.play(0)
  const prepared = performance.now() - start
  const l = new Float32Array(quantum),
    r = new Float32Array(quantum)
  for (let i = 0; i < 400; i++) deck.render(l, r)
  const times = new Float64Array(frames)
  let misses = 0,
    peak = 0,
    sum = 0
  const begin = performance.now()
  for (let i = 0; i < frames; i++) {
    const a = performance.now()
    deck.render(l, r)
    if (i % 15 === 0) deck.renderer.meters()
    times[i] = performance.now() - a
    if (times[i] > duration) misses++
    sum += times[i]
    for (let j = 0; j < quantum; j++) peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]))
  }
  const elapsed = performance.now() - begin
  if (!(peak > 0 && peak < Infinity) || deck.renderer.faults)
    throw new Error('Unexpected silence or non-finite samples')
  times.sort()
  const p = (percentile: number) => +times[Math.ceil(times.length * percentile) - 1].toFixed(4)
  return {
    tracks,
    eq: tracks * 4,
    compressors: Math.ceil(tracks / 4),
    returns: 2,
    preparedMs: +prepared.toFixed(3),
    elapsedMs: +elapsed.toFixed(3),
    realtime: +((duration * frames) / elapsed).toFixed(2),
    p50Ms: p(0.5),
    p95Ms: p(0.95),
    p99Ms: p(0.99),
    maxMs: p(1),
    avgMs: +(sum / frames).toFixed(4),
    p99PctOfQuantum: +((100 * p(0.99)) / duration).toFixed(2),
    misses,
    peak: +peak.toFixed(5),
    faults: deck.renderer.faults,
    heapMiB: +(process.memoryUsage().heapUsed / 2 ** 20).toFixed(1),
  }
}
console.log(
  JSON.stringify({
    test: 'Node DSP microbenchmark',
    cpu: cpus()[0].model,
    ram: totalmem(),
    os: platform() + ' ' + release(),
    runtime: process.version,
    rate,
    quantum,
    duration,
    frames,
    seconds,
    warmup: 400,
  }),
)
for (const tracks of process.argv.length > 2 ? process.argv.slice(2).map(Number) : [16, 32, 64, 128]) {
  console.log(JSON.stringify(measure(tracks)))
}
