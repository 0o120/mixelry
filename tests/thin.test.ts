import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { thin } from '../src/automation'
import { Envelope } from '../src/engine/math'
import type { Point } from '../src/model'
test('automation thinning preserves irregular, clipped power segments and hard steps at arbitrary positions', () => {
  let seed = 8421
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (const tolerance of [0, 0.001, 0.04, 0.99, 10]) {
    let f = 0
    const points: Point[] = []
    for (let i = 0; i < 4025; i++) {
      f += i % 91 === 0 ? 0 : 0.001 + rand() * 3498
      const curve = i % 73 === 0 ? 0.5 : i % 331 === 0 ? -0.8 : 0
      points.push({
        frame: f,
        curve,
        value: 7 * Math.sin(i * 0.007) + 0.01 * rand(),
        ...(curve ? { phaseStart: 0.17, phaseEnd: 0.96 } : {}),
      })
    }
    const result = thin(points, tolerance)
    const original = new Envelope(points),
      filtered = new Envelope(result)
    a.equal(result[0], points[0])
    a.equal(result.at(-1), points.at(-1))
    const set = new Set(result)
    if (tolerance >= 0.04) a.ok(result.length < points.length / 3)
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1],
        q = points[i]
      if (p.curve || q.frame === p.frame) a.ok(set.has(p) && set.has(q))
      for (let j = 0; j < 4; j++) {
        const frame = p.frame + ((q.frame - p.frame) * j) / 4
        a.ok(Math.abs(original.at(frame) - filtered.at(frame)) <= tolerance + 1e-10)
      }
    }
  }
})
test('a high-rate alternating performance retains each peak and an exact linear ramp reduces to endpoints', () => {
  const worst = Array.from({ length: 180000 }, (_, i) => ({
    frame: i * 80,
    value: i % 2 ? -36 : -12,
    curve: 0,
  }))
  const retained = thin(worst, 0.04)
  a.equal(retained.length, worst.length)
  a.ok(retained.every((v, i) => v === worst[i]))
  for (let i = 0; i < worst.length; i++) worst[i].value = i / 8192
  a.deepEqual(thin(worst, 0), [worst[0], worst.at(-1)])
})
