import { targets } from '../automation'
import { assembleDialogue } from '../conform/dialogue'
import { picturePart } from '../arrange'
import { id, sliceClip, routeSafe } from '../domain'
import { TempoMap } from '../engine/time'
import { envelopeSlice } from '../envelope-edit'
import type { Clip, Lane, Marker, Point, Project, Range, Song, Track } from '../model'
import { assemblyMaps, type Span } from '../section-map'
import { checkJSON, checkRevision } from '../storage/validate'
import { transferTiming } from '../transfer/timing'

import { valid, validArrangement, type Arrangement } from './state'
export type Edit = Omit<Arrangement, 'inserted'> & { parts: (Range & { blank?: boolean })[]; reel?: boolean }
export type Cut = Span & { incoming: boolean; from: Song; clock: TempoMap; blank?: boolean }
export const maxParts = 128

export function layout(current: Song, source: Song, edit: Edit) {
  const target = edit.target
  if (
    !valid(target) ||
    !edit.parts.length ||
    edit.parts.length > (edit.reel ? 8192 : maxParts) ||
    !edit.parts.every(valid)
  )
    throw Error('Choose a non-empty destination and 1 to 128 valid source ranges.')
  const old = new TempoMap(current.tempo),
    map = new TempoMap(source.tempo)
  const parts: Cut[] = []
  let cursor = target.start
  if (cursor > 0)
    parts.push({ start: 0, end: cursor, read: 0, from: current, clock: old, incoming: false, hold: false })
  for (const p of edit.parts) {
    const length = p.end - p.start
    parts.push({
      start: cursor,
      end: cursor + length,
      read: p.start,
      blank: p.blank,
      from: source,
      clock: map,
      source,
      map,
      incoming: true,
      hold: false,
    })
    cursor += length
  }
  const inserted = { start: target.start, end: cursor }
  if (!valid(inserted)) throw Error('The alternate is longer than the timeline.')
  parts.push({
    start: cursor,
    end: Infinity,
    read: target.end,
    from: current,
    clock: old,
    incoming: false,
    hold: false,
  })
  return { parts, inserted, shift: cursor - target.end }
}
function sliceOf(p: Cut, start: number, end: number) {
  const left = Math.max(start, p.read),
    right = Math.min(end, p.read + (p.end - p.start))
  if (right <= left) return
  return { start: left, end: right }
}

function arrangeMarkers(current: Song, parts: Cut[], target: Range, shift: number) {
  const next: Marker[] = []
  const reserved = new Set<string>()
  const incoming = new Map<string, Marker | null>()
  const allowed = new Set(current.tracks.map((t) => t.id))
  const containers = new Set<string>()
  for (const m of current.markers) {
    if (m.end !== undefined && m.frame < target.start && m.end > target.end) {
      next.push({ ...m, end: m.end + shift })
      containers.add(m.id)
      reserved.add(m.id)
    }
  }
  for (const p of parts) {
    if (p.blank) continue
    for (const m of p.from.markers) {
      if (containers.has(m.id)) continue
      const overlap = sliceOf(p, m.frame, m.end ?? m.frame + 1)
      if (!overlap) continue
      if (m.trackIds?.some((key) => !allowed.has(key)))
        throw Error('A copied region refers to a missing track. Turn off markers or restore it first.')
      if (next.length >= 100000) throw Error('This edit would create too many regions. Choose fewer parts.')
      const delta = p.start - p.read
      const copy = { ...m, frame: overlap.start + delta }
      if (m.end !== undefined) copy.end = overlap.end + delta
      if (p.incoming) {
        incoming.set(m.id, incoming.has(m.id) ? null : copy)
        copy.id = id()
      } else {
        if (reserved.has(copy.id)) copy.id = id()
        reserved.add(copy.id)
      }
      next.push(copy)
    }
  }
  // Retain an existing marker outside the edit, or a unique move. If
  // several copies replace it, require a new batch assignment rather
  // than silently publishing a different section under a known asset ID.
  for (const [key, copy] of incoming) if (copy && !reserved.has(key)) copy.id = key
  return next.sort((a, b) => a.frame - b.frame)
}

