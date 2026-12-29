import { current, isDraft } from 'immer'
import { clipSelection, id, moveClip, sliceClip } from './domain'
import { TempoMap } from './engine/time'
import { arrangeRows, visibleClip } from './folders'
import type { Clip, Project, Range, Song, Track } from './model'
import { retainPasses } from './takes'

/** A ruler selection spans all visible lanes. A lane selection keeps just
 * the touched track IDs, even when the view scrolls or a folder collapses. */
export type EditRange = { range: Range; tracks?: readonly string[] }
type ClipPart = { trackId: string; clip: Clip }
export type ClipBuffer = {
  parts: ClipPart[]
  // A copied region can begin with silence or contain gaps between rows.
  range?: Range
  rows?: string[]
}
type Assets = Project['assets']
const isLane = (t: Track) => t.kind === 'audio' || t.kind === 'instrument'
const editable = (t: Track) => !t.locked && !t.frozen
const overlaps = (c: Clip, r: Range) => c.start < r.end && c.start + c.length > r.start && visibleClip(c)

function checkRange({ start, end }: Range) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > 1e12)
    throw Error('Choose a valid timeline range.')
}
function lanes(song: Song, region: EditRange) {
  checkRange(region.range)
  const ids = region.tracks && new Set(region.tracks)
  return arrangeRows(song, 96)
    .items.map((o) => o.t)
    .filter((t) => (!ids || ids.has(t.id)) && isLane(t))
}

/** A title drag is a whole-clip gesture. Resolve the highlighted rows
 * once, before the preview starts, and keep the grabbed clip primary. */
export function rangeDragIds(song: Song, region: EditRange, grabbed: Clip) {
  if (!overlaps(grabbed, region.range)) return
  const ids = [grabbed.id]
  let included = false
  for (const t of lanes(song, region)) {
    if (!editable(t)) continue
    for (const c of t.clips) {
      if (c.id === grabbed.id) included = true
      else if (overlaps(c, region.range)) ids.push(c.id)
    }
  }
  return included && ids.length > 1 ? ids : undefined
}

export function copyRange(song: Song, region: EditRange, assets: Assets): ClipBuffer {
  const rows = lanes(song, region)
  const map = new TempoMap(song.tempo)
  const { range } = region
  const parts: ClipPart[] = []
  for (const t of rows) {
    if (!editable(t)) continue
    for (const c of t.clips) {
      if (!overlaps(c, range)) continue
      const start = Math.max(c.start, range.start),
        end = Math.min(c.start + c.length, range.end)
      const clip =
        start === c.start && end === c.start + c.length
          ? c
          : sliceClip(c, { start, end }, map, assets, false, true)
      parts.push({ trackId: t.id, clip })
    }
  }
  if (!parts.length) throw Error('No editable clips in this range.')
  const used = new Set(parts.map((p) => p.trackId))
  const first = rows.findIndex((t) => used.has(t.id)),
    last = rows.findLastIndex((t) => used.has(t.id))
  // A lane drag has an explicit top row, even if that row was silent.
  // Preserve locked and empty rows as spacers without copying their contents.
  const band = region.tracks ? rows : rows.slice(first, last + 1)
  return { parts, range: { ...range }, rows: band.map((t) => t.id) }
}

export function copyWhole(song: Song, selection: string[]): ClipBuffer {
  const parts = clipSelection(song, selection).map(({ clip, track }) => ({ clip, trackId: track.id }))
  const used = new Set(parts.map((p) => p.trackId))
  // Clicking titles in reverse order must not swap rows on a bounded paste.
  const rows = arrangeRows(song, 96)
    .items.filter(({ t }) => used.has(t.id))
    .map(({ t }) => t.id)
  return { parts, rows }
}

/** Unlike ripple editing this does not shift anything to the right of
 * the selection, touch track automation or modify hidden loop passes. */
