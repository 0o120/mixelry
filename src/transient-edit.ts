import { isDraft, original } from 'immer'
import { checkEditTrack, inStack, stop, takeTracks } from './comp'
import { findClip, id, mapSource, musicalTick, sliceClip } from './domain'
import { TempoMap } from './engine/time'
import { visibleClip } from './folders'
import { placeHits, timingCuts, type Cut, type GuideHit, type HitSettings } from './transient-guide'
import {
  RATE,
  type AudioClip,
  type Clip,
  type Project,
  type Range,
  type Song,
  type Sources,
  type Track,
} from './model'

export type MicLane = { track: Track; clips: AudioClip[]; intervals: Range[]; name: string }
export type TimingKit = { lead: string; lanes: MicLane[]; range: Range }
type Assets = Project['assets']
export function assignedTracks(song: Song, clipId: string) {
  const match = findClip(song, clipId)
  if (match?.clip.kind !== 'audio') throw Error('Choose the first microphone clip.')
  const { track, clip } = match
  const tracks = new Set([track.id])
  if (track.group) for (const t of song.tracks) if (t.group === track.group) tracks.add(t.id)
  if (clip.take) for (const t of takeTracks(song, clip.take.group)) tracks.add(t.id)
  return tracks
}
export function kitRange(song: Song, clipId: string) {
  const match = findClip(song, clipId)
  if (match?.clip.kind !== 'audio') throw Error('Select a recorded audio clip first.')
  const { track, clip } = match
  const bounds = { start: clip.start, end: stop(clip) }
  if (clip.take?.index === 0)
    for (const v of track.clips)
      if (inStack(v, clip.take.group) && !v.muted) {
        bounds.start = Math.min(bounds.start, v.start)
        bounds.end = Math.max(bounds.end, stop(v))
      }
  return bounds
}
export function timingKit(
  song: Song,
  clipId: string,
  selected: readonly string[],
  sources: Sources,
  selection?: Range,
): TimingKit {
  const required = assignedTracks(song, clipId)
  const match = findClip(song, clipId)!
  const lead = match.clip as AudioClip
  if (lead.muted) throw Error('Choose the audible take before changing microphone timing.')
  const range = kitRange(song, clipId)
  if (selection) {
    range.start = Math.max(range.start, selection.start)
    range.end = Math.min(range.end, selection.end)
  }
  if (range.end <= range.start) throw Error('The time selection must overlap the microphone recording.')
  const lanes: MicLane[] = []
  const ids = new Set([...required, ...selected])
  for (const key of ids) {
    const t = song.tracks.find((t) => t.id === key)
    if (!t) throw Error('A selected microphone was removed. Choose tracks again.')
    checkEditTrack(t)
    const clips = t.clips
      .filter(
        (c): c is AudioClip =>
          c.kind === 'audio' && !c.muted && visibleClip(c) && c.start < range.end && stop(c) > range.start,
      )
      .sort((a, b) => a.start - b.start)
    const intervals: Range[] = []
    let covered = range.start
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i],
        next = clips[i + 1],
        previous = clips[i - 1]
      if (c.picture) throw Error('Detach the linked picture on ' + t.name + ' before moving drum hits.')
      const pcm = sources[c.assetId]
      if (!pcm) throw Error('Relink the source for ' + t.name + ' first.')
      const nativeLength = pcm.stream?.frames ?? pcm.channels[0]?.length
      const availableChannels = pcm.stream?.channels ?? pcm.channels.length
      if (
        !nativeLength ||
        (c.channel ?? 0) >= availableChannels ||
        (c.channelRight ?? 0) >= availableChannels ||
        mapSource(c, pcm.rate, 0) < -1e-6 ||
        mapSource(c, pcm.rate, c.length) > nativeLength + Math.max(1, (c.speed * pcm.rate) / RATE) * 0.500001
      )
        throw Error(
          t.name + ' has insufficient native audio. Restore its original source or shorten the interval.',
        )
      if (c.start > covered)
        throw Error(
          t.name +
            ' has a gap at frame ' +
            covered +
            '. Restore the missing handle or choose a smaller interval.',
        )
      if (previous && stop(previous) > c.start) {
        const overlap = stop(previous) - c.start
        if (overlap > previous.fadeOut || overlap > c.fadeIn || (i > 1 && stop(clips[i - 2]) > c.start))
          throw Error(t.name + ' has overlapping layers. Select a single performance first.')
      }
      if (
        lead.take &&
        required.has(key) &&
        (!c.take || c.take.group !== lead.take.group || c.take.index !== lead.take.index)
      )
        throw Error(t.name + ' is missing the corresponding take. Choose the same pass on every microphone.')
      covered = Math.max(covered, stop(c))
      const start = Math.max(range.start, c.start + Math.ceil(c.fadeIn), previous ? stop(previous) : 0)
      const end = Math.min(range.end, stop(c) - Math.ceil(c.fadeOut), next?.start ?? Infinity)
      if (end > start) intervals.push({ start, end })
    }
    if (covered < range.end)
      throw Error(
        t.name +
          ' has no complete source at frame ' +
          covered +
          '. Restore the recording or choose a shorter interval.',
      )
    if (lead.take && required.has(key) && lanes.length) {
      const original = lanes[0].clips
      if (
        original.length !== clips.length ||
        original.some(
          (p, i) =>
            p.start !== clips[i].start ||
            p.length !== clips[i].length ||
            p.fadeIn !== clips[i].fadeIn ||
            p.fadeOut !== clips[i].fadeOut ||
            p.take?.pass !== clips[i].take?.pass,
        )
      )
        throw Error('Align the comp seams on ' + t.name + ' before changing timing.')
    }
    lanes.push({ name: t.name, track: t, clips, intervals })
  }
  return { lead: match.track.id, range, lanes }
}

