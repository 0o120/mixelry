import { RATE } from '../model'
import { RENDER_SIZE } from '../media/common'
import { layouts, type Layout, type Speaker, type SpatialObject, type SpatialPoint } from './model'
import { LevelMeter } from './mix'
import { elevatedGains } from './height'

export function turn(a: number, b: number) {
  const delta = b - a
  return delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta
}
function normalize(a: number) {
  return a > 180 ? a - 360 : a < -180 ? a + 360 : a
}

/** Before and after the authored path, hold the nearest position. */
export function azimuthAt(points: readonly SpatialPoint[], frame: number) {
  return positionAt(points, frame).azimuth
}
type Position = { azimuth: number; elevation: number }
export function positionAt(points: readonly SpatialPoint[], frame: number): Position {
  if (frame <= points[0].frame) return { azimuth: points[0].azimuth, elevation: points[0].elevation ?? 0 }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    if (frame <= b.frame) {
      const k = (frame - a.frame) / (b.frame - a.frame)
      const l = a.elevation ?? 0,
        h = b.elevation ?? 0
      return { azimuth: normalize(a.azimuth + turn(a.azimuth, b.azimuth) * k), elevation: l + (h - l) * k }
    }
  }
  const last = points[points.length - 1]
  return { azimuth: last.azimuth, elevation: last.elevation ?? 0 }
}

export function bearings(layout: Layout): [Speaker, number][] {
  const front: [Speaker, number][] = [
    ['FC', 0],
    ['FL', 30],
  ]
  if (layout === '7.1' || layout === '7.1.4') front.push(['SL', 90], ['BL', 135], ['BR', 225], ['SR', 270])
  else front.push(['BL', 110], ['BR', 250])
  front.push(['FR', 330], ['FC', 360])
  return front
}

/** The horizontal two-speaker VBAP solution. No point source feeds LFE.
 * A channel exactly on a speaker is sent there at unity. */
export function horizontalGains(layout: Layout, azimuth: number) {
  const order: readonly Speaker[] = layouts[layout]
  const ring = bearings(layout),
    angle = azimuth < 0 ? azimuth + 360 : azimuth
  const gains = new Float64Array(order.length)
  for (let k = 1; k < ring.length; k++) {
    const [before, a] = ring[k - 1],
      [after, b] = ring[k]
    if (angle > b) continue
    const l = Math.sin(((b - angle) * Math.PI) / 180),
      r = Math.sin(((angle - a) * Math.PI) / 180)
    const norm = Math.hypot(l, r)
    gains[order.indexOf(before)] = l / norm
    gains[order.indexOf(after)] = r / norm
    break
  }
  return gains
}

export type MotionBlock = Position & { start: number; end: number }
function gains(layout: Layout, p: Position) {
  return p.elevation ? elevatedGains(layout, p.azimuth, p.elevation) : horizontalGains(layout, p.azimuth)
}
/** The same gain interpolation boundaries drive the confidence render,
 * the flattened speaker file and the metadata. Subdivide long angular
 * arcs so a move across a speaker travels through it. */
export function motionBlocks(
  points: SpatialPoint[],
  start: number,
  body: number,
  frames: number,
  rate: number,
) {
  const first = positionAt(points, (start * RATE) / rate)
  const path: MotionBlock[] = [{ start: 0, end: 0, ...first }]
  let at = 0,
    current = first
  function line(end: number, destination: Position) {
    if (end <= at) return
    const duration = end - at,
      delta = turn(current.azimuth, destination.azimuth),
      rise = destination.elevation - current.elevation
    const count = Math.min(duration, Math.max(1, Math.ceil(Math.hypot(delta, rise) / 4)))
    for (let i = 1; i <= count; i++) {
      const n = Math.round((i * duration) / count)
      path.push({
        start: path[path.length - 1].end,
        end: at + n,
        azimuth: normalize(current.azimuth + (delta * n) / duration),
        elevation: current.elevation + (rise * n) / duration,
      })
    }
    at = end
    current = destination
  }
  for (const point of points) {
    const frame = Math.round((point.frame * rate) / RATE) - start
    if (frame > 0 && frame < body) line(frame, { azimuth: point.azimuth, elevation: point.elevation ?? 0 })
  }
  line(body, positionAt(points, ((start + body) * RATE) / rate))
  if (frames > body) line(frames, current)
  // A static first block defines its starting point as well. A moving first
  // block gets a zero-duration position update at the beginning of the file.
  if (path[1].azimuth === first.azimuth && path[1].elevation === first.elevation) path.shift()
  return path
}

export class ObjectPlane {
  readonly samples = new Float64Array(RENDER_SIZE)
  readonly meter = new LevelMeter()
  private cursor = 0
  private a: Float64Array
  private b: Float64Array
  constructor(
    readonly feed: SpatialObject,
    readonly layout: Layout,
    readonly path: MotionBlock[],
  ) {
    this.a = this.b = gains(layout, path[0])
  }
  /** Sequential add with a single set of endpoint gains live per object. */
  mix(planes: Float64Array[], offset: number, count: number) {
    this.meter.add(this.samples, count)
    let i = 0
    while (i < count) {
      const segment = this.path[this.cursor]
      if (offset + i >= segment.end) {
        this.a = this.b
        this.b = gains(this.layout, this.path[++this.cursor])
        continue
      }
      const until = Math.min(count, segment.end - offset)
      for (let c = 0; c < planes.length; c++) {
        const a = this.a[c],
          b = this.b[c]
        if (!a && !b) continue
        const slope = (b - a) / (segment.end - segment.start)
        const row = planes[c]
        for (let j = i; j < until; j++) row[j] += this.samples[j] * (a + slope * (offset + j - segment.start))
      }
      i = until
    }
  }
}
