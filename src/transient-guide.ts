import { clamp, snap } from './domain'
import type { Range } from './model'
import type { TempoMap } from './engine/time'

export type Detection = { frame: number; track: string; strength: number }
export type GuideHit = {
  frame: number
  members: Detection[]
  weak: boolean
  close: boolean
  selected: boolean
  target?: number
}
export type HitSettings = {
  grid: number
  strength: number
  preRoll: number
  maxMove: number
  fade: number
  curve: 'power' | 'linear'
  protected: Range[]
}
export const timingDefaults: HitSettings = {
  grid: 240,
  strength: 100,
  preRoll: 480,
  maxMove: 2400,
  fade: 144,
  curve: 'power',
  protected: [],
}
export type Placement = {
  hit: GuideHit
  at: number
  delta: number
  limited: boolean
  protected: boolean
  wanted: number
}
const valid = (n: number) => Number.isSafeInteger(n) && n >= 0
const overlaps = (x: Range, y: Range) => x.start < y.end && y.start < x.end
export function protect(ranges: readonly Range[]) {
  const result: Range[] = []
  for (const item of [...ranges].sort((a, b) => a.start - b.start)) {
    if (!valid(item.start) || !valid(item.end) || item.end <= item.start)
      throw Error('Choose a non-empty protection interval.')
    const prior = result.at(-1)
    if (prior && item.start <= prior.end) prior.end = Math.max(prior.end, item.end)
    else result.push({ ...item })
  }
  return result
}

/** A group can span no more than the requested tolerance. A chain of
 * nearby detections cannot absorb a later genuine attack. */
export function mergeDetections(events: readonly Detection[], tolerance: number) {
  if (!valid(tolerance)) throw Error('Use a nonnegative merge interval.')
  const buckets: Detection[][] = []
  for (const hit of [...events].sort((a, b) => a.frame - b.frame)) {
    if (!valid(hit.frame) || !Number.isFinite(hit.strength) || hit.strength < 0 || hit.strength > 1)
      throw Error('Check the guide timing and confidence.')
    const group = buckets.at(-1)
    if (group && hit.frame - group[0].frame <= tolerance) group.push(hit)
    else buckets.push([hit])
  }
  const result: GuideHit[] = buckets.map((members) => {
    const primary = members.reduce((best, h) => (h.strength > best.strength ? h : best))
    return { frame: primary.frame, members, weak: primary.strength < 0.3, close: false, selected: false }
  })
  for (let i = 1; i < result.length; i++) {
    const a = result[i - 1],
      b = result[i]
    if (b.members[0].frame - a.members.at(-1)!.frame < 1200) a.close = b.close = true
  }
  for (const hit of result) hit.selected = !hit.close && !hit.weak && hit.members.length === 1
  return result
}
export function placeHits(hits: GuideHit[], cfg: HitSettings, map: TempoMap) {
  if (
    !valid(cfg.preRoll) ||
    !valid(cfg.fade) ||
    !valid(cfg.maxMove) ||
    !Number.isFinite(cfg.strength) ||
    cfg.strength < 0 ||
    cfg.strength > 100 ||
    !Number.isFinite(cfg.grid) ||
    cfg.grid <= 0 ||
    !['power', 'linear'].includes(cfg.curve)
  )
    throw Error('Check the group timing settings.')
  const ranges = protect(cfg.protected)
  return hits.map((hit, i): Placement => {
    if (
      !valid(hit.frame) ||
      !hit.members.length ||
      (i && hit.frame <= hits[i - 1].frame) ||
      (hit.target !== undefined && !valid(hit.target))
    )
      throw Error('Guide hits must have increasing frame positions.')
    const span = {
      start: Math.min(hit.frame, hit.members[0].frame),
      end: Math.max(hit.frame, hit.members.at(-1)!.frame) + 1,
    }
    const protectedHit = ranges.some((r) => overlaps(span, r))
    const target = hit.target ?? snap(hit.frame, map, cfg.grid)
    const wanted =
      hit.target === undefined ? Math.round(((target - hit.frame) * cfg.strength) / 100) : target - hit.frame
    const delta = !hit.selected || protectedHit ? 0 : clamp(wanted, -cfg.maxMove, cfg.maxMove)
    return {
      hit,
      at: hit.frame + delta,
      delta,
      limited: !!hit.selected && !protectedHit && delta !== wanted,
      protected: protectedHit,
      wanted,
    }
  })
}
export interface Cut extends Range {
  from: number
  to: number
  fill: number
  trim: number
}
type Guard = Range & { delta: number; label: string }
export type SafeSpan = { name: string; intervals: Range[] }

