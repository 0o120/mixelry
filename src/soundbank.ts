import { audioClip, findTrack, id, midiClip, newTrack } from './domain'
import { drumPads, instrumentPresets, makeInstrument } from './engine/instruments'
import { TempoMap } from './engine/time'
import {
  RATE,
  type AudioClip,
  type Project,
  type Song,
  type Track,
  type Zone,
  type Instrument,
} from './model'
import { validateProject } from './storage/validate'
import { newProject, songTemplate } from './domain'
import { nativeBounds } from './clip'

export function splitDrumOutputs(s: Song, t: Track) {
  const i = t.instrument
  if (i?.type !== 'drums') throw Error('This command is for drum kits.')
  const buses = new Map<string, string>()
  const outputs: Record<string, string> = {}
  for (const pad of drumPads) {
    let key = buses.get(pad.group)
    if (!key) {
      const found = i.outputs?.[String(pad.pitch)]
      if (found && findTrack(s, found)?.kind === 'bus') key = found
      else {
        const b = newTrack('bus', t.name + ' · ' + pad.group, s.tracks.length)
        b.folder = t.name
        b.output = t.output
        s.tracks.push(b)
        key = b.id
      }
      buses.set(pad.group, key)
    }
    outputs[pad.pitch] = key
  }
  i.outputs = outputs
}
export function makeSampler(
  s: Song,
  clip: AudioClip,
  originals: Project['assets'],
  count: number,
  cuts?: number[],
) {
  if (clip.reverse || clip.warp || Math.abs(clip.speed - 1) > 1e-9)
    throw Error('Bounce the edited audio before slicing it to pads.')
  const source = originals[clip.assetId],
    { start, end } = nativeBounds(clip, source)
  if (end - start < count || count < 1 || count > 64 || !Number.isInteger(count))
    throw Error('Choose between 1 and 64 non-empty slices.')
  const positions = cuts
    ? [start, ...cuts.filter((f) => f > start && f < end).slice(0, 63), end]
    : Array.from({ length: count + 1 }, (_, i) => Math.round(start + ((end - start) * i) / count))
  const t = newTrack('instrument', clip.name + ' pads', s.tracks.length)
  const inst = makeInstrument('sampler')
  inst.params.gainDb = 0
  inst.params.attack = 0.0001
  inst.params.release = 0.005
  inst.zones = []
  const map = new TempoMap(s.tempo),
    trigger = midiClip(s, clip.start, clip.name + ' slices')
  trigger.length = clip.length
  trigger.lengthTicks = map.frameToTick(clip.start + clip.length) - trigger.startTick
  for (let i = 1; i < positions.length; i++) {
    const a = positions[i - 1],
      b = positions[i],
      root = 35 + i
    if (!Number.isInteger(a) || !Number.isInteger(b) || b <= a)
      throw Error('Slice points must be increasing whole source frames.')
    const tick = map.frameToTick(clip.start + ((a - start) * RATE) / source.rate) - trigger.startTick
    const last = map.frameToTick(clip.start + ((b - start) * RATE) / source.rate) - trigger.startTick
    inst.zones.push({
      assetId: clip.assetId,
      offset: a,
      end: b,
      low: root,
      high: root,
      root,
      ...(clip.channel !== undefined ? { channel: clip.channel, channelRight: clip.channelRight } : {}),
    })
    trigger.notes.push({ id: id(), pitch: root, tick, duration: last - tick, velocity: 127 })
  }
  t.instrument = inst
  t.clips.push(trigger)
  s.tracks.push(t)
  clip.muted = true
  return t
}
export function setSample(z: Zone, assetId: string) {
  z.assetId = assetId
  delete z.offset
  delete z.end
  delete z.loopStart
  delete z.loopEnd
  delete z.channel
  delete z.channelRight
}
export function cleanPreset(instrument: Instrument): Instrument {
  const { outputs: _outputs, layers, ...rest } = instrument
  return { ...rest, ...(layers ? { layers: layers.map(cleanPreset) } : {}) }
}
export function knownPreset(value: unknown, assets: Project['assets']): value is Instrument {
  try {
    if (!value || typeof value !== 'object') return false
    const s = songTemplate()
    const t = newTrack('instrument', 'Check')
    t.instrument = value as Instrument
    s.tracks.push(t)
    const p = newProject(s)
    p.assets = assets
    validateProject(p)
    return true
  } catch {
    return false
  }
}
export const previewClip = (asset: Project['assets'][string]) => audioClip(asset)
export const presets = instrumentPresets
