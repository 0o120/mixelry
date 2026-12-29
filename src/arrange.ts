import { loopParts } from './edge-loops'
import { assembleDialogue } from './conform/dialogue'
import { copyClips } from './alternates'
import { current, isDraft } from 'immer'
import {
  RATE,
  type AudioClip,
  type Clip,
  type Project,
  type Range,
  type Song,
  type Track,
  type Lane,
} from './model'
import { clamp, findTrack, id, moveClip, sliceClip, splitAt, update } from './domain'
import { TempoMap } from './engine/time'
import { envelopeSlice, placeEnvelope, rippleEnvelope } from './envelope-edit'
import { rippleChords, sectionMaps } from './section-map'
import { sliceStyle } from './media/video/items'
import type { PictureClip } from './media/video/types'
import { cutHole } from './takes'
import { makeInstrument } from './engine/instruments'

export function cloneTrack(track: Track, name = track.name + ' copy') {
  const copy = structuredClone(track)
  copy.id = id()
  copy.name = name
  copy.clips = copyClips(copy.clips)
  if (copy.frozen) copy.frozen.clips = copyClips(copy.frozen.clips)
  if (copy.playlistId) copy.playlistId = id()
  for (const list of copy.playlists ?? []) {
    list.id = id()
    list.clips = copyClips(list.clips)
  }
  return copy
}
export function createInstrument(type: string, assetId?: string) {
  return makeInstrument(type === 'synth' ? 'dusk' : type, assetId)
}
export function normalize(c: AudioClip, peak: number, target = 0) {
  if (!(peak > 0 && Number.isFinite(peak))) throw Error('Cannot normalize silence.')
  c.gainDb = clamp(target - 20 * Math.log10(peak), -120, 48)
}

export function picturePart(
  item: PictureClip,
  a: number,
  b: number,
  at: number,
  fresh: boolean,
): PictureClip {
  const from = a - item.start,
    to = b - item.start
  const copy = {
    ...item,
    ...sliceStyle(item, from, to, item.length),
    id: fresh ? id() : item.id,
    start: at,
    length: b - a,
  }
  if (item.kind === 'video') copy.offset += from
  return copy
}

function selectTracks(s: Song, ids?: string[]) {
  const result = ids ? s.tracks.filter((t) => ids.includes(t.id)) : [...s.tracks, s.master]
  if (!result.length) throw Error('Choose at least one track.')
  const locked = result.find((t) => t.locked)
  if (locked) throw Error('Unlock or unfreeze ' + locked.name + ' before including this track.')
  return result
}

export function ripple(s: Song, range: Range, insert: boolean, assets: Project['assets'], ids?: string[]) {
  const { start, end } = range
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > 1e12)
    throw Error('Choose a valid time range.')
  const delta = (insert ? 1 : -1) * (end - start)
  const map = new TempoMap(s.tempo)
  const tracks = selectTracks(s, ids)
  const shifted = s.adr && !ids ? new Map<string, string>() : undefined
  if (insert) {
    const selected = tracks.flatMap((t) => t.clips.map((c) => c.id))
    if (selected.length) splitAt(s, selected, start, assets, shifted)
  }
  for (const t of tracks) {
    if (!insert) cutHole(t, range, s, assets, shifted)
    for (const c of t.clips) if (c.start >= (insert ? start : end)) moveClip(c, c.start + delta, map)
    for (const l of t.automation)
      if (l.points.length)
        l.points = rippleEnvelope(isDraft(l.points) ? current(l.points) : l.points, range, insert)
  }
  if (!ids) {
    if (s.adr)
      s.adr = assembleDialogue(s.adr, [
        { sheet: s.adr, start: 0, end: start, at: 0 },
        { sheet: s.adr, start: insert ? start : end, end: Infinity, at: insert ? end : start, ids: shifted },
      ])
    if (s.chords?.length) s.chords = rippleChords(s.chords, range, insert, map)
    const moved = (v: number) => (v < start ? v : Math.max(start, v + delta))
    for (const group of s.vcas ?? [])
      for (const l of group.automation)
        if (l.points.length)
          l.points = rippleEnvelope(isDraft(l.points) ? current(l.points) : l.points, range, insert)
    if (!insert)
      s.markers = s.markers.filter(
        (m) => m.frame < start || m.frame >= end || (m.end !== undefined && m.end > end),
      )
    for (const m of s.markers) {
      if (m.end !== undefined && m.end > start) m.end = moved(m.end)
      m.frame = moved(m.frame)
    }
    s.loop.start = moved(s.loop.start)
    s.loop.end = Math.max(s.loop.start + 1, s.loop.end > start ? moved(s.loop.end) : s.loop.end)
    if (s.picture)
      s.picture = s.picture.flatMap((p) => {
        const last = p.start + p.length
        if (last <= start) return [p]
        const right = insert ? start : end
        if (p.start >= right) return [{ ...p, start: p.start + delta }]
        const parts: PictureClip[] = []
        if (p.start < start) parts.push(picturePart(p, p.start, start, p.start, false))
        if (last > right) parts.push(picturePart(p, right, last, right + delta, !!parts.length))
        return parts
      })
  }
}

