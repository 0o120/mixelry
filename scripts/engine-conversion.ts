import { performance } from 'node:perf_hooks'
import { Renderer } from '../src/engine/render'
import { testSession } from './engine-fixtures'

/** Analytical signed stereo sinusoids. The measurement interval excludes
 * the finite convolution's zero-padded head and tail. All probe frequencies
 * use an integer number of cycles in the central 200 ms. */
function measure(sourceRate: number, outputRate: number, hz: number) {
  const { song, sources, left, right } = testSession(sourceRate / 4, sourceRate)
  const omega = 2 * Math.PI * hz
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.sin((omega * i) / sourceRate)
    right[i] = -left[i]
  }
  const a = new Float32Array(outputRate / 4),
    b = new Float32Array(a.length)
  new Renderer(song, sources, outputRate).render(a, b)
  const start = Math.floor(outputRate / 40),
    count = outputRate / 5
  let energy = 0,
    error = 0,
    stereo = 0
  for (let i = start; i < start + count; i++) {
    energy += a[i] * a[i]
    error += (a[i] - Math.sin((omega * i) / outputRate)) ** 2
    stereo = Math.max(stereo, Math.abs(a[i] + b[i]))
  }
  return {
    hz,
    levelDb: 10 * Math.log10((2 * energy) / count),
    errorDb: 10 * Math.log10((2 * error) / count),
    stereo,
  }
}
for (const [sourceRate, outputRate] of [
  [44100, 48000],
  [48000, 44100],
  [96000, 44100],
  [96000, 48000],
  [88200, 48000],
]) {
  const passband = [100, 1000, 9000, 17000, 18000, 19000, 20000].map((f) =>
    measure(sourceRate, outputRate, f),
  )
  const stopband =
    sourceRate > outputRate
      ? [100, 500, 1500].map((f) => measure(sourceRate, outputRate, outputRate / 2 + f))
      : []
  console.log(
    JSON.stringify({
      sourceRate,
      outputRate,
      peakDeviationDb: Math.max(...passband.map((b) => Math.abs(b.levelDb))),
      residualDb: Math.max(...passband.map((b) => b.errorDb)),
      polarityResidual: Math.max(...passband.map((b) => b.stereo)),
      worstAliasDb: stopband.length ? Math.max(...stopband.map((b) => b.levelDb)) : null,
    }),
  )
}

for (const count of [1, 16, 32]) {
  const { song, sources, track } = testSession(44100, 44100)
  song.tracks = Array.from({ length: count }, (_, i) => ({ ...track, id: 't' + i, gainDb: -25 }))
  const engine = new Renderer(song, sources, 48000),
    left = new Float32Array(128),
    right = new Float32Array(128)
  for (let i = 0; i < 200; i++) engine.render(left, right)
  const times = new Float64Array(1500)
  for (let i = 0; i < times.length; i++) {
    if (!(i % 300)) engine.seek(0)
    const now = performance.now()
    engine.render(left, right)
    times[i] = performance.now() - now
  }
  times.sort()
  console.log(
    JSON.stringify({
      count,
      p50Ms: times[749],
      p95Ms: times[1424],
      p99Ms: times[1484],
      maxMs: times.at(-1),
      misses: times.filter((t) => t > 128000 / 48000).length,
    }),
  )
}
