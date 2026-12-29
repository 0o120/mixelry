import { PPQ, RATE, type Range, type Song, type Tempo } from './model'
import { TempoMap } from './engine/time'
import { id } from './domain'
import { MAX_CHORDS, type ChordChange } from './harmony/state'

export type Span = { start: number; end: number; read: number; hold: boolean; source?: Song; map?: TempoMap }
function spans(source: Range, at: number, duplicate: boolean) {
  const { start, end } = source
  const through = at + end - start
  const cuts = [...new Set([0, at, through, ...(duplicate ? [] : [start, end])])].sort((a, b) => a - b)
  return cuts.map((f, i): Span => {
    const moved = f >= at && f < through
    const hold = !duplicate && !moved && f >= start && f < end
    return { start: f, end: cuts[i + 1] ?? Infinity, read: moved ? start + f - at : hold ? start : f, hold }
  })
}

function segment<T extends { tick: number }>(nodes: T[], tick: number) {
  let a = -1,
    b = nodes.length
  while (b - a > 1) {
    const mid = (a + b) >>> 1
    if (nodes[mid].tick <= tick + 1e-8) a = mid
    else b = mid
  }
  return a
}

/** Copy a tempo envelope in physical time. Rebase the surviving tick
 * coordinates so the destination, including its far edge, remains fixed in
 * frames. endBpm allows a ramp followed by a step at precisely that edge. */
function placeTempo(originalNodes: Tempo[], originalMap: TempoMap, pieces: Span[]) {
  const result: Tempo[] = []
  let cursor = 0
  for (const span of pieces) {
    const old = span.map ?? originalMap
    const nodes = span.source?.tempo ?? originalNodes
    const first = old.frameToTick(span.read),
      duration = span.end - span.start
    const last = Number.isFinite(duration) ? old.frameToTick(span.read + duration) : Infinity
    const index = Math.max(0, segment(nodes, first))
    if (span.hold) {
      const bpm = old.bpmAt(first)
      result.push({ tick: cursor, bpm })
      cursor += (duration * PPQ * bpm) / (60 * RATE)
      continue
    }
    for (let i = index; i < nodes.length && nodes[i].tick < last - 1e-8; i++) {
      const original = nodes[i],
        next = nodes[i + 1]
      const a = Math.max(first, original.tick)
      const b = Math.min(last, next?.tick ?? Infinity)
      if (b <= a) continue
      const ramp = original.ramp && !!next
      const slope = ramp ? ((original.endBpm ?? next.bpm) - original.bpm) / (next.tick - original.tick) : 0
      const item: Tempo = {
        ...original,
        tick: cursor + (i === index ? 0 : a - first),
        bpm: original.bpm + slope * (a - original.tick),
      }
      if (ramp) item.endBpm = original.bpm + slope * (b - original.tick)
      else {
        delete item.ramp
        delete item.endBpm
      }
      result.push(item)
    }
    cursor += last - first
  }
  for (let i = 0; i < result.length; i++) {
    const item = result[i],
      next = result[i + 1]
    if (next && item.endBpm !== undefined && Math.abs(item.endBpm - next.bpm) < 1e-9) delete item.endBpm
  }
  return result.filter(
    (node, i) => !i || node.ramp || result[i - 1].ramp || Math.abs(result[i - 1].bpm - node.bpm) > 1e-10,
  )
}

export function tempoSequence(items: { clock: Song; start: number; end: number }[]) {
  const first = items[0]
  if (!first) throw Error('Choose a song before building the tempo map.')
  return placeTempo(
    first.clock.tempo,
    new TempoMap(first.clock.tempo),
    items.map(({ clock, start, end }, i) => ({
      source: clock,
      map: new TempoMap(clock.tempo),
      start,
      end: i === items.length - 1 ? Infinity : end,
      read: 0,
      hold: false,
    })),
  )
}

function stepped<T extends { tick: number }>(
  originalNodes: T[],
  originalMap: TempoMap,
  map: TempoMap,
  pieces: Span[],
  same: (a: T, b: T) => boolean,
  incoming?: T[],
) {
  const result: T[] = []
  function put(item: T) {
    const last = result.at(-1)
    if (last && Math.abs(last.tick - item.tick) < 1e-7) result[result.length - 1] = item
    else if (!last || !same(last, item)) result.push(item)
  }
  for (const span of pieces) {
    const old = span.map ?? originalMap
    const nodes = span.source && incoming ? incoming : originalNodes
    const first = old.frameToTick(span.read)
    const index = segment(nodes, first)
    if (index >= 0) put({ ...nodes[index], tick: map.frameToTick(span.start) })
    if (span.hold) continue
    for (let i = index + 1; i < nodes.length; i++) {
      const frame = span.start + (old.exactFrame(nodes[i].tick) - span.read)
      if (frame >= span.end - 1e-7) break
      const at = map.frameToTick(frame)
      put({ ...nodes[i], tick: Math.abs(Math.round(at) - at) < 1e-7 ? Math.round(at) : at })
    }
  }
  return result
}
/** Splice continuous tempo ramps and stepped signatures between two
 * immutable arrangements at fixed project frames. The suffix remains an
 * exact continuation of the receiving time map even after a shortened cut. */
