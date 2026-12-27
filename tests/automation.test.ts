import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { written } from '../src/write'
import { targets } from '../src/automation'
import { newTrack } from '../src/domain'
import { Envelope } from '../src/engine/math'
const gain = targets(newTrack('audio', 'Input'))[0]
test('touch writes a half-open interval, returns smoothly, and keeps external points', () => {
  const original = [
    { frame: 0, value: 0, curve: 0 },
    { frame: 12000, value: -12, curve: 0 },
  ]
  const write = [
    { frame: 3000, value: 3, curve: 0 },
    { frame: 3600, value: 1, curve: 0 },
  ]
  const result = written(original, write, 'touch', gain, 4000)
  const env = new Envelope(result)
  a.ok(Math.abs(env.at(2999) + 2.999) < 1e-6)
  a.equal(env.at(3000), 3)
  a.equal(env.at(4000), 1)
  a.ok(Math.abs(env.at(5440) + 5.44) < 1e-6)
  a.deepEqual(result.at(-1), original.at(-1))
})
test('latch holds to stop, trim adds a relative change with bounded output', () => {
  const original = [
    { frame: 0, value: 0, curve: 0 },
    { frame: 1000, value: 1, curve: 0 },
    { frame: 24000, value: -12, curve: 0 },
  ]
  const write = [
    { frame: 100, value: 4, curve: 0 },
    { frame: 200, value: 3, curve: 0 },
  ]
  const latch = new Envelope(written(original, write, 'latch', gain, 9000))
  a.equal(latch.at(8000), 3)
  const trim = new Envelope(written(original, write, 'trim', gain, 4000))
  a.equal(trim.at(1000), 4)
  a.equal(trim.at(24000), -12)
})
test('touch preserves nonlinear control points on either side and clips its return at the upper punch boundary', () => {
  const points = [
    { frame: 0, value: -41, curve: 0.81 },
    { frame: 15000, value: 2, curve: -0.78 },
    { frame: 36000, value: -7, curve: 0 },
  ]
  const before = new Envelope(points)
  const moves = [
    { frame: 7000, value: -13, curve: 0 },
    { frame: 23000, value: -8, curve: 0 },
  ]
  const result = written(points, moves, 'touch', gain, 23333, 23600)
  const after = new Envelope(result)
  for (let f = 0; f < 36000; f++)
    if (f < 7000 || f >= 23600) a.ok(Math.abs(after.at(f) - before.at(f)) < 1e-8)
  a.equal(after.at(7000), -13)
  a.equal(after.at(23333), -8)
  a.deepEqual(written(points, moves, 'off', gain, 20000), points)
})
test('relative trim retains original curvature for held offsets and stays within a tenth of a control step while moving', () => {
  const points = [
    { frame: 0, value: -51, curve: 0.81 },
    { frame: 15000, value: 11, curve: -0.78 },
    { frame: 36000, value: -47, curve: 0 },
  ]
  const base = new Envelope(points)
  for (const moves of [
    [{ frame: 5011, value: -5, curve: 0 }],
    [
      { frame: 101, value: -13, curve: 0 },
      { frame: 16000, value: 7, curve: 0 },
      { frame: 29000, value: -27, curve: 0 },
    ],
  ]) {
    const delta = new Envelope(moves)
    const result = new Envelope(written(points, moves, 'trim', gain, 32700))
    let worst = 0
    for (let f = moves[0].frame; f <= 32700; f++) {
      const target = Math.max(gain.min, Math.min(gain.max, base.at(f) + delta.at(f)))
      worst = Math.max(worst, Math.abs(target - result.at(f)))
    }
    a.ok(worst <= (moves.length === 1 ? 1e-8 : gain.step * 0.1), String(worst))
  }
})
test('moving 18,001 points within free bounds and around unselected neighbors retains ordering and relative values', async () => {
  const { movePoints } = await import('../src/automation')
  const source = Array.from({ length: 18001 }, (_, i) => ({
    frame: 100 + i * 37,
    value: (i % 17) - 9,
    curve: i % 4 === 0 ? 0.27 : 0,
  }))
  const selected = new Set(source.slice(1, 18000).map((p) => p.frame))
  const move = movePoints(source, selected, 900, 55, gain)
  a.equal(move.chosen.length, 17999)
  for (let i = 1; i < 18000; i++) {
    a.equal(move.points[i].frame, source[i].frame + 36)
    a.equal(move.points[i].value, source[i].value + 5)
    a.equal(move.points[i].curve, source[i].curve)
  }
  a.equal(move.points[0], source[0])
  a.equal(move.points.at(-1), source.at(-1))
  const all = new Set(source.map((p) => p.frame))
  const back = movePoints(source, all, -411, 0, gain)
  a.equal(back.points[0].frame, 0)
  a.equal(back.points[18000].frame, 18000 * 37)
})