export function eraseRange(song: Song, region: EditRange, assets: Assets) {
  const { range } = region
  const map = new TempoMap(song.tempo)
  let count = 0
  for (const t of lanes(song, region)) {
    if (!editable(t)) continue
    // Scan a snapshot so a short cut in a busy row doesn't create an
    // Immer proxy for each untouched clip. Only replace affected rows.
    let clips = isDraft(t.clips) ? current(t.clips) : t.clips
    if (!clips.some((c) => overlaps(c, range))) continue
    const originals = new Map<string, string>()
    for (const c of clips) {
      if (c.kind === 'audio' && c.take?.index && overlaps(c, range)) originals.set(c.id, id())
    }
    if (originals.size) {
      retainPasses(t, originals)
      clips = t.clips
    }
    const kept: Clip[] = []
    for (const c of clips) {
      if (!overlaps(c, range)) {
        kept.push(c)
        continue
      }
      count++
      const end = c.start + c.length
      const left = c.start < range.start
      if (left) kept.push(sliceClip(c, { start: c.start, end: range.start }, map, assets, false, true))
      if (end > range.end) kept.push(sliceClip(c, { start: range.end, end }, map, assets, left, true))
    }
    t.clips = kept
  }
  return count
}

/** Prepare every destination before making a hole. A ruler paste retains
 * the original lanes. A lane selection or point anchors the first row.
 * Silence and inter-clip offsets are relative to the copied left boundary. */
export function pasteParts(
  song: Song,
  buffer: ClipBuffer,
  assets: Assets,
  at: number,
  region?: EditRange,
  anchor?: string,
) {
  if (!buffer.parts.length) throw Error('Copy clips or a time range first.')
  const originalIds = new Set(buffer.parts.map((p) => p.trackId))
  const dest = new Map<string, Track>()
  const from = buffer.rows ?? [...originalIds]
  const rows = arrangeRows(song, 96)
    .items.map((o) => o.t)
    .filter(isLane)
  const lookup = new Map(rows.map((t) => [t.id, t]))
  const selected = region?.tracks && new Set(region.tracks)
  const targets = selected ? rows.filter((t) => selected.has(t.id)) : rows
  const index = anchor && !region ? rows.findIndex((t) => t.id === anchor) : -1
  if (anchor && !region && index < 0) throw Error('Choose an audio or instrument track to paste.')
  const redirect = !!selected || index >= 0
  for (const [i, source] of from.entries()) {
    if (!originalIds.has(source)) continue
    const t = redirect ? targets[Math.max(0, index) + i] : lookup.get(source)
    if (!t || !editable(t)) throw Error('Choose enough visible, unlocked destination tracks to paste.')
    dest.set(source, t)
  }
  const map = new TempoMap(song.tempo)
  const start = region?.range.start ?? at
  let first = buffer.range?.start ?? Infinity
  if (!buffer.range) for (const { clip } of buffer.parts) first = Math.min(first, clip.start)
  const end = region?.range.end
  const takes = new Map<string, string>()
  const inserts: { track: Track; clip: Clip }[] = []
  for (const item of buffer.parts) {
    const track = dest.get(item.trackId)
    if (!track || track.kind !== (item.clip.kind === 'audio' ? 'audio' : 'instrument'))
      throw Error('Paste audio onto audio tracks and notes onto instrument tracks.')
    const frame = start + (item.clip.start - first)
    if (end !== undefined && frame >= end) continue
    let copy = structuredClone(item.clip)
    copy.id = id()
    delete copy.group
    if (copy.kind === 'audio' && copy.take) {
      const key = copy.take.group
      if (!takes.has(key)) takes.set(key, id())
      copy.take.group = takes.get(key)!
    }
    if (frame !== copy.start) moveClip(copy, frame, map)
    if (end !== undefined && copy.start + copy.length > end)
      copy = sliceClip(copy, { start: copy.start, end }, map, assets, false, true)
    if (copy.start + copy.length > 1e12) throw Error('The pasted clips would exceed the timeline.')
    inserts.push({ track, clip: copy })
  }
  if (!inserts.length) throw Error('The destination ends before the copied material starts.')
  if (region)
    eraseRange(song, { range: region.range, tracks: [...new Set(inserts.map((x) => x.track.id))] }, assets)
  for (const { track, clip } of inserts) track.clips.push(clip)
  return { selected: inserts.map((x) => x.clip.id), track: inserts[0].track.id }
}
