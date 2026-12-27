import type { Measure, Symbol } from './notation'
import { PPQ } from '../model'
import { signatureAt, stepY, type Clef } from './signature'

export const headWidth = (denominator: number) => (denominator === 1 ? 16.88 : 11.8)
export const flags = (symbol: Symbol) => Math.max(0, Math.log2(symbol.denominator) - 2)

export function pulseRange(event: Symbol, bar: Measure) {
  const width = event.triplet
    ? Math.min((8 * PPQ) / event.denominator, event.length > bar.group ? Infinity : bar.group)
    : bar.group
  const start = bar.start + Math.floor((event.start - bar.start) / width + 1e-9) * width
  return { start, end: Math.min(bar.end, Math.max(event.end, start + width)) }
}

export type HeadPlacement = {
  dx: number
  accidentalX?: number
  dotX?: number
  dotY?: number
  tieBelow: boolean
}
export type Placement = {
  dx: number
  heads: HeadPlacement[]
  restShift: number
  hidden: boolean
  top: number
  bottom: number
  left: number
  right: number
}
export type StemGroup = {
  first: number
  stop: number
  up: boolean
  tip: number
  beamed: boolean
  levels: number
}
type Entry = { symbol: Symbol; placement: Placement; voice: number; total: number }
type Ink = {
  onsets: Map<number, { left: number; right: number }>
  events: Map<Symbol, Placement>
  groups: Map<Symbol[], StemGroup[]>
  anchors: Map<number, Map<string, number>>
}

export function stemGroups(events: Symbol[], clef: Clef, bar: Measure, voice: number, total: number) {
  const section = (event: Symbol) => pulseRange(event, bar).start
  const groups: StemGroup[] = []
  for (let i = 0; i < events.length;) {
    const first = events[i]
    if (first.rest || first.denominator === 1) {
      i++
      continue
    }
    let stop = i + 1
    if (flags(first))
      while (stop < events.length) {
        const next = events[stop]
        if (
          next.rest ||
          !flags(next) ||
          section(next) !== section(first) ||
          signatureAt(bar.keyChanges, next.start) !== signatureAt(bar.keyChanges, first.start)
        )
          break
        stop++
      }
    let hi = -Infinity,
      lo = Infinity,
      levels = 0
    for (let j = i; j < stop; j++) {
      const symbol = events[j]
      levels = Math.max(levels, flags(symbol))
      for (const head of symbol.heads) {
        const y = stepY(clef, head.step)
        hi = Math.max(hi, y)
        lo = Math.min(lo, y)
      }
    }
    const up = total > 1 ? voice % 2 === 0 : hi + lo >= 40
    const height = 34 + Math.max(0, levels - 2) * 5
    const tip = up ? Math.min(20, lo - height) : Math.max(20, hi + height)
    groups.push({ first: i, stop, beamed: stop - i > 1, up, tip, levels })
    i = stop
  }
  return groups
}

function placement(symbol: Symbol, clef: Clef, stem?: StemGroup): Placement {
  const out: Placement = {
    dx: 0,
    heads: [],
    restShift: 0,
    hidden: false,
    top: Infinity,
    bottom: -Infinity,
    left: 0,
    right: 0,
  }
  if (symbol.rest) return out
  const up = stem?.up ?? true
  const width = headWidth(symbol.denominator)
  const columns: number[] = []
  // Upstems start at the bottom head, downstems at the top. Consecutive
  // seconds alternate sides of the stem. Chromatic clusters can need
  // additional columns when more than two heads occupy the same space.
  for (let i = 0; i < symbol.heads.length; i++) {
    const index = up ? i : symbol.heads.length - 1 - i
    const y = stepY(clef, symbol.heads[index].step)
    let column = 0
    while (columns[column] !== undefined && Math.abs(columns[column] - y) < 9) column++
    columns[column] = y
    const dx = (up ? 1 : -1) * column * (width - 1.05)
    out.heads[index] = { dx, tieBelow: symbol.heads.length > 1 ? index < symbol.heads.length / 2 : up }
    const side = width / 2 + (y <= -10 || y >= 50 ? 4 : 0)
    out.left = Math.min(out.left, dx - side)
    out.right = Math.max(out.right, dx + side)
    out.top = Math.min(out.top, y - 5)
    out.bottom = Math.max(out.bottom, y + 5)
  }
  if (stem) {
    out.top = Math.min(out.top, stem.tip - 2)
    out.bottom = Math.max(out.bottom, stem.tip + 2)
    if (!stem.beamed && stem.levels > 0) out.right = Math.max(out.right, stem.up ? 17 : 8)
  }
  if (symbol.dotted) {
    const used: number[] = []
    const edge = out.right + 3
    for (let i = 0; i < out.heads.length; i++) {
      const y = stepY(clef, symbol.heads[i].step)
      const line = y % 10 === 0
      const preferred = line ? y + (up ? -5 : 5) : y
      let dy = preferred,
        column = 0
      while (used.includes(dy + column * 1024)) {
        if (line && dy === preferred) dy = 2 * y - preferred
        else {
          column++
          dy = preferred
        }
      }
      used.push(dy + column * 1024)
      const x = edge + column * 6
      out.heads[i].dotX = x
      out.heads[i].dotY = dy
      out.right = Math.max(out.right, x + 5)
    }
  }
  return out
}

