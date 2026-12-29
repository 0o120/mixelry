import { PPQ, RATE } from './model'
import type { TempoMap, MeterMap } from './engine/time'

export const VISIBLE_GRID = -4
export const MEASURE_GRID = -5
export const barsOnly: GridScale = { frames: 0, stride: 1, subdivisions: 1, px: 0, barsOnly: true }
export type GridScale = {
  frames: number
  stride: number
  subdivisions: number
  px: number
  barsOnly?: boolean
}

/** The painter and every pointer/keyboard snap use this exact resolution.
 * In the musical view the first visible beat determines display density.
 * The sample view is keyed to absolute project frames, never time pixels. */
export function timelineGrid(map: TempoMap, meter: MeterMap, origin: number, pps: number): GridScale {
  const first = map.frameToTick(origin),
    beat = meter.beatTicks(first)
  const px = (((pps * 60) / map.bpmAt(first)) * beat) / PPQ
  let stride = 1,
    subdivisions = 1,
    frames = 0
  if (pps >= RATE / 40) {
    frames = 1
    if (pps < RATE * 8) while ((frames * pps) / RATE < 12) frames *= 2
  } else {
    const bar = meter.position(first).bar
    const barLength = meter.tickAt(bar + 1) - meter.tickAt(bar)
    while ((stride * px * Math.max(1e-6, barLength)) / beat < 40 && stride < 2 ** 28) stride *= 2
    if (stride === 1 && px >= 33) while (px / subdivisions >= 32 && subdivisions < 64) subdivisions *= 2
  }
  return { frames, stride, subdivisions, px }
}
export function gridLabel(grid: GridScale, map: TempoMap, meter: MeterMap, origin: number) {
  if (grid.frames) return grid.frames === 1 ? '1 sample' : grid.frames + ' samples'
  if (grid.stride > 1) return grid.stride + ' bars'
  const unit = ((4 * PPQ) / meter.beatTicks(map.frameToTick(origin))) * grid.subdivisions
  return '1/' + unit
}
/** Allow the nearest painted pixel at song overview, a small target
 * around ticks at editing zoom, and up to 5 ms at fine zoom. The caps
 * limit movement in both screen space and time. Clip moves quantize fully. */
export function caretFrame(raw: number, candidate: number, pps: number) {
  const frame = Math.max(0, raw)
  const distance = (Math.abs(frame - candidate) * pps) / RATE
  const radius = Math.max(0.51, Math.min(2.5, pps * 0.009), Math.min(8, pps * 0.005))
  return distance <= radius ? candidate : Math.round(frame)
}
export function gridBar(at: number, stride: number) {
  return Math.floor((at - 1) / stride) * stride + 1
}
export function barGrid(meter: MeterMap, bar: number, grid: GridScale) {
  const tick = meter.tickAt(bar)
  const to = meter.tickAt(bar + 1)
  const step = meter.beatTicks(tick) / grid.subdivisions
  return { tick, to, step }
}

/** Test real adjacent drawn lines in frame space, including the lines on
 * either side of a partial bar and a tempo or meter change. A strict
 * direction selects the next distinct frame for keyboard movement. */
export function gridFrame(
  map: TempoMap,
  meter: MeterMap,
  grid: GridScale,
  frame: number,
  anchor?: number,
  direction = 0,
) {
  const f = Math.max(0, frame)
  if (grid.frames) {
    const a = anchor ?? 0
    const q = (f - a) / grid.frames
    const n = direction > 0 ? Math.floor(q) + 1 : direction < 0 ? Math.ceil(q) - 1 : Math.round(q)
    return Math.max(0, a + n * grid.frames)
  }
  let offset = 0
  if (anchor !== undefined) {
    // Retain an off-grid clip's offset when relative snapping is explicit.
    const tick = map.frameToTick(anchor)
    const bar = gridBar(meter.position(tick).bar, grid.stride)
    const range = barGrid(meter, bar, grid)
    if (grid.barsOnly || grid.stride > 1) offset = tick - range.tick
    else offset = tick - (range.tick + Math.floor((tick - range.tick) / range.step) * range.step)
  }
  // A rounded line can lie just before its exact tick. A directional
  // step must start on the far side of that rounded boundary.
  const query = map.frameToTick(Math.max(0, f + Math.sign(direction) * 0.500001)) - offset
  const bar = gridBar(meter.position(Math.max(0, query)).bar, grid.stride)
  let best = direction < 0 ? 0 : Math.round(f),
    distance = Infinity
  const consider = (tick: number) => {
    const v = map.tickToFrame(tick + offset)
    if (direction && (v - f) * direction <= 0) return
    const d = Math.abs(v - f)
    if (d < distance || (d === distance && v > best)) {
      best = v
      distance = d
    }
  }
  for (let j = -1; j <= 1; j++) {
    const b = bar + j * grid.stride
    if (b < 1) continue
    const { tick, to, step } = barGrid(meter, b, grid)
    consider(tick)
    if (grid.barsOnly || grid.stride > 1) continue
    const near = Math.max(0, Math.floor((Math.min(to, query) - tick) / step))
    for (let i = Math.max(1, near - 1); i <= near + 2; i++) {
      const point = tick + step * i
      if (point >= to - 1e-6) break
      consider(point)
    }
  }
  return Math.max(0, best)
}
