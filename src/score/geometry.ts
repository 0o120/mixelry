import type { KeyChange, Measure, Score, Symbol } from './notation'
import type { Clef } from './signature'
import { cancellations, signatureAt, stepY } from './signature'
import { flags, inkFor, pulseRange, stemGroups, type Placement } from './placement'

export { headWidth, flags } from './placement'
const MAX_BAR = 8192
export const PAGE = 1024
export const measureWidth = (score: Score) => Math.max(284, Math.min(2200, 48 + score.maxSlots * 20))
export const meterDigits = (beats: number, unit: number) =>
  Math.max(String(beats).length, String(unit).length)
export const prefixWidth = (score: Score) =>
  74 +
  score.keys.reduce((max, k) => Math.max(max, Math.abs(k.fifths)), 0) * 11 +
  (score.meters.reduce((n, m) => Math.max(n, meterDigits(m.beats, m.unit)), 1) - 1) * 16

type Gap = { at: number; x: number; width: number; key?: KeyChange; meter?: boolean }
type Position = { tick: number; x: number; left: number; right: number; extra: number }

/** Each onset reserves the ink for flags and accidental columns. Intervals
 * with spare space absorb the difference. The playhead, pointer and layout
 * all use this same invertible piecewise-linear time transform. */
export class MeasureScale {
  readonly gaps: Gap[] = []
  readonly ink: ReturnType<typeof inkFor>
  readonly width: number
  readonly squeezed: boolean
  private readonly points: Position[]
  constructor(
    readonly bar: Measure,
    width: number,
    first = false,
  ) {
    const points = new Map<number, Position>()
    function at(tick: number) {
      let item = points.get(tick)
      if (!item) {
        item = { tick, x: 0, left: 0, right: 0, extra: 0 }
        points.set(tick, item)
      }
      return item
    }
    const start = at(bar.start)
    at(bar.end)
    this.ink = inkFor(bar)
    for (const [tick, shape] of this.ink.onsets) {
      const point = at(tick)
      point.left = Math.max(7, shape.left)
      point.right = Math.max(7, shape.right)
    }
    for (const change of bar.keyChanges) {
      if (first && change.tick === bar.start) continue
      const n = Math.abs(change.fifths) + cancellations(change.previous, change.fifths)
      this.gaps.push({ at: change.tick, x: 0, width: Math.max(24, 10 + n * 11), key: change })
    }
    if (!first && bar.meterChange)
      this.gaps.push({
        at: bar.start,
        x: 0,
        width: 30 + 16 * (meterDigits(bar.meter.beats, bar.meter.unit) - 1),
        meter: true,
      })
    const total = this.gaps.reduce((sum, gap) => sum + gap.width, 0)
    const squeeze = Math.min(1, (MAX_BAR * 0.55) / Math.max(1, total))
    for (const gap of this.gaps) {
      gap.width *= squeeze
      at(gap.at).extra += gap.width
    }
    const ordered = [...points.values()].sort((a, b) => a.tick - b.tick)
    this.points = ordered
    const lead = (point: Position) => (point.extra ? Math.max(15, point.left + 3) : point.left)
    start.x = Math.max(25, lead(start) + 5) + start.extra
    let minimumWidth = start.x + 15
    for (let i = 1; i < ordered.length; i++) {
      const point = ordered[i]
      minimumWidth += ordered[i - 1].right + lead(point) + 4 + point.extra
    }
    this.squeezed = minimumWidth > MAX_BAR || squeeze < 1
    this.width = width = Math.min(MAX_BAR, Math.max(width, Math.ceil(minimumWidth)))
    const distance = Math.max(1, width - 15 - start.x)
    const available = Math.max(1, distance - total * squeeze + start.extra)
    const segments = ordered.slice(1).map((point, i) => {
      const prev = ordered[i]
      const target = (available * (point.tick - prev.tick)) / (bar.end - bar.start)
      const minimum = lead(point) + prev.right + 4
      return { target, minimum, extra: point.extra }
    })
    const required = segments.reduce((sum, d) => sum + d.minimum + d.extra, 0)
    const flexible = segments.reduce((sum, d) => sum + Math.max(0, d.target - d.minimum), 0)
    let x = start.x
    for (let i = 0; i < segments.length; i++) {
      const { target, minimum, extra } = segments[i]
      const share = flexible > 0 ? Math.max(0, target - minimum) / flexible : 1 / segments.length
      x +=
        required > distance
          ? ((minimum + extra) * distance) / required
          : minimum + extra + (distance - required) * share
      ordered[i + 1].x = x
    }
    for (const gap of this.gaps) {
      const point = at(gap.at)
      gap.x = point.x - lead(point) - point.extra
      point.extra -= gap.width
    }
  }