export type SectionOptions = {
  duplicate: boolean
  linked: boolean
  markers: boolean
  automation: boolean
  tempo: boolean
  signatures?: boolean
  harmony?: boolean
  picture?: boolean
  tracks?: string[]
}

export function placeSection(
  s: Song,
  range: Range,
  at: number,
  options: SectionOptions,
  assets: Project['assets'],
) {
  const { start, end } = range,
    delta = at - start
  if (
    ![start, end, at].every(Number.isSafeInteger) ||
    delta === 0 ||
    start < 0 ||
    at < 0 ||
    end <= start ||
    end > 1e12 ||
    end + delta > 1e12
  )
    throw Error('Choose a valid section and a different destination.')
  const tracks = selectTracks(s, options.tracks)
  const { old, map, tempo, meters, keys, chords } = sectionMaps(
    s,
    range,
    at,
    options.duplicate,
    options.tempo,
    !!options.signatures,
    !!options.harmony,
  )
  const added: string[] = []
  const selected = new Set(tracks.map((t) => t.id))
  const takes = new Map<string, string>()
  const movedClips = new Map<string, string>(),
    survivors = new Map<string, string>()
  const moveLane = (l: Lane) => {
    if (options.automation && l.points.length) {
      // Slicing is read-only. Repeated visits through the live draft would
      // create a proxy for every knot and allocate a full graph of copies.
      const points = isDraft(l.points) ? current(l.points) : l.points
      l.points = placeEnvelope(points, range, at, options.duplicate)
    }
  }
  for (const t of tracks) {
    // Slice against the current read snapshot. Only the originals being
    // linked need draft access. Avoid wrapping every MIDI note and fade.
    const inputs = isDraft(t.clips) ? current(t.clips) : t.clips
    const copies: Clip[] = []
    for (let index = 0; index < inputs.length; index++) {
      const c = inputs[index]
      if (c.start >= end || c.start + c.length <= start) continue
      const complete = c.start >= start && c.start + c.length <= end
      const sub = sliceClip(
        c,
        { start: Math.max(c.start, start), end: Math.min(c.start + c.length, end) },
        old,
        assets,
        options.duplicate || !complete,
      )
      if (options.linked && options.duplicate && complete) {
        const link = c.group ?? id()
        if (!c.group) t.clips[index].group = link
        sub.group = link
      } else if (options.duplicate || !complete) delete sub.group
      if (sub.kind === 'audio' && sub.take && options.duplicate) {
        const key = sub.take.group
        if (!takes.has(key)) takes.set(key, id())
        sub.take = { ...sub.take, group: takes.get(key)! }
      }
      moveClip(sub, sub.start + delta, map)
      added.push(sub.id)
      if (s.adr) movedClips.set(c.id, sub.id)
      copies.push(sub)
    }
    if (!options.duplicate) cutHole(t, range, s, assets, s.adr ? survivors : undefined)
    t.clips.push(...copies)
    for (const lane of t.automation) moveLane(lane)
  }
  if (!options.tracks) for (const v of s.vcas ?? []) for (const l of v.automation) moveLane(l)
  if (options.markers) {
    if (!options.tracks && s.adr) {
      const sheet = s.adr
      const kept = options.duplicate
        ? [{ sheet, start: 0, end: Infinity, at: 0 }]
        : [
            { sheet, start: 0, end: start, at: 0 },
            { sheet, start: end, end: Infinity, at: end, ids: survivors },
          ]
      s.adr = assembleDialogue(sheet, [
        ...kept,
        { sheet, start, end, at, ids: movedClips, copy: options.duplicate },
      ])
    }
    const inside = s.markers.filter(
      (m) =>
        m.frame >= start &&
        m.frame < end &&
        (!m.end || m.end <= end) &&
        (!m.trackIds || m.trackIds.every((k) => selected.has(k))),
    )
    const transferred = new Set(inside.map((m) => m.id))
    const markers = inside.map((m) => ({
      ...m,
      id: options.duplicate ? id() : m.id,
      frame: m.frame + delta,
      ...(m.end !== undefined ? { end: m.end + delta } : {}),
    }))
    if (!options.duplicate) s.markers = s.markers.filter((m) => !transferred.has(m.id))
    s.markers.push(...markers)
    s.markers.sort((a, b) => a.frame - b.frame)
  }
  if (options.picture && s.picture) {
    s.picture = s.picture.flatMap((p) => {
      const last = p.start + p.length
      if (last <= start || p.start >= end) return [p]
      const a = Math.max(p.start, start),
        b = Math.min(last, end)
      const parts: PictureClip[] = []
      if (options.duplicate) parts.push(p)
      else {
        if (p.start < a) parts.push(picturePart(p, p.start, a, p.start, false))
        if (b < last) parts.push(picturePart(p, b, last, b, !!parts.length))
      }
      parts.push(picturePart(p, a, b, a + delta, !!parts.length))
      return parts
    })
  }
  if (options.tempo) {
    s.tempo = tempo
    const placed = new Set(added)
    // Existing clips keep their absolute starts through the global map
    // replacement. Beat-locked durations still follow the new tempo.
    for (const t of s.tracks) {
      if (t.frozen) throw Error('Unfreeze ' + t.name + ' before replacing the global tempo envelope.')
      for (const list of [t, ...(t.playlists ?? [])])
        for (const c of list.clips) {
          if (c.startTick !== undefined && !placed.has(c.id)) {
            if (t.locked) throw Error('Unlock ' + t.name + ' before changing its musical timing.')
            moveClip(c, c.start, map)
          }
        }
    }
    for (const live of s.liveSets ?? [])
      for (const scene of live.scenes)
        for (const cell of scene.cells)
          for (const c of cell.clips) if (c.startTick !== undefined) moveClip(c, c.start, map)
  }
  if (options.harmony && chords) s.chords = chords
  if (options.signatures) {
    s.meters = meters
    s.keys = keys
  }
  return added
}
function appendClipGain(a: AudioClip, b: AudioClip) {
  const lanes = [...(a.automation ?? []), ...(b.automation ?? [])]
  if (!lanes.length) return
  if (lanes.some((l) => l.param !== 'gainDb' || l.lfo || l.mod || l.disabled))
    throw Error('Use Consolidate for modulated or suspended clip envelopes.')
  function points(c: AudioClip) {
    const selected = c.automation?.find((l) => l.param === 'gainDb')?.points
    return selected?.length ? selected : [{ frame: 0, value: c.gainDb, curve: 0 }]
  }
  const left = envelopeSlice(points(a), 0, a.length)
  const right = envelopeSlice(points(b), 0, b.length, a.length)
  const seamless = Math.abs(left.at(-1)!.value - right[0].value) < 1e-8
  const before = seamless ? left.slice(0, -1) : envelopeSlice(points(a), 0, a.length - 1)
  a.automation = [{ param: 'gainDb', points: [...before, ...right] }]
}
export function mergeSlices(t: Track, ids: string[], assets: Project['assets']) {
  const selected = new Set(ids)
  const parts = t.clips.filter((c) => selected.has(c.id)).sort((a, b) => a.start - b.start)
  if (parts.length < 2) throw Error('Select adjacent slices from a single source.')
  const first = parts[0]
  if (t.locked) throw Error('Unlock the track before joining slices.')
  if (first.kind !== 'audio' || first.warp || first.picture || first.take)
    throw Error(
      'Join matching dry audio slices. Use Consolidate for warped clips, or detach linked picture first.',
    )
  const rate = assets[first.assetId].rate
  const combined: AudioClip = { ...first }
  for (let i = 1; i < parts.length; i++) {
    const b = parts[i]
    if (
      b.kind !== 'audio' ||
      b.take ||
      b.picture ||
      (b.startTick === undefined) !== (first.startTick === undefined) ||
      b.assetId !== first.assetId ||
      b.warp ||
      b.speed !== first.speed ||
      b.reverse !== first.reverse ||
      b.channel !== first.channel ||
      b.channelRight !== first.channelRight ||
      b.gainDb !== first.gainDb ||
      b.muted !== first.muted ||
      b.start !== combined.start + combined.length ||
      b.fadeIn ||
      combined.fadeOut
    )
      throw Error('Only matching, contiguous, unfaded slices can be joined without rendering.')
    const error = first.reverse
      ? combined.offset - b.offset - (b.length * b.speed * rate) / RATE
      : b.offset - combined.offset - (combined.length * first.speed * rate) / RATE
    if (Math.abs(error) > 1e-5) throw Error('The source positions do not meet at the split.')
    if (combined.fadeIn && b.fadeOut && combined.fadeShape !== b.fadeShape)
      throw Error('Use Consolidate to retain different fade shapes.')
    if (b.fadeOut && !combined.fadeIn && b.fadeShape) combined.fadeShape = b.fadeShape
    if (combined.fadeRange || b.fadeRange)
      combined.fadeRange = {
        inStart: combined.fadeRange?.inStart ?? 0,
        inEnd: combined.fadeRange?.inEnd ?? 1,
        outStart: b.fadeRange?.outStart ?? 1,
        outEnd: b.fadeRange?.outEnd ?? 0,
      }
    appendClipGain(combined, b)
    if (b.hits?.length) combined.hits = [...(combined.hits ?? []), ...b.hits.map((f) => f + combined.length)]
    combined.length += b.length
    combined.fadeOut = b.fadeOut
    if (first.reverse) combined.offset = b.offset
    if (combined.lengthTicks !== undefined) combined.lengthTicks += b.lengthTicks ?? 0
  }
  const place = t.clips.findIndex((c) => selected.has(c.id))
  t.clips = t.clips.filter((c) => !selected.has(c.id))
  delete combined.group
  t.clips.splice(place, 0, combined)
  return combined.id
}
export function loopCopies(
  s: Song,
  trackId: string,
  key: string,
  end: number,
  assets: Project['assets'],
  linked = true,
) {
  const t = findTrack(s, trackId),
    c = t?.clips.find((i) => i.id === key)
  if (!t || !c || t.locked) return
  if (c.start + c.length >= end) throw Error('The clip already reaches the requested end.')
  const link = linked ? (c.group ?? id()) : undefined
  const copies = loopParts(c, end, new TempoMap(s.tempo), assets, [], link)
  if (link && copies.some((copy) => copy.group === link)) c.group = link
  for (const copy of copies) t.clips.push(copy)
}
/** A linked copy shares musical content or source properties. Its position,
 * fade boundaries and clip mute remain independent. Trimming detaches it. */
