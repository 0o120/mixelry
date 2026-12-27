import { segmentShape } from './engine/math'
import type { Point, Range } from './model'

/** The last point at a timestamp controls the following segment. */
function atOrBefore(points: Point[], frame: number) {
  let lo = -1,
    hi = points.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (points[mid].frame <= frame) lo = mid
    else hi = mid
  }
  return lo
}
function valueAt(points: Point[], frame: number, index = atOrBefore(points, frame)) {
  const a = points[index],
    b = points[index + 1]
  if (!a) return points[0].value
  if (!b || frame === a.frame) return a.value
  return a.value + (b.value - a.value) * segmentShape((frame - a.frame) / (b.frame - a.frame), a)
}

/** Cut at exact continuous control positions. Each resulting curve
 * remembers the part of its original power function that remains. */
export function envelopeSlice(
  points: Point[],
  start: number,
  end: number,
  delta = 0,
  extra?: number[],
): Point[] {
  if (!points.length || end < start) return []
  const frames = [start]
  let index = atOrBefore(points, start)
  for (let i = index + 1; i < points.length; i++) {
    const f = points[i].frame
    if (f >= end) break
    if (f > frames[frames.length - 1]) frames.push(f)
  }
  if (extra?.length) {
    for (const f of extra) if (f > start && f < end) frames.push(f)
    frames.sort((a, b) => a - b)
    let kept = 1
    for (let i = 1; i < frames.length; i++) if (frames[i] !== frames[kept - 1]) frames[kept++] = frames[i]
    frames.length = kept
  }
  if (end > start) frames.push(end)
  const items: Point[] = []
  for (let i = 0; i < frames.length; i++) {
    const at = frames[i],
      next = frames[i + 1]
    while (index + 1 < points.length && points[index + 1].frame <= at) index++
    const a = points[index],
      b = points[index + 1]
    const value = valueAt(points, at, index)
    const p: Point = { frame: at + delta, value, curve: 0 }
    if (a && b && next !== undefined) {
      p.curve = a.curve
      if (a.curve) {
        const lo = a.phaseStart ?? 0,
          hi = a.phaseEnd ?? 1
        const phase = (f: number) =>
          f === a.frame ? lo : f === b.frame ? hi : lo + (hi - lo) * ((f - a.frame) / (b.frame - a.frame))
        const first = phase(at),
          last = phase(next)
        if (first < last) {
          if (first > 0) p.phaseStart = first
          if (last < 1) p.phaseEnd = last
        } else p.curve = 0
      }
    }
    items.push(p)
  }
  return items
}

/** Preserve the last existing value just before a splice, then restore the
 * old shape immediately after the new half-open interval. */
export function replaceEnvelope(points: Point[], range: Range, replacement: Point[]) {
  const last = Math.max(points.at(-1)?.frame ?? 0, range.end)
  return [
    ...envelopeSlice(points, 0, range.start - 1),
    ...replacement,
    ...envelopeSlice(points, range.end, last),
  ]
}
export function placeEnvelope(points: Point[], range: Range, at: number, duplicate: boolean) {
  if (!points.length) return points
  const part = envelopeSlice(points, range.start, range.end - 1, at - range.start)
  let result = points
  if (!duplicate) {
    const previous = valueAt(points, range.start ? range.start - 1 : range.end)
    const hold = [{ frame: range.start, value: previous, curve: 0 }]
    if (range.end - range.start > 1) hold.push({ frame: range.end - 1, value: previous, curve: 0 })
    result = replaceEnvelope(result, range, hold)
  }
  return replaceEnvelope(result, { start: at, end: at + range.end - range.start }, part)
}
export function rippleEnvelope(points: Point[], range: Range, insert: boolean) {
  if (!points.length) return points
  const next = insert ? range.start : range.end,
    delta = (range.end - range.start) * (insert ? 1 : -1)
  return [
    ...envelopeSlice(points, 0, range.start - 1),
    ...envelopeSlice(points, next, Math.max(next, points.at(-1)!.frame), delta),
  ]
}