  private segment(field: 'tick' | 'x', value: number) {
    let lo = 0,
      hi = this.points.length - 1
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (this.points[mid][field] <= value) lo = mid
      else hi = mid
    }
    return lo
  }

  x(tick: number) {
    const i = this.segment('tick', tick),
      a = this.points[i],
      b = this.points[i + 1]
    return a.x + ((b.x - a.x) * (tick - a.tick)) / (b.tick - a.tick)
  }

  tickAt(x: number) {
    const i = this.segment('x', x),
      a = this.points[i],
      b = this.points[i + 1]
    const value = a.tick + ((b.tick - a.tick) * (x - a.x)) / (b.x - a.x)
    return Math.max(this.bar.start, Math.min(this.bar.end, value))
  }
}

function firstOnLine(score: Score, number: number, start: number, base: number, available: number) {
  const bar = score.get(number)
  const segment = (end: number) => new MeasureScale(score.segment(number, start, end), base, true)
  const whole = segment(bar.end)
  if (whole.width <= available) return whole
  // Prefer a full pulse boundary. Only try smaller grid divisions if
  // even one beat needs more space than this page can offer.
  let step = bar.group
  const minimum = Math.min(score.grid, step)
  while (true) {
    let low = 1,
      high = Math.ceil((bar.end - start) / step) - 1
    let fitting: MeasureScale | undefined
    while (low <= high) {
      const count = Math.floor((low + high) / 2)
      const candidate = segment(Math.min(bar.end, start + step * count))
      if (candidate.width <= available) {
        fitting = candidate
        low = count + 1
      } else high = count - 1
    }
    if (fitting) return fitting
    if (step <= minimum) return segment(Math.min(bar.end, start + minimum))
    step = Math.max(minimum, step / ((step / minimum) % 3 === 0 ? 3 : 2))
  }
}

/** Fit whole measures when possible and continue unusually dense bars
 * onto the next system at the same staff scale. */
export function printLine(score: Score, first: number, last: number, target = 1340, resume?: number) {
  const prefix = prefixWidth(score)
  const bars: { number: number; left: number; width: number; start: number; end: number }[] = []
  const base = Math.min(430, measureWidth(score))
  let total = prefix
  let nextStart: number | undefined
  for (let number = first; number <= last && bars.length < 4; number++) {
    const bar = score.get(number)
    const scale =
      number === first
        ? firstOnLine(score, number, resume ?? bar.start, base, target - prefix)
        : new MeasureScale(bar, base, false)
    if (bars.length && total + scale.width > target) break
    bars.push({ number, left: total, width: scale.width, start: scale.bar.start, end: scale.bar.end })
    total += scale.width
    if (scale.bar.continues) {
      nextStart = scale.bar.end
      break
    }
  }
  if (total < target && bars.length) {
    const extra = Math.min(base * 0.35, (target - total) / bars.length)
    for (let i = 0; i < bars.length; i++) {
      bars[i].left += extra * i
      bars[i].width += extra
    }
  }
  return {
    first,
    prefix,
    bars,
    width: Math.max(total, target),
    nextStart,
    nextBar: nextStart === undefined ? first + bars.length : first,
  }
}

/** Widths become exact when a measure first enters the viewport. A long
 * clip has a small page-local offset table and a bounded plan cache. */