export function reconcileLinks(before: Song, after: Song) {
  const changed = new Map<string, Clip>()
  const detach = new Set<string>()
  for (const track of after.tracks) {
    const prior = findTrack(before, track.id)
    if (track.clips === prior?.clips) continue
    let originals: Map<string, Clip> | undefined
    for (const c of track.clips) {
      if (!c.group) continue
      originals ??= new Map(prior?.clips.map((o) => [o.id, o]))
      const other = originals.get(c.id)
      if (!other || other === c || other.group !== c.group) continue
      if ((c.length !== other.length && c.lengthTicks === undefined) || c.lengthTicks !== other.lengthTicks) {
        detach.add(c.id)
        continue
      }
      if (
        c.gainDb !== other.gainDb ||
        c.name !== other.name ||
        (c.kind === 'midi' &&
          other.kind === 'midi' &&
          (c.notes !== other.notes ||
            c.controllers !== other.controllers ||
            c.patternName !== other.patternName ||
            c.variations !== other.variations)) ||
        (c.kind === 'audio' &&
          other.kind === 'audio' &&
          (c.offset !== other.offset || c.reverse !== other.reverse || c.assetId !== other.assetId))
      )
        changed.set(c.group, c)
    }
  }
  if (!changed.size && !detach.size) return after
  return update(after, (s) => {
    for (const t of s.tracks)
      for (const list of [t, ...(t.playlists ?? [])])
        for (const c of list.clips) {
          if (!c.group) continue
          if (detach.has(c.id)) {
            delete c.group
            continue
          }
          const source = changed.get(c.group)
          if (!source || source.id === c.id) continue
          if (t.locked)
            throw Error('A linked clip is on a locked track. Unlock it or unlink this clip first.')
          c.gainDb = source.gainDb
          c.name = source.name
          if (c.kind === 'midi' && source.kind === 'midi') {
            c.notes = source.notes
            c.controllers = source.controllers
            c.patternName = source.patternName
            c.variations = source.variations
            if (source.midiWindow) c.midiWindow = source.midiWindow
            else delete c.midiWindow
          }
          if (c.kind === 'audio' && source.kind === 'audio') {
            if (c.offset !== source.offset || c.reverse !== source.reverse || c.assetId !== source.assetId)
              delete c.hits
            if (c.assetId !== source.assetId) delete c.stretchSource
            c.offset = source.offset
            c.reverse = source.reverse
            c.assetId = source.assetId
          }
        }
  })
}
