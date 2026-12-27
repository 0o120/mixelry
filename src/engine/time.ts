import { PPQ, RATE, type Meter, type Tempo, type Range } from '../model'

/**
 * Musical time is quarter-note ticks, including fractional ticks. A ramp on
 * event i is linear in tick, from i to its endBpm or the next event's BPM.
 * The following event owns the exact boundary and may jump to a new BPM.
 * Real time integrates reciprocal tempo. Events use nearest-frame
 * rounding exactly once, after integrating all preceding segments.
 */
function elapsed(bpm: number, slope: number, ticks: number, scale: number): number {
  return slope ? (scale * Math.log1p((ticks * slope) / bpm)) / slope : (scale * ticks) / bpm
}

function check(tempo: Tempo[], rate: number) {
  if (!(Number.isFinite(rate) && rate > 0) || tempo[0]?.tick !== 0)
    throw new RangeError('Tempo map must start at tick zero and have a positive rate')
  for (let i = 0; i < tempo.length; i++) {
    const t = tempo[i]
    if (t.endBpm !== undefined && (!Number.isFinite(t.endBpm) || t.endBpm <= 0))
      throw new RangeError('Ramp endpoints need a finite positive BPM')
    if (
      !Number.isFinite(t.bpm) ||
      t.bpm <= 0 ||
      !Number.isFinite(t.tick) ||
      (i && t.tick <= tempo[i - 1].tick)
    ) {
      throw new RangeError('Tempo points need positive BPM and strictly increasing ticks')
    }
  }
}

function prior(keys: ArrayLike<number>, value: number) {
  let lo = 0,
    hi = keys.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (keys[mid] <= value) lo = mid
    else hi = mid
  }
  return lo
}

export class TempoMap {
  private readonly frames: Float64Array
  private readonly ticks: Float64Array
  private readonly slopes: Float64Array
  private readonly bpms: Float64Array
  private readonly scale: number
  constructor(tempo: Tempo[], rate = RATE) {
    check(tempo, rate)
    this.scale = (rate * 60) / PPQ
    this.frames = new Float64Array(tempo.length)
    this.ticks = new Float64Array(tempo.length)
    this.bpms = new Float64Array(tempo.length)
    this.slopes = new Float64Array(tempo.length)
    // Keep sub-frame remainders through long runs of ramp and step nodes.
    let rounding = 0
    for (let i = 0; i < tempo.length; i++) {
      const { tick, bpm, ramp } = tempo[i]
      this.ticks[i] = tick
      this.bpms[i] = bpm
      const next = tempo[i + 1]
      if (next) {
        const delta = next.tick - tick
        this.slopes[i] = ramp ? ((tempo[i].endBpm ?? next.bpm) - bpm) / delta : 0
        const interval = elapsed(bpm, this.slopes[i], delta, this.scale) - rounding
        const boundary = this.frames[i] + interval
        rounding = boundary - this.frames[i] - interval
        this.frames[i + 1] = boundary
      }
    }
  }
  exactFrame(tick: number): number {
    const i = prior(this.ticks, tick)
    return (
      this.frames[i] + elapsed(this.bpms[i], tick < 0 ? 0 : this.slopes[i], tick - this.ticks[i], this.scale)
    )
  }
  tickToFrame(tick: number): number {
    return Math.round(this.exactFrame(tick))
  }
  frameToTick(frame: number): number {
    const i = prior(this.frames, frame)
    // Section placement integrates the translated tempo curve a second
    // time. A mathematically integral boundary can be a few ulps above the
    // input sample. Select the node itself, whose BPM owns that boundary.
    // Do not quantize fractional queries or move near-but-distinct nodes.
    if (Number.isSafeInteger(frame) && frame >= 0) {
      const tolerance = 8 * Number.EPSILON * Math.max(1, frame)
      if (i + 1 < this.frames.length && this.frames[i + 1] - frame <= tolerance) return this.ticks[i + 1]
      if (frame - this.frames[i] <= tolerance) return this.ticks[i]
    }
    const slope = frame < 0 ? 0 : this.slopes[i]
    const dt = (frame - this.frames[i]) / this.scale
    return this.ticks[i] + this.bpms[i] * (slope ? Math.expm1(slope * dt) / slope : dt)
  }
  bpmAt(tick: number): number {
    const i = prior(this.ticks, tick)
    return this.bpms[i] + (tick < 0 ? 0 : this.slopes[i] * (tick - this.ticks[i]))
  }
}

