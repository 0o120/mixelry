import { RATE, type Point } from '../model'
import { check } from './common'
import { kind, type RecordNode } from './objects'

export type GainCurve = { hold: boolean; points: { frame: number; value: number }[] }
const linear = '5b6c85a4-0ede-11d3-80a9-006008143e6f'
const constant = '5b6c85a5-0ede-11d3-80a9-006008143e6f'

export async function readCurve(
  node: RecordNode,
  start: number,
  end: number,
): Promise<GainCurve | undefined> {
  const mode = node.uid(0x4e01)
  if (mode !== linear && mode !== constant) return
  const list = await node.many(0x4e02)
  check(list.length > 0 && list.length <= 2048, 'AAF gain control list is empty or oversized.')
  const points: GainCurve['points'] = []
  let prior = -1
  for (const p of list) {
    check(p.type === kind.control, 'Invalid AAF gain point.')
    const t = p.factor(0x1a03),
      value = p.indirect(0x1a02)
    if (t < 0 || t > 1 || value === undefined || value < 0) return
    check(t > prior, 'Unordered AAF gain times.')
    prior = t
    const frame = Math.round((start + (end - start) * t) * RATE)
    if (points.at(-1)?.frame === frame) points.pop()
    points.push({ frame, value })
  }
  return { hold: mode === constant, points }
}

function sample(curve: GainCurve, frame: number) {
  const { points } = curve
  if (frame <= points[0].frame) return points[0].value
  if (frame >= points[points.length - 1].frame) return points[points.length - 1].value
  let lo = 0,
    hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (frame < points[mid].frame) hi = mid
    else lo = mid
  }
  const a = points[lo],
    b = points[hi]
  return curve.hold ? a.value : a.value + ((b.value - a.value) * (frame - a.frame)) / (b.frame - a.frame)
}

/** AAF interpolates amplitudes. mixelry automates decibels. Subdivide until
 * the midpoint gain error is small or only adjacent samples remain. */
export function gainLane(curve: GainCurve, start: number, length: number, trim: number) {
  const points: Point[] = []
  const scale = trim <= -120 ? 0 : 10 ** (trim / 20)
  const level = (position: number) => sample(curve, start + position) * scale
  function put(frame: number, amplitude: number) {
    const value = amplitude <= 1e-6 ? -120 : 20 * Math.log10(amplitude)
    check(
      value <= 48 && points.length < 8192,
      'AAF gain automation exceeds the supported range or point budget.',
    )
    points.push({ frame, value, curve: 0 })
  }
  function add(left: number, right: number, a: number, b: number, depth: number) {
    if (curve.hold) {
      if (a !== b && right > left + 1) put(right - 1, a)
    } else if (right > left + 1 && depth < 16) {
      const middle = Math.floor((left + right) / 2)
      const t = (middle - left) / (right - left)
      const expected = level(middle)
      const interpolated = Math.max(1e-6, a) ** (1 - t) * Math.max(1e-6, b) ** t
      if (Math.abs(expected - interpolated) > 1e-4) {
        add(left, middle, a, expected, depth + 1)
        add(middle, right, expected, b, depth + 1)
        return
      }
    }
    put(right, b)
  }
  let position = 0
  put(0, level(0))
  for (const item of curve.points) {
    const next = item.frame - start
    if (next <= 0 || next >= length) continue
    add(position, next, level(position), level(next), 0)
    position = next
  }
  add(position, length, level(position), level(length), 0)
  return points
}
