import type { CommonClip, Lane, Point } from '../model'
import type { TempoMap } from './time'
import { MONITOR, type MonitoredLane, type WriteControl } from './write-monitor'

/** Runtime-only, host-bound modulation. A serialized project cannot supply
 * this symbol, a callback or an executable implementation. */
export const ADDITION = Symbol('mixelry.modulation')
export type ModValue = { value(frame: number): number; observe?(value: number, frame: number): void }
export type BoundLane = MonitoredLane & { [ADDITION]?: ModValue }

export function bound(x: number, low: number, high: number): number {
  return x <= low ? low : x <= high ? x : x > high ? high : low
}

/** Restore an oscillator's free-running position after a hard seek.
 * Frames are project time. Increments are cycles per output sample. */
export function cycleAt(frame: number, step: number, increment: number) {
  const cycles = (frame / step) * increment
  return cycles - Math.floor(cycles)
}

/** A tiny value in a feedback ring can stop decaying once rounded to
 * the smallest Float32 subnormal. Apply only to internal memories. */
export function flushTiny(x: number) {
  return Math.abs(x) < 1e-30 ? 0 : x
}

// Hermite interpolation of the exact transfer and derivative. Cubic
// residual stays under 3e-12 across the finite drive interval.
const TANH = Float64Array.from({ length: 4097 }, (_, i) => Math.tanh(i / 256))
export function saturate(x: number) {
  const position = Math.abs(x) * 256
  if (position >= 4096) return Math.sign(x)
  const i = Math.floor(position),
    u = position - i
  const a = TANH[i],
    b = TANH[i + 1]
  const d = (1 - a * a) / 256,
    e = (1 - b * b) / 256
  const y = a + u * (d + u * (3 * (b - a) - 2 * d - e + u * (d + e - 2 * (b - a))))
  return x < 0 ? -y : y
}

const OCTAVES = Float64Array.from({ length: 32 * 64 + 1 }, (_, i) => 2 ** (i / 64 - 16))
/** Resolve a filter-envelope pitch from octaves using one exact knot
 * and exp on a residual shorter than 1/64 octave. */
export function octaveRatio(octaves: number) {
  if (octaves < -16 || octaves > 16) return 2 ** octaves
  const cell = Math.floor(octaves * 64)
  const u = (octaves - cell / 64) * Math.LN2
  return OCTAVES[1024 + cell] * (1 + u * (1 + u * (0.5 + u * (1 / 6 + u * (1 / 24 + u / 120)))))
}

const DB_SCALE = Math.LN10 / 20
const DB_TABLE = Float64Array.from({ length: 168 * 16 + 1 }, (_, i) => 10 ** ((i / 16 - 120) / 20))
/** Exact table knots at 1/16 dB and exp(r) on a residual under 0.0072.
 * The omitted sixth-order term is less than 2e-16 at the cell boundary. */
export function gain(db: number): number {
  if (db === 0) return 1
  if (db <= -120 || !Number.isFinite(db)) return 0
  if (db >= 48) return DB_TABLE[DB_TABLE.length - 1]
  const cell = Math.floor(db * 16)
  const x = (db - cell / 16) * DB_SCALE
  return DB_TABLE[1920 + cell] * (1 + x * (1 + x * (0.5 + x * (1 / 6 + x * (1 / 24 + x / 120)))))
}

export function shape(x: number, curve: number): number {
  if (curve === 0) return x
  return curve > 0 ? x ** (1 + 3 * curve) : 1 - (1 - x) ** (1 - 3 * curve)
}

/** Normalize a trimmed part of the original curve into the current pair
 * of endpoint values. log1p/expm1 keep short intervals stable. The falling
 * branch is measured from the distance to the reflected endpoint. */
