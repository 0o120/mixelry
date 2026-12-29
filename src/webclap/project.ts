import { audioClip, findClip, id, newTrack, songTemplate } from '../domain'
import { playsNote } from '../engine/controllers'
import { expandMidiRoutes } from '../engine/midi-route'
import { TempoMap } from '../engine/time'
import { RATE, type Asset, type Clip, type PCM, type Song, type Sources, type Track } from '../model'
import { controllerBytes } from '../smf'
import type { Controls, DeviceInfo, Event } from './device'
import type { Rendered } from './run'
import { maxEvents, maxFrames, validateWebClap, type WebClapPrint } from './state'

export type Choice = { clip: Clip; track: Track }
export function sources(song: Song, device: DeviceInfo) {
  return song.tracks.flatMap((track) =>
    track.clips
      .filter((c) => (c.kind === 'midi' ? !!device.notes : !!device.input))
      .map((clip) => ({ track, clip })),
  )
}
export function canMute(song: Song, item: Choice) {
  const { clip, track } = item
  return (
    !clip.muted &&
    !clip.group &&
    !track.locked &&
    !track.frozen &&
    !(clip.kind === 'audio' && clip.take) &&
    !song.adr?.lines.some((l) => l.takes.some((t) => t.clipId === clip.id))
  )
}
export function notes(song: Song, clip: Clip, info: DeviceInfo) {
  const result: Event[] = []
  if (clip.kind !== 'midi') return result
  const part = findClip(expandMidiRoutes(song, 'plain'), clip.id)?.clip
  if (!part || part.kind !== 'midi' || !info.notes) throw Error('Choose an instrument with a note input.')
  const map = new TempoMap(song.tempo)
  const toFrame = (tick: number) =>
    Math.max(0, Math.min(clip.length, map.tickToFrame(clip.startTick + tick) - clip.start))
  if (info.notes === 'midi')
    for (const c of part.controllers) {
      const midi = controllerBytes(c)
      if (midi.length) result.push({ midi, frame: toFrame(c.tick) })
    }
  let serial = 0
  for (const n of part.notes) {
    if (!playsNote(n)) continue
    const start = toFrame(n.tick),
      end = toFrame(n.tick + n.duration)
    if (end <= start) continue
    const pair = { note: ++serial, pitch: n.pitch, channel: (n.channel ?? 0) & 15 }
    result.push(
      { ...pair, frame: start, on: true, velocity: n.velocity / 127 },
      { ...pair, frame: end, on: false, velocity: (n.releaseVelocity ?? 0) / 127 },
    )
    if (result.length > maxEvents) throw Error('Choose a shorter MIDI passage with fewer events.')
  }
  if (!serial) throw Error('Add at least one playable note to this MIDI clip.')
  return result
}
export function checked(info: DeviceInfo, request: Controls, ramp = false) {
  const result: Controls = {}
  for (const [key, value] of Object.entries(request)) {
    const control = info.params.find((p) => p.id === Number(key))
    if (
      !control ||
      control.readonly ||
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < control.min ||
      value > control.max ||
      (control.stepped && !Number.isInteger(value)) ||
      (ramp && !control.automatable)
    )
      throw Error('These settings do not match this plug-in.')
    result[control.id] = value
  }
  return result
}
export function sequence(
  song: Song,
  c: Clip,
  info: DeviceInfo,
  values: Controls,
  targets: Controls,
): Event[] {
  if (!Number.isSafeInteger(c.length) || c.length > maxFrames || c.length <= 0)
    throw Error('Select a clip up to 120 seconds long.')
  const events = notes(song, c, info)
  const params = checked(info, values),
    ends = checked(info, targets, true)
  const keys = Object.keys(ends)
  // Bound total event count while retaining a useful update rate on long clips.
  const resolution = Math.max(64, Math.ceil(c.length / 8192))
  if (keys.length > 8) throw Error('Use up to eight simultaneous parameter ramps.')
  for (const key of keys) {
    const k = Number(key)
    const p = info.params.find((p) => p.id === k)!
    const start = params[k] ?? p.value,
      end = ends[k]
    let previous = start
    for (let i = resolution; i < c.length - 1; i += resolution) {
      const raw = start + (end - start) * (i / (c.length - 1))
      const value = p.stepped ? Math.round(raw) : raw
      if (value !== previous) events.push({ frame: i, param: k, value })
      previous = value
    }
    events.push({ frame: c.length - 1, param: k, value: end })
  }
  if (events.length > maxEvents) throw Error('This clip has too many events. Print a shorter part.')
  const order = (e: Event) => ('param' in e ? 0 : 'midi' in e ? 1 : e.on ? 3 : 2)
  return events.sort((a, b) => a.frame - b.frame || order(a) - order(b))
}
export type Stage = { recipe: WebClapPrint; rendered: Rendered; original?: PCM; item: Choice }
export function audition(stage: Stage) {
  const { rendered, item, original } = stage
  const start = item.clip.start
  const a = songTemplate('Dry'),
    b = songTemplate('WebCLAP'),
    extra: Sources = {}
  const add = (song: Song, pcm: PCM) => {
    const key = 'preview-' + id()
    const t = newTrack('audio', song.name)
    t.clips.push({
      id: id(),
      name: t.name,
      kind: 'audio',
      start,
      length: pcm.channels[0].length,
      assetId: key,
      offset: 0,
      speed: 1,
      fadeIn: 0,
      fadeOut: 0,
      gainDb: 0,
    })
    song.tracks.push(t)
    extra[key] = pcm
  }
  if (original) add(a, original)
  add(b, rendered.pcm)
  let peak = 1
  if (original)
    for (const plane of original.channels)
      for (let i = 0; i < plane.length; i++) peak = Math.max(peak, Math.abs(plane[i]))
  a.master.gainDb = b.master.gainDb = Math.min(-6 - 20 * Math.log10(peak), rendered.gainDb - 6)
  return { a, b, extra, range: { start, end: start + rendered.pcm.channels[0].length } }
}
export function print(
  song: Song,
  stage: Stage,
  asset: Asset,
  mute: boolean,
  format: 'webclap' | 'vstPrint' = 'webclap',
) {
  const { recipe, item, rendered } = stage
  validateWebClap(recipe)
  const found = findClip(song, recipe.source)
  if (
    !found ||
    item.clip.id !== recipe.source ||
    item.clip.length !== found.clip.length ||
    item.clip.start !== found.clip.start ||
    asset.rate !== RATE ||
    asset.frames !== rendered.pcm.channels[0].length ||
    asset.channels !== rendered.pcm.channels.length
  )
    throw Error('The source changed. Prepare the plug-in again.')
  if (mute) {
    if (!canMute(song, found)) throw Error('Keep this source active or unlock it before muting.')
    found.clip.muted = true
  }
  const t = newTrack('audio', recipe.name.slice(0, 80), song.tracks.length)
  t.gainDb = rendered.gainDb
  const clip = audioClip(asset, found.clip.start)
  clip[format] = recipe
  t.clips = [clip]
  song.tracks.push(t)
  return { id: t.id, clip: clip.id }
}