type Window = Range & { delta: number; fadeIn: number; fadeOut: number }
function windows(cuts: Cut[]) {
  const result: Window[] = []
  let start = 0,
    delta = 0,
    fadeIn = 0
  for (const cut of cuts) {
    result.push({ start, end: cut.end, delta, fadeIn, fadeOut: cut.end - cut.start })
    start = cut.start
    delta = cut.to
    fadeIn = cut.end - cut.start
  }
  result.push({ start, end: Infinity, delta, fadeIn, fadeOut: 0 })
  return result
}
function cutSource(c: AudioClip, all: Window[], map: TempoMap, assets: Assets, curve: HitSettings['curve']) {
  const pieces: AudioClip[] = []
  const windows = all.filter((w) => w.start - w.delta < stop(c) && w.end - w.delta > c.start)
  for (const w of windows) {
    const start = Math.max(c.start, w.start - w.delta)
    const end = Math.min(stop(c), w.end - w.delta)
    if (end <= start) continue
    const enter = start + w.delta === w.start ? w.fadeIn : 0
    const exit = end + w.delta === w.end ? w.fadeOut : 0
    if (windows.length === 1 && !enter && !exit && !w.delta && start === c.start && end === stop(c))
      return [c]
    const slice = (a: number, b: number, fi: number, fo: number) => {
      const part = sliceClip(c, { start: a, end: b }, map, assets, !!pieces.length) as AudioClip
      delete part.group
      if (fi || fo) {
        if (fi) part.fadeIn = fi
        if (fo) part.fadeOut = fo
        if (part.fadeRange) {
          if (fi) Object.assign(part.fadeRange, { inStart: 0, inEnd: 1 })
          if (fo) Object.assign(part.fadeRange, { outStart: 1, outEnd: 0 })
        }
        part.fadeShape = curve
      }
      part.start = a + w.delta
      if (part.startTick !== undefined) {
        part.startTick = musicalTick(map, part.start)
        part.lengthTicks = musicalTick(map, part.start + part.length) - part.startTick
      }
      if (c.take) part.take = { ...c.take, index: 0, ...(c.take.index ? { pass: c.take.index } : {}) }
      pieces.push(part)
    }
    // A clip has a single fade law. Split off the new handle when an
    // original outer fade uses another law, preserving its old phase.
    if (enter && !exit && c.fadeOut && end > stop(c) - c.fadeOut && (c.fadeShape ?? 'linear') !== curve) {
      slice(start, start + enter, enter, 0)
      slice(start + enter, end, 0, 0)
    } else if (
      exit &&
      !enter &&
      c.fadeIn &&
      start < c.start + c.fadeIn &&
      (c.fadeShape ?? 'linear') !== curve
    ) {
      slice(start, end - exit, 0, 0)
      slice(end - exit, end, 0, exit)
    } else slice(start, end, enter, exit)
  }
  return pieces
}
function buildTrack(lane: MicLane, cuts: Cut[], map: TempoMap, assets: Assets, curve: HitSettings['curve']) {
  const all = windows(cuts),
    clips: Clip[] = []
  const changes = new Map(lane.clips.map((c) => [c.id, cutSource(c, all, map, assets, curve)]))
  const superseded = new Set(
    lane.clips.flatMap((c) => (c.take?.index && changes.get(c.id)?.[0] !== c ? [c.take.group] : [])),
  )
  for (const c of lane.track.clips) {
    if (c.kind === 'audio' && c.take?.index === 0 && superseded.has(c.take.group)) continue
    const next = changes.get(c.id)
    if (!next) {
      clips.push(c)
      continue
    }
    if (c.kind === 'audio' && c.take?.index && next[0] !== c) clips.push({ ...c, id: id(), muted: true })
    clips.push(...next)
  }
  return { id: lane.track.id, prior: lane.track.clips, clips }
}
export function planTiming(song: Song, kit: TimingKit, hits: GuideHit[], cfg: HitSettings, assets: Assets) {
  const map = new TempoMap(song.tempo)
  const positions = placeHits(hits, cfg, map)
  if (!positions.some((p) => p.delta))
    throw Error('Select an unprotected hit and set a new position or grid.')
  const cuts = timingCuts(positions, kit.range, cfg, kit.lanes)
  const tracks = kit.lanes.map((lane) => buildTrack(lane, cuts, map, assets, cfg.curve))
  return { positions, cuts, tracks, tempo: song.tempo }
}
export type TimingEdit = ReturnType<typeof planTiming>
export function applyTiming(song: Song, edit: TimingEdit) {
  const current = isDraft(song) ? original(song)! : song
  if (current.tempo !== edit.tempo) throw Error('The tempo map changed. Review the timing guide again.')
  const rows = edit.tracks.map((change) => {
    const t = song.tracks.find((t) => t.id === change.id)
    if (!t || current.tracks.find((v) => v.id === change.id)?.clips !== change.prior)
      throw Error('A microphone clip changed. Review the timing guide again.')
    checkEditTrack(t)
    return { t, change }
  })
  for (const { t, change } of rows) t.clips = change.clips
}