export function segmentShape(x: number, point: Point): number {
  const c = point.curve
  if (!c || x === 0 || x === 1) return x
  const lo = point.phaseStart ?? 0,
    hi = point.phaseEnd ?? 1
  if (lo === 0 && hi === 1) return shape(x, c)
  if (!(hi > lo)) return x
  const power = 1 + 3 * Math.abs(c)
  if (c < 0) {
    const span = bound((hi - lo) / (1 - lo), 0, 1)
    return Math.expm1(power * Math.log1p(-x * span)) / Math.expm1(power * Math.log1p(-span))
  }
  if (lo === 0) return x ** power
  const relative = (hi - lo) / lo
  const denominator = Math.expm1(power * Math.log1p(relative))
  if (Number.isFinite(denominator)) return Math.expm1(power * Math.log1p(x * relative)) / denominator
  // A subnormal start can overflow a ratio even though the normalized
  // curve remains finite. Scale from the upper endpoint in this case.
  const initial = lo / hi
  const bottom = initial ** power
  return ((initial + (1 - initial) * x) ** power - bottom) / (1 - bottom)
}

const POWERS = Float64Array.from({ length: 32 }, (_, i) => 2 ** i)
const CENTERS = Float64Array.from({ length: 32 }, (_, i) => 1 + (i + 0.5) / 32)
const INV = CENTERS.map((n) => 1 / n)
/** Normalize x to [1,2) before evaluating x^p. The small binomial expansion
 * around each of 32 midpoints avoids per-sample general exponentiation.
 * Values outside the supported domain retain the direct reference path. */
class Curve {
  readonly p: number
  readonly factor: Float64Array
  readonly midpoint: Float64Array
  readonly c2: number
  readonly c3: number
  readonly c4: number
  readonly c5: number
  readonly c6: number
  constructor(curve: number) {
    const p = (this.p = 1 + Math.abs(curve) * 3)
    this.factor = POWERS.map((n) => n ** -p)
    this.midpoint = CENTERS.map((x) => x ** p)
    this.c2 = (p * (p - 1)) / 2
    this.c3 = (this.c2 * (p - 2)) / 3
    this.c4 = (this.c3 * (p - 3)) / 4
    this.c5 = (this.c4 * (p - 4)) / 5
    this.c6 = (this.c5 * (p - 5)) / 6
  }
  at(x: number) {
    if (x === 1) return 1
    const k = Math.clz32(x * 2147483648)
    if (k === 32) return x ** this.p
    const scaled = x * POWERS[k]
    const i = Math.floor(scaled * 32) - 32
    const u = scaled * INV[i] - 1
    const correction = this.p + u * (this.c2 + u * (this.c3 + u * (this.c4 + u * (this.c5 + u * this.c6))))
    return this.factor[k] * this.midpoint[i] * (1 + u * correction)
  }
}
const curves = new Map<number, Curve>()
function prepareCurve(point: Point) {
  if (point.phaseStart !== undefined || point.phaseEnd !== undefined) return
  const amount = Math.abs(point.curve)
  if (!amount || amount > 1) return
  let curve = curves.get(amount)
  if (!curve && curves.size < 256) {
    curve = new Curve(amount)
    curves.set(amount, curve)
  }
  return curve
}

const PARTS = 256
const SMOOTH_FROM = 16
const EDGE_PARTS = 96
const dbCurves = new Map<string, Float64Array>()
/** Pre-integrate long, smooth dB moves into quintic Hermite pieces.
 * Map the sharp end onto a fourth-root grid. In those coordinates the
 * power exponent is at least four and the first two derivatives at zero
 * vanish. Short moves, trimmed shapes, modulation and extreme gain steps
 * continue to use the direct formula. */
