import { audioClip, findTrack, id, newTrack, sliceClip } from './domain'
import { TempoMap } from './engine/time'
import { clipFade } from './engine/math'
import { RATE, type Asset, type AudioClip, type Project, type Range, type Song, type Track } from './model'

export type InputRoute = { id: string; channel?: number; channelRight?: number }
export type TakePlan = {
  start: number
  routes: InputRoute[]
  loop?: Range
  punch?: Range
  offset: number
  replace: boolean
}
export function cutHole(
  track: Track,
  range: Range,
  s: Song,
  assets: Project['assets'],
  rightIds?: Map<string, string>,
) {
  const map = new TempoMap(s.tempo)
  track.clips = track.clips.flatMap((c) => {
    const end = c.start + c.length
    if (end <= range.start || c.start >= range.end) return [c]
    const slices = []
    if (c.start < range.start) slices.push(sliceClip(c, { start: c.start, end: range.start }, map, assets))
    if (end > range.end) {
      const after = sliceClip(c, { start: range.end, end }, map, assets, c.start < range.start)
      rightIds?.set(c.id, after.id)
      slices.push(after)
    }
    return slices
  })
}
/** Wrap a single immutable dry take into linked lanes. Preserve all source
 * frames even when manual compensation moves the first sample before zero. */
export function placeTake(s: Song, asset: Asset, plan: TakePlan, assets: Project['assets']) {
  // Reject a stale assignment before touching any track, especially in replace mode.
  for (const { channel, channelRight } of plan.routes) {
    const valid = (n: number) => Number.isInteger(n) && n >= 0 && n < asset.channels
    if (
      (channel !== undefined && !valid(channel)) ||
      (channelRight !== undefined &&
        (channel === undefined || !valid(channelRight) || channelRight === channel))
    )
      throw Error(
        'One of the assigned input channels was unavailable in the recording. Recover the original take before remapping.',
      )
  }
  const placed: AudioClip[] = []
  // One loop capture has one performance identity. The track plus this
  // key identifies a lane set, and the positive index identifies a pass.
  const group = id()
  for (const route of plan.routes) {
    let track = findTrack(s, route.id)
    if (!track || track.kind !== 'audio' || track.locked) {
      track = newTrack('audio', 'Recovered input', s.tracks.length)
      s.tracks.push(track)
    }
    const duration = Math.round((asset.frames * RATE) / asset.rate)
    const list: AudioClip[] = []
    let source = 0,
      position = plan.start - plan.offset
    const loop = plan.loop
    if (loop && loop.end <= loop.start) throw Error('Choose a non-empty loop.')
    if (loop && position >= loop.end)
      position = loop.start + ((position - loop.end) % (loop.end - loop.start))
    while (source < duration) {
      const span = loop ? Math.min(duration - source, loop.end - position) : duration - source
      if (span < 1 || list.length > 10000)
        throw Error('The take would produce too many lanes. Use recovery to place it as a single clip.')
      const start = Math.max(0, position, plan.punch?.start ?? 0)
      const end = Math.min(position + span, plan.punch?.end ?? Infinity)
      if (end > start) {
        const c = audioClip(asset, start)
        c.length = end - start
        c.offset = ((source + start - position) * asset.rate) / RATE
        if (route.channel !== undefined) {
          c.channel = route.channel
          if (route.channelRight !== undefined) c.channelRight = route.channelRight
        }
        if (loop) {
          c.take = { group, index: list.length + 1, rating: 0 }
          c.name += ' · ' + c.take.index
        }
        list.push(c)
      }
      source += span
      if (loop) position = loop.start
    }
    if (!list.length) continue
    if (loop) {
      // Prefer the latest complete pass over a tiny tail after the stop gesture.
      const chosen = list.filter((c) => c.length === loop.end - loop.start).at(-1) ?? list.at(-1)!
      for (const clip of list) clip.muted = clip !== chosen
    }
    if (plan.replace)
      for (const c of list)
        if (!c.muted) cutHole(track, { start: c.start, end: c.start + c.length }, s, assets)
    track.clips.push(...list)
    placed.push(...list.filter((c) => !c.muted))
  }
  if (!placed.length) {
    const track = newTrack('audio', 'Untrimmed take', s.tracks.length)
    const c = audioClip(asset, plan.start)
    c.muted = true
    track.clips.push(c)
    s.tracks.push(track)
    placed.push(c)
  }
  return placed
}

export function passes(t: Track, group: string) {
  return t.clips.filter(
    (c): c is AudioClip => c.kind === 'audio' && c.take?.group === group && c.take.index > 0,
  )
}
export function selectPass(t: Track, clip: AudioClip) {
  if (!clip.take) return
  for (const c of t.clips)
    if (c.kind === 'audio' && c.take?.group === clip.take.group)
      c.muted = clip.take.index === 0 ? c.take.index !== 0 : c.id !== clip.id
}

