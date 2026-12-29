import assert from 'node:assert/strict'
import { Deck } from '../src/engine/deck'
import { estimateResources } from '../src/engine/resources'
import { mixSession } from '../scripts/engine-fixtures'
import type { CueMix } from '../src/model'

const rate = 48000
const frames = 128
const passes = 1800
const { song, sources } = mixSession(32, rate, false)
const monitor = (pre: boolean): CueMix => ({
  gainDb: -12,
  tracks: Object.fromEntries(song.tracks.map((t, i) => [t.id, { db: -12 - (i % 5), pre }])),
})
const reference = new Float32Array(frames * passes * 2)
for (let count = 0; count <= 2; count++) {
  const plan = {
    ...song,
    cue: count ? monitor(true) : undefined,
    cueB: count === 2 ? monitor(false) : undefined,
  }
  const setup = performance.now()
  const deck = new Deck(plan, sources, rate)
  deck.play(0)
  const setupMs = performance.now() - setup
  const channels = Array.from({ length: 6 }, () => new Float32Array(frames))
  const [l, r, a, b, c, d] = channels
  const elapsed: number[] = []
  let pkA = 0,
    pkB = 0,
    error = 0
  for (let i = 0; i < passes; i++) {
    const start = performance.now()
    deck.render(l, r, a, b, count === 2 ? c : undefined, count === 2 ? d : undefined)
    const cost = performance.now() - start
    if (i >= 240) elapsed.push(cost)
    for (let j = 0; j < frames; j++) {
      const k = (i * frames + j) * 2
      if (!count) {
        reference[k] = l[j]
        reference[k + 1] = r[j]
      } else error = Math.max(error, Math.abs(l[j] - reference[k]), Math.abs(r[j] - reference[k + 1]))
      pkA = Math.max(pkA, Math.abs(a[j]), Math.abs(b[j]))
      pkB = Math.max(pkB, Math.abs(c[j]), Math.abs(d[j]))
    }
  }
  assert.equal(error, 0)
  assert.equal(pkA > 0, count >= 1)
  assert.equal(pkB > 0, count >= 2)
  assert.equal(deck.renderer.stats.underruns, 0)
  const estimate = estimateResources(plan, sources)
  elapsed.sort((x, y) => x - y)
  const percentile = (p: number) => +elapsed[Math.floor(p * (elapsed.length - 1))].toFixed(4)
  console.log(
    JSON.stringify({
      count,
      routes: estimate.cueRoutes,
      scratch: estimate.cueScratchBytes,
      setupMs: +setupMs.toFixed(3),
      observations: elapsed.length,
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
      worst: percentile(1),
      late: elapsed.filter((v) => v > (1000 * frames) / rate).length,
      error,
    }),
  )
}
