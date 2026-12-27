import { strict as a } from 'node:assert'
import { test } from 'node:test'
import { TempoMap, MeterMap } from '../src/engine/time'
import { RATE } from '../src/model'
import { timelineGrid, gridFrame } from '../src/timeline-grid'

const tempo = new TempoMap([
  { tick: 0, bpm: 193, ramp: true },
  { tick: 7920, bpm: 62, ramp: true, endBpm: 149 },
  { tick: 18800, bpm: 94 },
])
const meter = new MeterMap([
  { tick: 0, beats: 4, unit: 4 },
  { tick: 5280, beats: 7, unit: 8 },
  { tick: 13200, beats: 3, unit: 4 },
])
test('adaptive snap lands on the nearest painted subdivision through ramps, meter changes and partial bars', () => {
  for (const pps of [2, 9, 33, 104, 320, 1199]) {
    for (const origin of [0, 76800, 164300, 397006]) {
      const grid = timelineGrid(tempo, meter, origin, pps)
      const lines: number[] = []
      for (let bar = 1; bar <= 33; bar += grid.stride) {
        const tick = meter.tickAt(bar)
        lines.push(tempo.tickToFrame(tick))
        if (grid.stride !== 1) continue
        const end = meter.tickAt(bar + 1),
          step = meter.beatTicks(tick) / grid.subdivisions
        for (let p = tick + step; p < end - 1e-6; p += step) lines.push(tempo.tickToFrame(p))
      }
      for (let i = 1; i < lines.length; i++) {
        const lo = lines[i - 1],
          hi = lines[i],
          mid = (lo + hi) * 0.5
        a.equal(gridFrame(tempo, meter, grid, lo), lo)
        a.equal(gridFrame(tempo, meter, grid, mid - 0.25), lo)
        a.equal(gridFrame(tempo, meter, grid, mid + 0.25), hi)
        a.equal(gridFrame(tempo, meter, grid, lo, undefined, 1), hi)
        a.equal(gridFrame(tempo, meter, grid, hi, undefined, -1), lo)
      }
    }
  }
})
test('high zoom snaps to absolute sample boundaries at nonzero viewport origins and respects relative mode', () => {
  const origin = RATE * 3600 + 8321
  for (const pps of [1200, 3600, RATE, RATE * 4, RATE * 8, RATE * 32]) {
    const grid = timelineGrid(tempo, meter, origin, pps)
    for (let i = 0; i < 5993; i += 33) {
      const f = origin + i
      a.equal(gridFrame(tempo, meter, grid, f), Math.round(f / grid.frames) * grid.frames)
      a.equal(gridFrame(tempo, meter, grid, f, origin), origin + Math.round(i / grid.frames) * grid.frames)
    }
    if (pps >= RATE * 8) a.equal(grid.frames, 1)
  }
})
test('relative grid offset remains musical on tempo ramps', () => {
  const grid = timelineGrid(tempo, meter, 0, 600)
  const step = 960 / grid.subdivisions
  const anchor = tempo.tickToFrame(139.5)
  const start = tempo.frameToTick(anchor)
  for (let i = 0; i < 18; i++) {
    const expected = tempo.tickToFrame(start + i * step)
    a.equal(gridFrame(tempo, meter, grid, expected + 5, anchor), expected)
  }
})