/** Splitting the active numbered pass creates editable comp pieces.
 * Keep the entire recording in its numbered slot with its own ID and
 * rating. A new comp supersedes a dormant comp in this revision only. */
export function retainPasses(t: Track, originals: ReadonlyMap<string, string>) {
  const groups = new Set<string>()
  const clips: Track['clips'] = []
  for (const c of t.clips) {
    const kept = originals.get(c.id)
    if (!kept) {
      clips.push(c)
      continue
    }
    if (c.kind !== 'audio' || !c.take?.index || c.muted)
      throw Error('This loop take changed before the split could finish.')
    groups.add(c.take.group)
    clips.push({ ...c, id: kept, muted: true }, { ...c, take: { ...c.take, pass: c.take.index, index: 0 } })
  }
  if (groups.size)
    t.clips = clips.filter(
      (c) => !(c.kind === 'audio' && c.muted && c.take?.index === 0 && groups.has(c.take.group)),
    )
}
export function compSelection(
  s: Song,
  t: Track,
  source: AudioClip,
  range: Range,
  fade: number,
  assets: Project['assets'],
) {
  const group = source.take?.group
  if (!group || source.take?.index === 0 || t.locked) throw Error('Choose an unlocked loop take first.')
  const map = new TempoMap(s.tempo)
  const start = Math.max(source.start, range.start),
    end = Math.min(source.start + source.length, range.end)
  if (end <= start) throw Error('The selection must overlap the chosen pass.')
  const audible = t.clips.filter(
    (c): c is AudioClip => c.kind === 'audio' && c.take?.group === group && !c.muted,
  )
  if (!audible.length) throw Error('Choose an active take before comping.')
  function copy(c: AudioClip, a: number, b: number) {
    const piece = sliceClip(c, { start: a, end: b }, map, assets, true) as AudioClip
    const pass = c.take?.index || c.take?.pass
    piece.take = { group: group!, index: 0, rating: c.take?.rating ?? 0, ...(pass ? { pass } : {}) }
    piece.name = 'Comp · ' + c.name.replace(/^Comp · /, '')
    piece.muted = false
    return piece
  }
  const result: AudioClip[] = []
  // A cut can fall exactly between two existing slices. Test continuity
  // on both sides, then borrow the handle inside the replacement range.
  const limit = Math.max(0, Math.min(Math.round(fade), Math.floor((end - start) / 2)))
  function available(edge: number, atStart: boolean) {
    let span = limit,
      before = false,
      after = false
    for (const c of audible) {
      const stop = c.start + c.length
      if (c.start < edge && stop >= edge) {
        before = true
        if (!atStart) span = Math.min(span, edge - c.start)
      }
      if (c.start <= edge && stop > edge) {
        after = true
        if (atStart) span = Math.min(span, stop - edge)
      }
    }
    return before && after ? span : 0
  }
  const left = available(start, true),
    right = available(end, false)
  function side(c: AudioClip, atStart: boolean) {
    const boundary = atStart ? start : end
    const span = atStart ? left : right
    const a = atStart ? c.start : end,
      b = atStart ? start : c.start + c.length
    if (!span) {
      if (a < b) result.push(copy(c, a, b))
      return
    }
    if (!c.fadeIn && !c.fadeOut) {
      const part = copy(c, atStart ? a : a - span, atStart ? b + span : b)
      if (atStart) part.fadeOut = span
      else part.fadeIn = span
      part.fadeShape = 'power'
      result.push(part)
      return
    }
    // Keep an existing curve unchanged outside the selection. For a cut
    // through a previous blend, hold each pass's gain at the boundary
    // and crossfade the blend as one signal. Durations and phase endpoints
    // suffice, including on an older reader.
    if (a < b) result.push(copy(c, a, b))
    const level = clipFade(c, boundary - c.start)
    if (!level) return
    const phase = (2 * Math.asin(Math.min(1, level))) / Math.PI
    const handle = copy(c, atStart ? start : end - span, atStart ? start + span : end)
    handle.fadeIn = handle.fadeOut = span
    handle.fadeShape = 'power'
    handle.fadeRange = atStart
      ? { inStart: phase, inEnd: phase, outStart: 1, outEnd: 0 }
      : { inStart: 0, inEnd: 1, outStart: phase, outEnd: phase }
    result.push(handle)
  }
  for (const item of audible) {
    const stop = item.start + item.length
    if (stop <= start || item.start >= end) {
      result.push(copy(item, item.start, stop))
      continue
    }
    if (item.start <= start) side(item, true)
    if (stop >= end) side(item, false)
  }
  const mid = copy(source, start, end)
  delete mid.fadeRange
  mid.fadeIn = left
  mid.fadeOut = right
  mid.fadeShape = 'power'
  result.push(mid)
  t.clips = t.clips.filter((c) => c.kind !== 'audio' || c.take?.group !== group || c.take.index > 0)
  for (const a of passes(t, group)) a.muted = true
  t.clips.push(...result)
  return mid.id
}