export class ScoreStrip {
  private readonly offsets: Float64Array
  private readonly cache = new Map<number, MeasureScale>()
  constructor(
    readonly score: Score,
    readonly first: number,
    readonly last: number,
    readonly base: number,
  ) {
    this.offsets = Float64Array.from({ length: last - first + 2 }, (_, i) => i * base)
  }
  get width() {
    return this.offsets[this.offsets.length - 1]
  }
  left(bar: number) {
    return this.offsets[bar - this.first]
  }
  at(x: number) {
    let lo = 0,
      hi = this.offsets.length - 1
    while (hi - lo > 1) {
      const middle = (lo + hi) >>> 1
      if (this.offsets[middle] <= x) lo = middle
      else hi = middle
    }
    return this.first + lo
  }
  scale(bar: number) {
    let value = this.cache.get(bar)
    if (value) return value
    value = new MeasureScale(this.score.get(bar), this.base, bar === this.first)
    const index = bar - this.first
    if (index >= 0 && bar <= this.last) {
      const change = value.width - (this.offsets[index + 1] - this.offsets[index])
      if (Math.abs(change) > 1e-5)
        for (let i = index + 1; i < this.offsets.length; i++) this.offsets[i] += change
    }
    if (this.cache.size >= 20) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(bar, value)
    return value
  }
  viewport(scroll: number, width: number) {
    const first = this.at(scroll)
    let to = first
    while (to < this.last && this.left(to) + this.scale(to).width < scroll + width) to++
    to = Math.min(this.last, to + 1)
    let squeezed = false
    for (let i = first; i <= to; i++) if (this.scale(i).squeezed) squeezed = true
    const from = this.cache.has(first - 1) ? first - 1 : first
    return { first, from, to, squeezed }
  }
  signature(scroll: number) {
    const first = this.at(scroll)
    const scale = this.scale(first)
    const x = scroll - this.left(first)
    const tick =
      x < scale.x(scale.bar.start) && first !== this.first
        ? Math.max(0, scale.bar.start - 1e-5)
        : scale.tickAt(x)
    return { key: this.score.key(tick), meter: signatureAt(this.score.meters, tick)! }
  }
}

export type Stem = { up: boolean; x: number; from: number; to: number; beamed: boolean }
export type Beam = { x1: number; x2: number; y: number }
export type StaffEvent = { symbol: Symbol; x: number; stem?: Stem; placement: Placement }

/** Separate sixteenth-triplet brackets within each quarter beat. Merge
 * overlapping time spans when different written durations share a group. */
function tuplets(items: StaffEvent[], bar: Measure, voice: number, total: number) {
  const spans: { start: number; end: number; y: number }[] = []
  for (const { symbol, placement } of items) {
    if (!symbol.triplet || placement.hidden) continue
    const { start, end } = pulseRange(symbol, bar)
    const last = spans.at(-1)
    if (last && start < last.end - 1e-6) {
      last.start = Math.min(last.start, start)
      last.end = Math.max(last.end, end)
    } else spans.push({ start, end, y: 0 })
  }
  let first = 0
  for (const span of spans) {
    while (first < items.length && items[first].symbol.end <= span.start) first++
    let top = -20,
      bottom = 60
    let above = voice % 2 === 0,
      found = false
    for (let j = first; j < items.length && items[j].symbol.start < span.end; j++) {
      const point = items[j]
      if (point.placement.hidden) continue
      if (!found && total === 1 && point.stem) {
        above = point.stem.up
        found = true
      }
      top = Math.min(top, point.placement.top)
      bottom = Math.max(bottom, point.placement.bottom)
    }
    span.y = above ? top - 12 : bottom + 12
  }
  return spans
}

export function rhythm(events: Symbol[], clef: Clef, scale: MeasureScale, voice: number, total: number) {
  const items: StaffEvent[] = events.map((symbol) => ({
    symbol,
    placement: scale.ink.events.get(symbol)!,
    x: symbol.centered
      ? (scale.x(scale.bar.start) + scale.x(scale.bar.end)) / 2
      : scale.x(symbol.start) + (scale.ink.events.get(symbol)?.dx ?? 0),
  }))
  const beams: Beam[] = []
  const groups = scale.ink.groups.get(events) ?? stemGroups(events, clef, scale.bar, voice, total)
  for (const { first: i, stop, up, tip, beamed, levels } of groups) {
    for (let j = i; j < stop; j++) {
      const item = items[j]
      const from = item.symbol.heads.reduce(
        (edge, head) => {
          const at = stepY(clef, head.step)
          return up ? Math.max(edge, at) : Math.min(edge, at)
        },
        up ? -Infinity : Infinity,
      )
      item.stem = { up, from, x: item.x + (up ? 5.35 : -5.35), to: tip, beamed }
    }
    if (beamed)
      for (let level = 1; level <= levels; level++) {
        const y = tip + (up ? 1 : -1) * (2 + (level - 1) * 6.4)
        let j = i
        while (j < stop) {
          if (flags(items[j].symbol) < level) {
            j++
            continue
          }
          const first = j
          while (j + 1 < stop && flags(items[j + 1].symbol) >= level) j++
          const x1 = items[first].stem!.x
          const x2 = first !== j ? items[j].stem!.x : x1 + (j === i ? 9 : -9)
          beams.push({ x1, x2, y })
          j++
        }
      }
  }
  return { items, beams, tuplets: tuplets(items, scale.bar, voice, total) }
}