function prepareDbCurve(a: Point, b: Point) {
  if (a.phaseStart !== undefined || a.phaseEnd !== undefined) return
  if (
    b.frame - a.frame < 4096 ||
    Math.abs(a.curve) > 1 ||
    a.value === b.value ||
    Math.abs(b.value - a.value) > 24 ||
    Math.min(a.value, b.value) <= -120 ||
    Math.max(a.value, b.value) > 48
  )
    return
  const from = a.curve < 0 ? b.value : a.value
  const to = a.curve < 0 ? a.value : b.value
  const exponent = 1 + 3 * Math.abs(a.curve)
  const key = from + '/' + to + '/' + exponent
  const previous = dbCurves.get(key)
  if (previous) return previous
  const table = new Float64Array((PARTS - SMOOTH_FROM + EDGE_PARTS) * 6)
  const delta = to - from
  function fill(first: number, last: number, offset: number, power: number, span: number) {
    let x = 0,
      y = 0,
      z = 0
    for (let i = first; i <= last; i++) {
      const u = (i / last) ** power
      const v = gain(from + span * u)
      const gradient = i ? (DB_SCALE * span * power * u) / i : 0
      const slope = v * gradient
      const second = i ? (v * (gradient * gradient + (gradient * (power - 1)) / i)) / 2 : 0
      if (i > first) {
        const j = (offset + i - first - 1) * 6
        const d = v - x
        table[j] = x
        table[j + 1] = y
        table[j + 2] = z
        table[j + 3] = 10 * d - 6 * y - 4 * slope - 3 * z + second
        table[j + 4] = -15 * d + 8 * y + 7 * slope + 3 * z - 2 * second
        table[j + 5] = 6 * d - 3 * y - 3 * slope - z + second
      }
      x = v
      y = slope
      z = second
    }
  }
  fill(0, EDGE_PARTS, 0, 4 * exponent, delta * (SMOOTH_FROM / PARTS) ** exponent)
  fill(SMOOTH_FROM, PARTS, EDGE_PARTS, exponent, delta)
  if (dbCurves.size >= 96) dbCurves.delete(dbCurves.keys().next().value!)
  dbCurves.set(key, table)
  return table
}

