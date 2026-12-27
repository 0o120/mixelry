import { clamp, lane } from './domain'
import { effectSpecs } from './engine/effects'
import { instrumentSpecs } from './engine/instruments'
import { Envelope } from './engine/math'
import type { Point, Track } from './model'

export type Target = {
  param: string
  name: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  log?: boolean
}
export function targets(track: Track): Target[] {
  const all: Target[] = [
    { param: 'gainDb', name: 'Volume', value: track.gainDb, min: -60, max: 12, step: 0.1, unit: 'dB' },
    {
      param: 'trimDb',
      name: 'Input trim',
      value: track.trimDb ?? 0,
      min: -30,
      max: 30,
      step: 0.1,
      unit: 'dB',
    },
    { param: 'pan', name: 'Pan', value: track.pan, min: -1, max: 1, step: 0.01, unit: '' },
    { param: 'width', name: 'Stereo width', value: track.width ?? 1, min: 0, max: 2, step: 0.01, unit: '×' },
  ]
  if (track.panMode === 'dual')
    all.push({
      param: 'panRight',
      name: 'Right pan',
      value: track.panRight ?? 1,
      min: -1,
      max: 1,
      step: 0.01,
      unit: '',
    })
  const instrument = track.instrument
  if (instrument && Object.hasOwn(instrumentSpecs, instrument.type)) {
    const spec = instrumentSpecs[instrument.type]
    for (const key of ['gainDb', 'cutoff', 'brightness', 'vibrato', 'drive', 'resonance']) {
      const meta = spec.params[key]
      if (meta)
        all.push({
          ...meta,
          param: 'instrument:' + key,
          name: spec.name + ' · ' + meta.name,
          value: instrument.params[key] ?? meta.default,
        })
    }
  }
  for (const [i, s] of track.sends.entries())
    all.push({
      param: 'send:' + s.to + ':db',
      name: 'Send ' + (i + 1) + ' · Level',
      value: s.db,
      min: -60,
      max: 12,
      step: 0.1,
      unit: 'dB',
    })
  for (const [i, fx] of track.effects.entries()) {
    const spec = Object.hasOwn(effectSpecs, fx.type) ? effectSpecs[fx.type] : null
    if (spec)
      all.push({
        param: 'fx:' + fx.id + ':wet',
        name: i + 1 + ' · ' + spec.name + ' · Wet',
        value: fx.wet ?? spec.wet,
        min: 0,
        max: 1,
        step: 0.01,
        unit: '',
      })
    if (spec)
      for (const [key, param] of Object.entries(spec.params)) {
        if (param.static) continue
        all.push({
          ...param,
          param: 'fx:' + fx.id + ':' + key,
          name: i + 1 + ' · ' + spec.name + ' · ' + param.name,
          value: fx.params[key] ?? param.default,
        })
      }
  }
  for (const macro of track.macros ?? [])
    all.push({
      param: 'macro:' + macro.id,
      name: macro.name,
      value: macro.value,
      min: 0,
      max: 1,
      step: 0.001,
      unit: '',
    })
  return all
}
export function fraction(info: Target, value: number) {
  value = clamp(value, info.min, info.max)
  return info.log
    ? Math.log(value / info.min) / Math.log(info.max / info.min)
    : (value - info.min) / (info.max - info.min)
}
export function convert(info: Target, ratio: number) {
  ratio = clamp(ratio, 0, 1)
  const value = info.log
    ? info.min * (info.max / info.min) ** ratio
    : info.min + (info.max - info.min) * ratio
  return clamp(Number((Math.round(value / info.step) * info.step).toFixed(6)), info.min, info.max)
}
export function insertPoint(points: Point[], point: Point) {
  const index = points.findIndex((p) => p.frame >= point.frame)
  if (index < 0) points.push(point)
  else if (points[index].frame === point.frame) points[index] = point
  else points.splice(index, 0, point)
}
export function renderedEnvelope(points: Point[], base: number, frame: number) {
  return points.length ? new Envelope(points).at(frame) : base
}
/** Every retained segment must pass through each earlier sample's vertical
 * tolerance band. Intersect the admissible slopes while advancing. If a new
 * endpoint is outside that intersection, the previous one is already known
 * to fit. A linear difference is bounded by its endpoints, so the same bound
 * holds at fractional frames too. Preserve curved spans and hard steps. */
export function thin(points: Point[], tolerance: number) {
  if (points.length < 3 || !Number.isFinite(tolerance) || tolerance < 0) return points
  const kept = [points[0]]
  let anchor = 0,
    low = -Infinity,
    high = Infinity
  function reset(at: number) {
    if (at !== anchor) kept.push(points[at])
    anchor = at
    low = -Infinity
    high = Infinity
  }
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1],
      candidate = points[i]
    if (previous.curve !== 0 || candidate.frame <= previous.frame) {
      reset(i - 1)
      reset(i)
      continue
    }
    let span = candidate.frame - points[anchor].frame
    let change = candidate.value - points[anchor].value
    const angle = change / span
    if (angle < low || angle > high) {
      reset(i - 1)
      span = candidate.frame - previous.frame
      change = candidate.value - previous.value
    }
    low = Math.max(low, (change - tolerance) / span)
    high = Math.min(high, (change + tolerance) / span)
  }
  reset(points.length - 1)
  return kept
}
export function setLine(
  track: Track,
  param: string,
  start: number,
  end: number,
  a: number,
  b: number,
  curve = 0,
) {
  const env = lane(track, param)
  env.points = env.points.filter((p) => p.frame < start || p.frame > end)
  insertPoint(env.points, { frame: start, value: a, curve })
  insertPoint(env.points, { frame: end, value: b, curve: 0 })
}

/** Translate selected knots together, preserving order and spacing. Bound
 * the entire gesture by the nearest unselected neighbors. A large dense
 * lane needs two linear scans, with no per-event array splices. */
export function movePoints(
  source: Point[],
  selection: ReadonlySet<number>,
  delta: number,
  amount: number,
  target: Target,
  end = 1e12,
) {
  let lo = -Infinity,
    hi = Infinity
  let bottom = -Infinity,
    top = Infinity
  for (let i = 0; i < source.length; i++) {
    const p = source[i]
    if (!selection.has(p.frame)) continue
    const previous = source[i - 1],
      next = source[i + 1]
    lo = Math.max(lo, -p.frame)
    hi = Math.min(hi, end - p.frame)
    if (previous && !selection.has(previous.frame))
      lo = Math.max(lo, Math.min(0, previous.frame + 1 - p.frame))
    if (next && !selection.has(next.frame)) hi = Math.min(hi, Math.max(0, next.frame - 1 - p.frame))
    bottom = Math.max(bottom, Math.min(0, target.min - p.value))
    top = Math.min(top, Math.max(0, target.max - p.value))
  }
  const shift = clamp(delta, lo, hi),
    rise = clamp(amount, bottom, top)
  const chosen: number[] = []
  const points = source.map((p) => {
    if (!selection.has(p.frame)) return p
    const frame = p.frame + shift
    chosen.push(frame)
    if (!shift && !rise) return p
    return { ...p, frame, value: rise ? Number((p.value + rise).toFixed(9)) : p.value }
  })
  return { points, chosen }
}