function assembledLanes(original: Lane[], incoming: Lane[], parts: Cut[], base: Map<string, number>) {
  const a = new Map(original.map((l) => [l.param, l])),
    b = new Map(incoming.map((l) => [l.param, l]))
  const result: Lane[] = []
  for (const param of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(param),
      right = b.get(param)
    if (right && !left && !base.has(param))
      throw Error(
        'A source automation lane needs a missing processor. Keep the current automation or restore the processor first.',
      )
    // Transfer only base values. Changing modulators globally for a local
    // time selection would change material outside the intended edit.
    const template: Lane = left ?? { param, points: [] }
    if (!left?.points.length && !right?.points.length) {
      if (left) result.push(left)
      continue
    }
    const fallback = [{ frame: 0, value: base.get(param) ?? 0, curve: 0 }]
    const points: Point[] = []
    for (const p of parts) {
      const selected = p.blank ? undefined : p.incoming ? right : left
      const path = selected?.points.length ? selected.points : fallback
      const last = Number.isFinite(p.end)
        ? p.read + (p.end - p.start) - 1
        : Math.max(p.read, path.at(-1)!.frame)
      for (const knot of envelopeSlice(path, p.read, last, p.start - p.read)) points.push(knot)
      if (points.length > 500000)
        throw Error('This edit would generate too much automation. Choose fewer repetitions.')
    }
    result.push({ ...template, points })
  }
  return result
}

function cloneTaken(groups: Map<string, string>, old: string) {
  let fresh = groups.get(old)
  if (!fresh) {
    fresh = id()
    groups.set(old, fresh)
  }
  return fresh
}