/** Hold the first and last values, including after a backwards seek. */
export class Envelope {
  private index = 0
  private readonly points: Point[]
  private readonly shapes: (Curve | undefined)[]
  private readonly gains: (Float64Array | undefined)[] = []
  private readonly modulation?: Lane['lfo']
  private readonly tempo?: TempoMap
  private readonly origin: number
  private readonly startTick: number
  private readonly add?: ModValue
  private readonly writer?: WriteControl
  private readonly offset?: { current: number; target: number; left: number }
  constructor(
    points: Point[],
    lfo?: Lane['lfo'],
    map?: TempoMap,
    origin = 0,
    prepareGain = false,
    add?: ModValue,
    movingBase = false,
    writer?: WriteControl,
  ) {
    this.writer = writer
    this.add = add
    this.origin = origin
    this.startTick = map && origin ? map.frameToTick(origin) : 0
    this.points = [...points].sort((a, b) => a.frame - b.frame)
    this.shapes = this.points.map(prepareCurve)
    if (!this.points.length) throw new RangeError('An envelope needs at least one point')
    if (movingBase) this.offset = { current: points[0].value, target: points[0].value, left: 0 }
    if (lfo && lfo.depth && lfo.periodTicks > 0) {
      this.modulation = lfo
      this.tempo = map
    } else if (prepareGain && !add && !writer) {
      let count = 0
      for (let i = 0; i + 1 < this.points.length && count < 8; i++) {
        const table = prepareDbCurve(this.points[i], this.points[i + 1])
        if (table) {
          this.gains[i] = table
          count++
        }
      }
    }
  }
  /** LFOs, incoming expressions and macros add to the manual base when
   * there are no authored points. A live fader still controls that base. */
  setBase(value: number, samples: number) {
    const base = this.offset
    if (!base) return
    base.target = value
    base.left = samples
    if (!samples) base.current = value
  }
  resetBase() {
    const base = this.offset
    if (base) {
      base.left = 0
      base.current = base.target
    }
  }
  /** A monitor-only lane must preserve static processor behavior before
   * a future punch and after the final ramp. */
  activeAt(frame: number) {
    return !this.monitorOnly || this.writer!.available(frame + this.origin)
  }
  get monitorOnly() {
    return !!this.writer && !!this.offset && !this.add && !this.modulation
  }
  participation(frame: number) {
    return this.writer?.participation(frame + this.origin) ?? 1
  }
  inheritBase(other?: Envelope) {
    const old = other?.offset,
      base = this.offset
    if (base && old && base.target === old.target) {
      base.current = old.current
      base.left = old.left
    }
  }
  /** Touch both curve directions and exact transitions before a large
   * resident graph starts. Only prepared, immutable lanes have gain tables. */
  warmGain() {
    if (!this.gains.length || this.offset) return
    const index = this.index
    const count = Math.min(8, this.gains.length)
    for (let i = 0; i < count; i++) {
      if (!this.gains[i]) continue
      const a = this.points[i].frame,
        b = this.points[i + 1].frame
      this.index = i
      this.amplitude(a)
      this.amplitude(a + 1)
      this.amplitude((a + b) * 0.5)
      this.amplitude(b - 1)
      this.amplitude(b)
    }
    this.index = index
  }
  amplitude(frame: number) {
    const i = this.index,
      a = this.points[i],
      b = this.points[i + 1],
      table = this.gains[i]
    if (table && frame >= a.frame && frame < b.frame) {
      const x = ((a.curve < 0 ? b.frame - frame : frame - a.frame) * PARTS) / (b.frame - a.frame)
      if (x < PARTS) {
        const edge = x < SMOOTH_FROM
        const cell = edge ? Math.sqrt(Math.sqrt(x / SMOOTH_FROM)) * EDGE_PARTS : x
        const k = Math.floor(cell),
          u = cell - k,
          j = (edge ? k : EDGE_PARTS + k - SMOOTH_FROM) * 6
        return (
          table[j] +
          u * (table[j + 1] + u * (table[j + 2] + u * (table[j + 3] + u * (table[j + 4] + u * table[j + 5]))))
        )
      }
    }
    return gain(this.at(frame))
  }
  at(frame: number): number {
    const control = this.offset
    if (control?.left) control.current += (control.target - control.current) / control.left--
    const rawBase = control ? control.current : this.value(frame)
    const base =
      (this.writer ? this.writer.apply(frame + this.origin, rawBase) : rawBase) +
      (this.add?.value(frame) ?? 0)
    const lfo = this.modulation
    if (!lfo || !this.tempo) {
      this.add?.observe?.(base, frame)
      return base
    }
    const raw =
      (this.tempo.frameToTick(frame + this.origin) - this.startTick) / lfo.periodTicks + (lfo.phase ?? 0)
    const x = raw - Math.floor(raw)
    const v =
      lfo.shape === 'triangle'
        ? 1 - 4 * Math.abs(x - 0.5)
        : lfo.shape === 'square'
          ? x < 0.5
            ? 1
            : -1
          : lfo.shape === 'saw'
            ? 2 * x - 1
            : Math.sin(2 * Math.PI * x)
    const result = base + lfo.depth * v
    this.add?.observe?.(result, frame)
    return result
  }
  private value(frame: number): number {
    const p = this.points
    let i = this.index
    if (frame < p[i].frame || (i + 1 < p.length && frame >= p[i + 1].frame)) {
      if (frame >= p[i].frame && (i + 2 >= p.length || frame < p[i + 2].frame)) i++
      else {
        i = 0
        let hi = p.length
        while (hi > i + 1) {
          const mid = (i + hi) >>> 1
          if (p[mid].frame <= frame) i = mid
          else hi = mid
        }
      }
      this.index = i
    }
    const a = p[i],
      b = p[i + 1]
    if (!b || frame <= a.frame) return a.value
    const x = (frame - a.frame) / (b.frame - a.frame)
    const curve = this.shapes[i]
    const amount = curve ? (a.curve > 0 ? curve.at(x) : 1 - curve.at(1 - x)) : segmentShape(x, a)
    return a.value + (b.value - a.value) * amount
  }
}