/** Intersect intervals in original timeline coordinates. A seam always
 * uses a fully available dry interval on every microphone. */
function available(a: Range[], b: Range[]) {
  const result: Range[] = []
  let i = 0,
    j = 0
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start),
      end = Math.min(a[i].end, b[j].end)
    if (start < end) result.push({ start, end })
    if (a[i].end < b[j].end) i++
    else j++
  }
  return result
}
export function timingCuts(positions: Placement[], range: Range, cfg: HitSettings, lanes: SafeSpan[]) {
  if (!valid(range.start) || !valid(range.end) || range.end <= range.start)
    throw Error('Choose a nonempty timing interval.')
  const guards: Guard[] = [
    { start: range.start, end: range.start, delta: 0, label: 'the selection start' },
    { start: range.end, end: range.end, delta: 0, label: 'the selection end' },
  ]
  for (const [i, r] of protect(cfg.protected).entries())
    if (overlaps(r, range)) {
      guards.push({
        start: Math.max(range.start, r.start),
        end: Math.min(range.end, r.end),
        delta: 0,
        label: 'protected interval ' + (i + 1),
      })
    }
  for (const { hit, delta, at } of positions) {
    const first = hit.members[0].frame,
      last = hit.members.at(-1)!.frame
    if (first < range.start || last >= range.end)
      throw Error('The source interval changed. Review the guide again.')
    if (at < range.start || at >= range.end)
      throw Error('The hit at ' + hit.frame + ' would leave the timing interval.')
    guards.push({
      start: first - cfg.preRoll,
      end: last + Math.max(1, cfg.preRoll),
      delta,
      label: 'hit ' + hit.frame,
    })
  }
  guards.sort((a, b) => a.start - b.start || a.end - b.end)
  const cuts: Cut[] = []
  let prior = guards[0]
  if (prior.delta)
    throw Error('No pre-roll before ' + prior.label + '. Reduce pre-roll or leave this attack in place.')
  for (let i = 1; i < guards.length; i++) {
    const target = guards[i]
    if (target.delta === prior.delta) {
      if (target.end >= prior.end) prior = target
      continue
    }
    const diff = target.delta - prior.delta
    const required = Math.abs(diff) + cfg.fade
    let room: Range[] = [{ start: prior.end, end: target.start }]
    if (target.start - prior.end < required)
      throw Error(
        'Too little material between ' +
          prior.label +
          ' and ' +
          target.label +
          '. Reduce movement, pre-roll or fade, or deselect a hit.',
      )
    for (const lane of lanes) {
      room = available(room, lane.intervals).filter((s) => s.end - s.start >= required)
      if (!room.length)
        throw Error(
          lane.name +
            ' needs ' +
            required +
            ' dry frames between ' +
            prior.label +
            ' and ' +
            target.label +
            '. Adjust the range, handles or movement.',
        )
    }
    const end = room.at(-1)!.end + Math.min(prior.delta, target.delta)
    const start = end - cfg.fade
    if (start < range.start || end > range.end || start < (cuts.at(-1)?.end ?? 0))
      throw Error('A transition would overlap another hit or leave the range.')
    cuts.push({
      start,
      end,
      from: prior.delta,
      to: target.delta,
      fill: Math.max(0, diff),
      trim: Math.max(0, -diff),
    })
    prior = target
  }
  if (prior.delta)
    throw Error('There is no return handle after ' + prior.label + '. Leave more room after the last hit.')
  return cuts
}
