import { PPQ, RATE, type Range, type Song, type Tempo } from './model'
import { TempoMap } from './engine/time'

type Span = { start: number; end: number; read: number; hold: boolean }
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
function placeTempo(nodes: Tempo[], old: TempoMap, pieces: Span[]) {
  const result: Tempo[] = []
  let cursor = 0
  for (const span of pieces) {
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

function stepped<T extends { tick: number }>(
  nodes: T[],
  old: TempoMap,
  map: TempoMap,
  pieces: Span[],
  same: (a: T, b: T) => boolean,
) {
  const result: T[] = []
  function put(item: T) {
    const last = result.at(-1)
    if (last && Math.abs(last.tick - item.tick) < 1e-7) result[result.length - 1] = item
    else if (!last || !same(last, item)) result.push(item)
  }
  for (const span of pieces) {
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
export function sectionMaps(
  s: Song,
  range: Range,
  at: number,
  duplicate: boolean,
  copyTempo: boolean,
  signatures: boolean,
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
  return { old, map, tempo, meters, keys }
}