export function assemble(current: Song, source: Song, edit: Edit, assets: Project['assets']) {
  const { target, tracks: scope, automation, tempo, markers, picture, linked } = edit
  const { parts, inserted, shift } = layout(current, source, edit)
  if (scope && (tempo || markers || picture))
    throw Error('Choose all tracks to change global timing, picture or markers.')
  const selected = new Set(scope ?? current.tracks.map((t) => t.id))
  const byId = new Map(source.tracks.map((t) => [t.id, t]))
  const trackIds = new Set(current.tracks.map((t) => t.id))
  if (
    (!selected.size && !(current.picture?.length && !scope)) ||
    [...selected].some((key) => !trackIds.has(key))
  )
    throw Error('Choose available tracks to compare.')
  const song: Song = { ...current, ...(tempo ? assemblyMaps(current, source, parts) : {}) }
  const clock = new TempoMap(song.tempo)
  if (
    parts.length *
      (current.markers.length +
        source.markers.length +
        (current.picture?.length ?? 0) +
        (source.picture?.length ?? 0)) >
    16_000_000
  )
    throw Error('Divide this edit list into smaller sections.')
  const maps = parts.map((p) =>
    transferTiming(p.from, song, { basis: 'seconds', offset: p.start - p.read }, true, p.clock, clock),
  )
  const links = new Map<string, string>()
  const takeGroups = parts.map(() => new Map<string, string>())
  // A range can cut across all the passes of a multichannel recording.
  // Keep one stack per surviving piece, shared by its microphones. A
  // pass must appear only once within a stack, even at the two edges.
  const affectedTakes = new Set<string>()
  for (const t of current.tracks) {
    if (!selected.has(t.id)) continue
    for (const c of t.clips)
      if (
        c.kind === 'audio' &&
        c.take &&
        c.start + c.length > target.start &&
        (c.start < target.end || (scope && shift !== 0))
      )
        affectedTakes.add(c.take.group)
  }
  const cueIds = parts.map(() => new Map<string, string>())
  let count = 0,
    visited = 0
  const arrangement: Arrangement = {
    target,
    inserted,
    ...(scope ? { tracks: scope } : {}),
    automation,
    tempo,
    markers,
    picture,
    linked,
  }
  if (!validArrangement(arrangement)) throw Error('Review the selected channels and range.')
  function combineLanes(a: Track, b: Track) {
    if (!automation) return a.automation
    const initial = new Map(targets(a).map((v) => [v.param, v.value]))
    return assembledLanes(a.automation, b.automation, parts, initial)
  }
  song.tracks = current.tracks.map((t) => {
    if (!selected.has(t.id)) return t
    const incoming = byId.get(t.id)
    if (!incoming || incoming.kind !== t.kind)
      throw Error('“' + t.name + '” has no matching channel in the alternate. Select common tracks.')
    if (t.locked || t.frozen)
      throw Error('Unlock or unfreeze “' + t.name + '” first, or choose a different scope.')
    const clips: Clip[] = []
    for (const [i, p] of parts.entries()) {
      if (p.blank) continue
      const track = p.incoming ? incoming : t
      for (const c of track.clips) {
        if (++visited > 8_000_000) throw Error('Choose fewer sections or tracks for this alternate.')
        const limit = c.start + c.length
        const range = sliceOf(p, c.start, limit)
        if (!range) continue
        const full = c.start === range.start && range.end === limit
        const original = !p.incoming && range.start === c.start
        const fresh = p.incoming || !original
        if (p.incoming && ++count > 100000)
          throw Error('This alternate contains too many clips. Choose fewer parts.')
        const regroup = c.kind === 'audio' && c.take && (p.incoming || affectedTakes.has(c.take.group))
        const unchanged = !p.incoming && full && p.start === p.read && !tempo && !regroup
        const placed = full
          ? unchanged
            ? c
            : structuredClone(c)
          : structuredClone(sliceClip(c, range, p.clock, assets, fresh, true))
        if (full && fresh) placed.id = id()
        if (p.incoming) {
          delete placed.group
          if (linked && full) placed.group = cloneTaken(links, c.id)
        }
        if (regroup && placed.kind === 'audio' && placed.take)
          placed.take.group = cloneTaken(takeGroups[i], placed.take.group)
        if (!scope && p.from.adr) cueIds[i].set(c.id, placed.id)
        if (!unchanged) maps[i].clip(placed)
        clips.push(placed)
      }
    }
    return { ...t, clips, automation: combineLanes(t, incoming) }
  })
  if (!scope) {
    if (automation) {
      song.master = { ...current.master, automation: combineLanes(current.master, source.master) }
      if (current.vcas)
        song.vcas = current.vcas.map((group) => {
          const matching = source.vcas?.find((v) => v.id === group.id)
          const values = new Map([['gainDb', group.gainDb]])
          return {
            ...group,
            automation: assembledLanes(group.automation, matching?.automation ?? [], parts, values),
          }
        })
    }
    if (markers) {
      song.markers = arrangeMarkers(current, parts, target, shift)
      const dialogue = current.adr ?? source.adr
      if (dialogue)
        song.adr = assembleDialogue(
          dialogue,
          parts.map((p, i) => ({
            sheet: p.blank ? undefined : p.from.adr,
            start: p.read,
            end: p.read + (p.end - p.start),
            at: p.start,
            ids: cueIds[i],
            copy: p.incoming,
          })),
        )
    }
    if (picture) {
      const used = new Set<string>()
      song.picture = parts.flatMap((p) =>
        (p.blank ? [] : (p.from.picture ?? [])).flatMap((item) => {
          const portion = sliceOf(p, item.start, item.start + item.length)
          if (!portion) return []
          const slice = picturePart(
            item,
            portion.start,
            portion.end,
            portion.start + p.start - p.read,
            p.incoming || used.has(item.id),
          )
          used.add(slice.id)
          return [slice]
        }),
      )
    }
    const moved = (n: number) =>
      n <= target.start ? n : n >= target.end ? n + shift : Math.min(n, inserted.end)
    const start = moved(current.loop.start)
    song.loop = { start, end: Math.max(start + 1, moved(current.loop.end)) }
  }
  if (tempo) {
    // Inactive playlists and performance cells keep their original time in
    // seconds, including hidden note events, while the global map changes.
    const timing = transferTiming(current, song, { basis: 'seconds', offset: 0 })
    const retime = (c: Clip) => {
      const copy = structuredClone(c)
      timing.clip(copy)
      return copy
    }
    for (const t of song.tracks)
      if (t.playlists) t.playlists = t.playlists.map((p) => ({ ...p, clips: p.clips.map(retime) }))
    if (song.liveSets)
      song.liveSets = song.liveSets.map((set) => ({
        ...set,
        scenes: set.scenes.map((scene) => ({
          ...scene,
          cells: scene.cells.map((cell) => ({ ...cell, clips: cell.clips.map(retime) })),
        })),
      }))
  }
  if (!routeSafe(song)) throw Error('The new layout would leave a required connection unresolved.')
  checkJSON(song)
  checkRevision(
    { song, label: 'Arrangement', branch: 'Alternate', time: 0, parent: null, id: 'preview' },
    assets,
  )
  return { song, arrangement, shift, count }
}