function alignAtTick(entries: Entry[], clef: Clef) {
  const chords = entries.filter((entry) => !entry.symbol.rest)
  let left = 0,
    right = 0
  const signs: { y: number; index: number; placement: Placement }[] = []
  const occupied: Placement[] = []
  for (const { symbol, placement: p } of chords) {
    let edge = -Infinity
    if (occupied.length > 32) edge = right
    else
      for (const other of occupied) {
        if (other.top > p.bottom + 2 || other.bottom < p.top - 2) continue
        edge = Math.max(edge, other.dx + other.right)
      }
    p.dx = Math.max(0, edge + 4 - p.left)
    occupied.push(p)
    left = Math.min(left, p.dx + p.left)
    right = Math.max(right, p.dx + p.right)
    for (let i = 0; i < symbol.heads.length; i++) {
      const head = symbol.heads[i]
      if (head.accidental !== undefined) signs.push({ y: stepY(clef, head.step), index: i, placement: p })
    }
  }
  // Center displaced voices at the common rhythmic anchor. All accidental
  // columns are shared by the staff at this instant, including other voices.
  if (chords.length > 1) {
    const shift = (left + right) / 2
    for (const p of occupied) p.dx -= shift
    left -= shift
    right -= shift
  }
  const columns: number[] = []
  const boundary = left
  for (const { y, index, placement: p } of signs.sort((a, b) => a.y - b.y)) {
    let column = 0
    while (columns[column] !== undefined && y - columns[column] < 34) column++
    columns[column] = y
    const sign = boundary - 13 - column * 12
    p.heads[index].accidentalX = sign - p.dx
    left = Math.min(left, sign)
  }

  const rests = new Set<number>()
  for (const { symbol, placement: p, voice, total } of entries) {
    if (!symbol.rest) continue
    // Identical rhythmic gaps share a rest glyph. Different durations
    // keep distinct, line-aligned rests clear of notes and stems.
    if (rests.has(symbol.end)) {
      p.hidden = true
      continue
    }
    rests.add(symbol.end)
    const preferred = voice % 2 ? 1 : -1
    const choices =
      total === 1
        ? [0]
        : [
            10 * preferred,
            20 * preferred,
            30 * preferred,
            0,
            -10 * preferred,
            -20 * preferred,
            -30 * preferred,
          ]
    const half = flags(symbol) >= 2 ? 18 : 13
    const shift = choices.find((offset) =>
      occupied.every((other) => other.top > 20 + offset + half || other.bottom < 20 + offset - half),
    )
    p.restShift = shift ?? 10 * preferred
    p.top = 20 + p.restShift - half
    p.bottom = 20 + p.restShift + half
    p.left = -9
    p.right = symbol.dotted ? 15 : 9
    if (shift === undefined) p.dx = right + 13
    occupied.push(p)
    left = Math.min(left, p.dx + p.left)
    right = Math.max(right, p.dx + p.right)
  }
  return { left: Math.ceil(-left), right: Math.ceil(right) }
}

const plans = new WeakMap<Measure, Ink>()
/** Compute the same geometry for pointer mapping, SVG, printing and cursor
 * tracking. A WeakMap follows the score's bounded measure cache. */
export function inkFor(bar: Measure): Ink {
  const saved = plans.get(bar)
  if (saved) return saved
  const result: Ink = { onsets: new Map(), events: new Map(), groups: new Map(), anchors: new Map() }
  for (const [staff, voices] of bar.voices.entries()) {
    const clef = bar.clefs[staff]
    const onsets = new Map<number, Entry[]>()
    for (const [voice, part] of voices.entries()) {
      const groups = stemGroups(part.events, clef, bar, voice, voices.length)
      result.groups.set(part.events, groups)
      let group = 0
      for (let i = 0; i < part.events.length; i++) {
        const symbol = part.events[i]
        while (group < groups.length && groups[group].stop <= i) group++
        const stem = groups[group]?.first <= i ? groups[group] : undefined
        const p = placement(symbol, clef, stem)
        result.events.set(symbol, p)
        if (symbol.centered) continue
        const column = onsets.get(symbol.start) ?? []
        column.push({ symbol, placement: p, voice, total: voices.length })
        onsets.set(symbol.start, column)
      }
    }
    for (const [time, entries] of onsets) {
      const shape = alignAtTick(entries, clef)
      for (const { symbol, placement } of entries)
        if (symbol.from) {
          const anchors = result.anchors.get(time) ?? new Map<string, number>()
          for (let i = 0; i < symbol.heads.length; i++)
            anchors.set(symbol.heads[i].id, placement.dx + placement.heads[i].dx)
          result.anchors.set(time, anchors)
        }
      const old = result.onsets.get(time)
      result.onsets.set(time, {
        left: Math.max(shape.left, old?.left ?? 0),
        right: Math.max(shape.right, old?.right ?? 0),
      })
    }
  }
  plans.set(bar, result)
  return result
}