export function assemblyMaps(current: Song, source: Song, pieces: Span[]) {
  const old = new TempoMap(current.tempo)
  const tempo = placeTempo(current.tempo, old, pieces)
  const map = new TempoMap(tempo)
  const meters = stepped(
    current.meters,
    old,
    map,
    pieces,
    (a, b) => a.beats === b.beats && a.unit === b.unit,
    source.meters,
  )
  const withKey = (s: Song) =>
    s.keys?.[0]?.tick === 0 ? s.keys : [{ tick: 0, fifths: 0, minor: false }, ...(s.keys ?? [])]
  const keys =
    current.keys?.length || source.keys?.length
      ? stepped(
          withKey(current),
          old,
          map,
          pieces,
          (a, b) => a.fifths === b.fifths && a.minor === b.minor,
          withKey(source),
        )
      : undefined
  const withChord = (s: Song): ChordChange[] =>
    s.chords?.[0]?.tick === 0
      ? s.chords
      : [{ id: id(), tick: 0, quality: 'none', root: 0, inversion: 0 }, ...(s.chords ?? [])]
  const chords =
    current.chords?.length || source.chords?.length
      ? stepped(
          withChord(current),
          old,
          map,
          pieces,
          (a, b) =>
            a.id === b.id && a.root === b.root && a.inversion === b.inversion && a.quality === b.quality,
          withChord(source),
        )
      : undefined
  if (chords) {
    if (chords[0]?.quality === 'none') chords.shift()
    const used = new Set<string>()
    if (chords.length > MAX_CHORDS) throw Error('The arrangement contains too many chord changes.')
    for (const c of chords) {
      if (used.has(c.id)) c.id = id()
      used.add(c.id)
    }
  }
  return { tempo, meters, keys, chords }
}

export function sectionMaps(
  s: Song,
  range: Range,
  at: number,
  duplicate: boolean,
  copyTempo: boolean,
  signatures: boolean,
  harmony = false,
) {
  const old = new TempoMap(s.tempo)
  const pieces = spans(range, at, duplicate)
  const tempo = copyTempo ? placeTempo(s.tempo, old, pieces) : s.tempo
  const map = copyTempo ? new TempoMap(tempo) : old
  const meters = signatures
    ? stepped(s.meters, old, map, pieces, (a, b) => a.unit === b.unit && a.beats === b.beats)
    : s.meters
  const keys =
    signatures && s.keys?.length
      ? stepped(
          s.keys[0].tick > 0 ? [{ tick: 0, fifths: 0, minor: false }, ...s.keys] : s.keys,
          old,
          map,
          pieces,
          (a, b) => a.fifths === b.fifths && a.minor === b.minor,
        )
      : s.keys
  let chords = s.chords
  if (harmony && chords?.length) {
    // A region that starts before the first event must stop any harmony
    // already present at its destination. Restore the old chord on exit.
    const none: ChordChange = { tick: 0, id: id(), root: 0, quality: 'none', inversion: 0 }
    const items = stepped(
      chords[0].tick > 0 ? [none, ...chords] : chords,
      old,
      map,
      pieces,
      (a, b) => a.id === b.id,
    )
    const seen = new Set<string>()
    const original = new Map(chords.map((c) => [c.id, old.exactFrame(c.tick)]))
    if (items[0]?.quality === 'none' && items[0].tick === 0) items.shift()
    if (items.length > MAX_CHORDS) throw Error('This edit exceeds the maximum number of chord changes.')
    chords = items.map((c) => {
      const frame = original.get(c.id)
      if (
        seen.has(c.id) ||
        (frame !== undefined && duplicate && Math.abs(frame - map.exactFrame(c.tick)) > 1e-6)
      )
        return { ...c, id: id() }
      seen.add(c.id)
      return c
    })
  }
  return { old, map, tempo, meters, keys, chords }
}

/** Inserting a gap holds the chord already in effect. Cutting a range
 * restores the chord heard immediately after it, including across ramps. */
export function rippleChords(chords: ChordChange[], range: Range, insert: boolean, map: TempoMap) {
  const first = map.frameToTick(range.start)
  const last = map.frameToTick(range.end)
  const shifted: ChordChange[] = []
  const width = range.end - range.start
  let boundary: ChordChange | undefined
  for (const chord of chords) {
    if (chord.tick < first - 1e-8) {
      shifted.push(chord)
      continue
    }
    if (!insert && chord.tick <= last + 1e-8) {
      boundary = { ...chord, tick: first }
      continue
    }
    if (boundary) {
      shifted.push(boundary)
      boundary = undefined
    }
    const tick = map.frameToTick(map.exactFrame(chord.tick) + (insert ? width : -width))
    if (!Number.isFinite(tick) || tick > 1e12) throw Error('Chord change would fall outside the project.')
    shifted.push({ ...chord, tick: Math.max(0, tick) })
  }
  if (boundary) shifted.push(boundary)
  return shifted
}