export function envelope(lanes: Lane[], id: string, map?: TempoMap, initial = 0, origin = 0) {
  const lane = (lanes as BoundLane[]).find(
    (l) => !l.disabled && l.param === id && (l.points.length || l.lfo || l[ADDITION] || l[MONITOR]),
  )
  if (!lane) return
  const points = lane.points.length ? lane.points : [{ frame: 0, value: initial, curve: 0 }]
  return new Envelope(
    points,
    lane.lfo,
    map,
    origin,
    id === 'gainDb' || id === 'trimDb',
    lane[ADDITION],
    !lane.points.length,
    lane[MONITOR],
  )
}

function fadePhase(c: CommonClip, position: number, incoming: boolean): number {
  const length = incoming ? c.fadeIn : c.fadeOut
  if (!length) return 1
  const a = incoming ? (c.fadeRange?.inStart ?? 0) : (c.fadeRange?.outStart ?? 1)
  const b = incoming ? (c.fadeRange?.inEnd ?? 1) : (c.fadeRange?.outEnd ?? 0)
  const t = incoming ? position : position - (c.length - length)
  return a + (b - a) * bound(t / length, 0, 1)
}
function fadeShape(c: CommonClip, value: number) {
  if (c.fadeShape === 'power') return Math.sin(Math.PI * 0.5 * value)
  if (c.fadeShape === 'smooth') return value * value * (3 - 2 * value)
  return value
}
export function clipFade(c: CommonClip, position: number): number {
  let value = 1
  if (c.fadeIn && position < c.fadeIn) value = fadeShape(c, fadePhase(c, position, true))
  if (c.fadeOut && c.length - position <= c.fadeOut) value *= fadeShape(c, fadePhase(c, position, false))
  return value
}

/** Preserve the original curve's progress when cutting through an active
 * fade. The visible durations remain bounded by the trimmed clip length. */
export function sliceFades(
  c: CommonClip,
  from: number,
  length: number,
): Pick<CommonClip, 'fadeIn' | 'fadeOut' | 'fadeRange'> {
  const to = from + length
  const fadeIn = c.fadeIn ? bound(c.fadeIn - from, 0, length) : 0
  const fadeOut = c.fadeOut ? bound(c.fadeOut - (c.length - to), 0, length) : 0
  const inStart = fadeIn ? fadePhase(c, from, true) : 0
  const inEnd = fadeIn ? fadePhase(c, from + fadeIn, true) : 1
  const outStart = fadeOut ? fadePhase(c, to - fadeOut, false) : 1
  const outEnd = fadeOut ? fadePhase(c, to, false) : 0
  const fadeRange =
    inStart === 0 && inEnd === 1 && outStart === 1 && outEnd === 0
      ? undefined
      : { inStart, inEnd, outStart, outEnd }
  return { fadeIn, fadeOut, fadeRange }
}

/** A max-end tree skips inactive spans in logarithmic time even when one
 * long layer overlaps thousands of short regions. No query allocations. */
export class SegmentList<T extends { start: number; end: number }> {
  readonly items: T[]
  private readonly ends?: Float64Array
  private readonly base: number
  constructor(items: T[]) {
    this.items = items.sort((a, b) => a.start - b.start)
    let base = 1
    while (base < items.length) base *= 2
    this.base = base
    if (items.length < 32) return
    const tree = (this.ends = new Float64Array(base * 2).fill(-Infinity))
    for (let i = 0; i < items.length; i++) tree[i + base] = items[i].end
    for (let i = base - 1; i > 0; i--) tree[i] = Math.max(tree[i * 2], tree[i * 2 + 1])
  }
  first(frame: number): number {
    return this.next(frame, 0)
  }
  next(frame: number, index: number): number {
    const items = this.items
    if (index >= items.length || items[index].end > frame) return index
    const tree = this.ends
    if (!tree) {
      while (++index < items.length && items[index].end <= frame) continue
      return index
    }
    let node = this.base + index
    do {
      while (!(node & 1)) node >>= 1
      if (tree[node] > frame) {
        while (node < this.base) {
          node <<= 1
          if (tree[node] <= frame) node++
        }
        return node - this.base
      }
      node++
    } while ((node & -node) !== node)
    return items.length
  }
}