export function tickToFrame(tempo: Tempo[], tick: number, rate = RATE): number {
  if (
    tempo.length === 1 &&
    tempo[0].tick === 0 &&
    tempo[0].endBpm === undefined &&
    tempo[0].bpm > 0 &&
    Number.isFinite(tempo[0].bpm) &&
    rate > 0 &&
    Number.isFinite(rate)
  )
    return Math.round((tick * rate * 60) / (PPQ * tempo[0].bpm))
  return new TempoMap(tempo, rate).tickToFrame(tick)
}
export function frameToTick(tempo: Tempo[], frame: number, rate = RATE): number {
  if (
    tempo.length === 1 &&
    tempo[0].tick === 0 &&
    tempo[0].endBpm === undefined &&
    tempo[0].bpm > 0 &&
    Number.isFinite(tempo[0].bpm) &&
    rate > 0 &&
    Number.isFinite(rate)
  )
    return (frame * PPQ * tempo[0].bpm) / (rate * 60)
  return new TempoMap(tempo, rate).frameToTick(frame)
}

/** A speaker timestamp can still refer to the previous loop after the
 * render cursor has wrapped. Unroll first, clamp to the requested start,
 * then fold the result back into the arrangement. */
export function projectFrame(
  cursor: number,
  elapsedSeconds: number,
  rate: number,
  origin: number,
  wraps: number,
  loop?: Range,
) {
  const width = loop && loop.end > loop.start ? loop.end - loop.start : 0
  const target = Math.max(origin, cursor + elapsedSeconds * rate + wraps * width)
  if (!loop || !width || target < loop.end) return target
  return loop.start + ((target - loop.end) % width)
}

/** Completed loop traversals at the same timestamp used for the audible
 * playhead. A render-ahead wrap can still be in the device output queue. */
export function projectPass(
  cursor: number,
  elapsedSeconds: number,
  rate: number,
  origin: number,
  wraps: number,
  loop?: Range,
) {
  if (!loop || loop.end <= loop.start) return 0
  const width = loop.end - loop.start
  const absolute = Math.max(origin, cursor + elapsedSeconds * rate + wraps * width)
  return absolute < loop.end ? 0 : 1 + Math.floor((absolute - loop.end) / width)
}

/** A change at a partial bar starts a fresh measure. Bars and beats are one-based. */
export class MeterMap {
  private readonly ticks: number[] = []
  private readonly bars: number[] = []
  private readonly beats: number[] = []
  private readonly widths: number[] = []
  constructor(meters: Meter[]) {
    if (meters[0]?.tick !== 0) throw new RangeError('Meter map must start at tick zero')
    for (let i = 0; i < meters.length; i++) {
      const m = meters[i]
      if (
        !Number.isFinite(m.tick) ||
        (i && m.tick <= meters[i - 1].tick) ||
        !Number.isInteger(m.beats) ||
        m.beats <= 0 ||
        !Number.isInteger(m.unit) ||
        m.unit <= 0
      )
        throw new RangeError('Invalid meter change')
      this.ticks.push(m.tick)
      this.beats.push(m.beats)
      this.widths.push((PPQ * 4) / m.unit)
      this.bars.push(
        i
          ? this.bars[i - 1] +
              Math.ceil((m.tick - this.ticks[i - 1]) / (this.beats[i - 1] * this.widths[i - 1]))
          : 1,
      )
    }
  }
  position(tick: number) {
    const i = prior(this.ticks, tick)
    const delta = tick - this.ticks[i]
    const b = Math.floor(delta / (this.widths[i] * this.beats[i]))
    const rest = delta - b * this.widths[i] * this.beats[i]
    const beat = Math.floor(rest / this.widths[i])
    return { bar: this.bars[i] + b, beat: beat + 1, tick: rest - beat * this.widths[i] }
  }
  tickAt(bar: number, beat = 1, tick = 0) {
    const i = prior(this.bars, bar)
    return this.ticks[i] + ((bar - this.bars[i]) * this.beats[i] + beat - 1) * this.widths[i] + tick
  }
  beatTicks(tick: number) {
    return this.widths[prior(this.ticks, tick)]
  }
  beatAt(tick: number, subdivisions = 1) {
    const i = prior(this.ticks, tick)
    const width = this.widths[i] / subdivisions
    return this.ticks[i] + Math.floor((tick - this.ticks[i]) / width + 1e-9) * width
  }
  nextBeat(tick: number, subdivisions = 1) {
    const i = prior(this.ticks, tick)
    const width = this.widths[i] / subdivisions
    const next = this.ticks[i] + (Math.floor((tick - this.ticks[i]) / width + 1e-9) + 1) * width
    return Math.min(this.ticks[i + 1] ?? Infinity, next)
  }
  downbeat(tick: number) {
    const i = prior(this.ticks, tick)
    const bar = (tick - this.ticks[i]) / (this.widths[i] * this.beats[i])
    return Math.abs(bar - Math.round(bar)) < 1e-9
  }
}
