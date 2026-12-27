import { strict as assert } from 'node:assert'
import { performance } from 'node:perf_hooks'
import { thin } from '../src/automation'
import { Envelope } from '../src/engine/math'
import { written } from '../src/write'
import { newTrack } from '../src/domain'
import { targets } from '../src/automation'
const target = targets(newTrack('audio', 'Benchmark'))[0]
for (const kind of ['alternating', 'curved', 'linear']) {
  for (const n of [2048, 8192, 18000, 180000]) {
    const points = Array.from({ length: n }, (_, i) => ({
      frame: i * 800,
      value:
        kind === 'alternating'
          ? i % 2
            ? -36
            : -12
          : kind === 'linear'
            ? -24 + (6 * i) / n
            : -20 + 5 * Math.sin(i * 0.006) + 2 * Math.cos(i * 0.013),
      curve: 0,
    }))
    const elapsed: number[] = []
    let kept = 0
    for (let i = 0; i < 7; i++) {
      const before = performance.now()
      const out = thin(points, 0.04)
      elapsed.push(performance.now() - before)
      kept = out.length
      if (kind === 'alternating') assert.equal(kept, n)
      if (kind === 'linear') assert.equal(kept, 2)
    }
    const before = performance.now()
    const lane = written([], points, 'latch', target, points.at(-1)!.frame)
    const commitMs = performance.now() - before
    const line = new Envelope(lane)
    let worst = 0
    for (const p of points) worst = Math.max(worst, Math.abs(line.at(p.frame) - p.value))
    assert.ok(worst <= 0.04000001)
    const firstMs = elapsed[0]
    elapsed.sort((a, b) => a - b)
    console.log(JSON.stringify({ kind, points: n, kept, firstMs, medianMs: elapsed[3], commitMs, worst }))
  }
}
