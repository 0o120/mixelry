import { linkedExtent, sliceStyle } from './media/video/items'
import { removeSpatialTrack } from './spatial/model'
import { visibleClip } from './folders'
import { produce } from 'immer'
import { sliceMidiWindow } from './midi-window'
import { pluginVersion } from './processor-state'
import { MeterMap, TempoMap } from './engine/time'
import { effectSpecs } from './engine/effects'
import { sliceFades } from './engine/math'
import { envelopeSlice } from './envelope-edit'
import { validateMidiRoutes } from './engine/midi-route'
import type { Instrument } from './model'
import {
  PPQ,
  RATE,
  type Asset,
  type AudioClip,
  type Clip,
  type Effect,
  type MidiClip,
  type Project,
  type Revision,
  type Song,
  type Track,
  type Range,
  type Lane,
} from './model'

export const id = () => crypto.randomUUID()
export const palette = [
  '#79d6ce',
  '#b6a0fc',
  '#f5b579',
  '#83b6f9',
  '#ec8eac',
  '#bad67b',
  '#98bbe0',
  '#e5a0ed',
  '#e3cd7a',
  '#88d9a3',
]
export const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))
export const baseName = (file: string) => file.replace(/\.[^.]+$/, '') || file
export const cleanName = (name: string) =>
  Array.from(name, (c) => (c.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(c) ? '_' : c))
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120) || 'Untitled'
export function newTrack(kind: Track['kind'], name: string, index = 0): Track {
  const track: Track = {
    id: kind === 'master' ? 'master' : id(),
    name,
    kind,
    color: kind === 'master' ? '#c0f376' : palette[index % palette.length],
    clips: [],
    effects: [],
    sends: [],
    automation: [],
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    output: 'master',
  }
  if (kind === 'instrument')
    track.instrument = { type: 'synth', params: { wave: 3, attack: 0.008, release: 0.16 } }
  if (kind === 'return') track.soloSafe = true
  return track
}
export function songTemplate(name = 'Untitled session'): Song {
  return {
    name,
    rate: RATE,
    tempo: [{ tick: 0, bpm: 120 }],
    meters: [{ tick: 0, beats: 4, unit: 4 }],
    markers: [],
    tracks: [],
    master: newTrack('master', 'Master'),
    loop: { start: 0, end: RATE * 8 },
    loopEnabled: false,
    notes: '',
  }
}
export function newProject(song = songTemplate()): Project {
  const root: Revision = {
    id: id(),
    parent: null,
    label: 'New project',
    branch: 'Main',
    time: Date.now(),
    song,
  }
  return { schema: 1, id: id(), head: root.id, revisions: [root], assets: {} }
}
export function head(p: Project) {
  for (let i = p.revisions.length - 1; i >= 0; i--) if (p.revisions[i].id === p.head) return p.revisions[i]
  throw Error('The active revision is missing.')
}
export function commit(
  p: Project,
  song: Song,
  label: string,
  version: Partial<Pick<Revision, 'branch' | 'snapshot' | 'note' | 'tags' | 'arrangement'>> = {},
  assets = p.assets,
): Project {
  const parent = head(p)
  const rev: Revision = {
    id: id(),
    parent: p.head,
    label,
    time: Date.now(),
    song,
    branch: parent.branch,
    ...version,
  }
  return { ...p, head: rev.id, revisions: [...p.revisions, rev], assets }
}
export function difference(a: Song, b: Song): string[] {
  const out: string[] = []
  const eq = (x: unknown, y: unknown) => x === y || JSON.stringify(x) === JSON.stringify(y)
  for (const t of [...a.tracks, a.master]) {
    const next = findTrack(b, t.id)
    if (!next) {
      out.push('Removed ' + t.name)
      continue
    }
    const fields: string[] = []
    if (next.name !== t.name) fields.push('renamed to ' + next.name)
    if (next.gainDb !== t.gainDb) fields.push(t.gainDb + ' → ' + next.gainDb + ' dB')
    if (next.pan !== t.pan) fields.push('pan ' + Math.round(next.pan * 100))
    if (next.muted !== t.muted) fields.push(next.muted ? 'muted' : 'unmuted')
    if (next.solo !== t.solo) fields.push(next.solo ? 'solo' : 'solo off')
    for (const prop of [
      'clips',
      'playlists',
      'playlistName',
      'effects',
      'automation',
      'instrument',
      'midiInput',
      'macros',
      'frozen',
      'sends',
      'output',
      'trimDb',
      'polarity',
      'width',
      'panLaw',
      'panMode',
      'panRight',
      'notes',
      'folder',
      'color',
      'group',
      'faderGroup',
      'locked',
      'hidden',
    ] as const)
      if (!eq(t[prop], next[prop])) fields.push(prop)
    if (fields.length) out.push(t.name + ' · ' + fields.join(', '))
  }
  for (const t of b.tracks) if (!findTrack(a, t.id)) out.push('Added ' + t.name)
  for (const prop of [
    'tempo',
    'meters',
    'markers',
    'keys',
    'vcas',
    'cue',
    'liveSets',
    'picture',
    'name',
    'notes',
    'loop',
    'loopEnabled',
    'references',
    'collection',
    'clickSettings',
    'loopFade',
    'collapsedFolders',
  ] as const)
    if (!eq(a[prop], b[prop])) out.push('Changed ' + prop)
  return out
}
export function findTrack(s: Song, track: string): Track | undefined {
  return track === 'master' ? s.master : s.tracks.find((t) => t.id === track)
}
export function findClip(s: Song, clip: string) {
  for (const t of s.tracks) {
    const c = t.clips.find((c) => c.id === clip)
    if (c) return { clip: c, track: t }
  }
}
export function clipSelection(s: Song, selection: readonly string[]) {
  const result: { track: Track; clip: Clip }[] = []
  if (!selection.length) return result
  if (selection.length === 1) {
    const one = findClip(s, selection[0])
    if (one) result.push(one)
    return result
  }
  const needed = new Set(selection)
  const found = new Map<string, { track: Track; clip: Clip }>()
  for (const track of s.tracks) {
    for (const clip of track.clips) if (needed.has(clip.id)) found.set(clip.id, { clip, track })
    if (found.size === needed.size) break
  }
  for (const id of needed) {
    const item = found.get(id)
    if (item) result.push(item)
  }
  return result
}
export function extent(s: Song) {
  let end = 0
  for (const p of s.picture ?? []) end = Math.max(end, p.start + p.length + Math.max(0, p.sync))
  for (const t of s.tracks)
    for (const c of t.clips) end = Math.max(end, c.start + (c.kind === 'audio' ? linkedExtent(c) : c.length))
  return end
}
export function audioClip(asset: Asset, start = 0): AudioClip {
  return {
    id: id(),
    kind: 'audio',
    name: baseName(asset.name),
    assetId: asset.id,
    start: Math.round(start),
    offset: 0,
    speed: 1,
    length: Math.max(1, Math.round((asset.frames * RATE) / asset.rate)),
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
  }
}
export function midiClip(s: Song, start: number, name: string, bars = 2): MidiClip {
  const map = new TempoMap(s.tempo),
    meter = new MeterMap(s.meters)
  const startTick = map.frameToTick(start)
  const { bar } = meter.position(startTick)
  const lengthTicks = meter.tickAt(bar + bars) - meter.tickAt(bar)
  return {
    id: id(),
    kind: 'midi',
    name,
    start,
    length: map.tickToFrame(startTick + lengthTicks) - start,
    notes: [],
    controllers: [],
    startTick,
    lengthTicks,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
  }
}
export function fx(type: string): Effect {
  const spec = effectSpecs[type]
  if (!spec || !Object.hasOwn(effectSpecs, type)) throw Error('Unknown built-in effect')
  const stateVersion = pluginVersion(type)
  return {
    id: id(),
    type,
    enabled: true,
    ...(stateVersion === undefined ? {} : { stateVersion }),
    wet: spec.wet,
    params: Object.fromEntries(Object.entries(spec.params).map(([key, info]) => [key, info.default])),
  }
}
export function lane(t: Track, param: string): Lane {
  let env = t.automation.find((a) => a.param === param)
  if (!env) {
    env = { param, points: [] }
    t.automation.push(env)
  }
  return env
}
export function thaw(t: Track) {
  if (!t.frozen) return
  const orig = t.frozen
  t.kind = orig.kind
  t.clips = orig.clips
  t.effects = orig.effects
  t.automation = [
    ...orig.automation,
    ...t.automation.filter(
      (l) => !l.param.startsWith('fx:') && !l.param.startsWith('instrument:') && l.param !== 'trimDb',
    ),
  ]
  t.instrument = orig.instrument
  t.trimDb = orig.trimDb
  t.polarity = orig.polarity
  delete t.frozen
  t.locked = false
}
export function rescaleClipAutomation(c: Clip, length: number) {
  if (c.kind === 'audio' && c.picture && length !== c.length) {
    const ratio = length / c.length
    const style = { ...c.picture }
    if (style.durationOffset !== undefined) style.durationOffset = Math.round(style.durationOffset * ratio)
    if (style.keys)
      style.keys = [
        ...new Map(
          style.keys.map((k) => {
            const frame = Math.round(k.frame * ratio)
            return [frame, { ...k, frame }] as const
          }),
        ).values(),
      ]
    style.fadeIn = Math.round(style.fadeIn * ratio)
    style.fadeOut = Math.round(style.fadeOut * ratio)
    c.picture = style
  }
  if (c.kind === 'audio' && c.hits && length !== c.length)
    c.hits = c.hits.map((t) => Math.min(length - 1, Math.round((t * length) / c.length)))
  if (!c.automation || length === c.length) return
  c.automation = c.automation.map((l) => ({
    ...l,
    points: l.points.map((p) => ({ ...p, frame: Math.round((p.frame * length) / c.length) })),
  }))
}
export function retime(s: Song) {
  const map = new TempoMap(s.tempo)
  function align(c: Clip) {
    if (c.startTick === undefined) return
    c.start = map.tickToFrame(c.startTick)
    if (c.lengthTicks === undefined) return
    const length = Math.max(1, map.tickToFrame(c.startTick + c.lengthTicks) - c.start)
    if (c.kind === 'audio') {
      c.speed *= c.length / length
      if (c.warp) for (const p of c.warp) p.frame *= length / c.length
    }
    rescaleClipAutomation(c, length)
    c.length = length
  }
  for (const t of s.tracks) {
    if (t.frozen) thaw(t)
    t.clips.forEach(align)
    for (const p of t.playlists ?? []) p.clips.forEach(align)
  }
  for (const set of s.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) cell.clips.forEach(align)
}
export function musicalTick(map: TempoMap, frame: number) {
  const tick = map.frameToTick(frame)
  const whole = Math.round(tick)
  return map.tickToFrame(whole) === frame ? whole : tick
}
export function moveClip(c: Clip, start: number, map: TempoMap, exactTick?: number) {
  c.start = Math.max(0, Math.round(start))
  if (c.startTick === undefined) return
  c.startTick = exactTick ?? musicalTick(map, c.start)
  if (c.lengthTicks === undefined) return
  const end = map.tickToFrame(c.startTick + c.lengthTicks)
  const length = Math.max(1, end - c.start)
  if (c.kind === 'audio') {
    c.speed *= c.length / length
    if (c.warp) for (const p of c.warp) p.frame *= length / c.length
  }
  rescaleClipAutomation(c, length)
  c.length = length
}
export function mapSource(c: AudioClip, rate: number, frame: number): number {
  const points = c.warp
  if (points && points.length >= 2) {
    let i = 1
    while (i < points.length - 1 && points[i].frame < frame) i++
    const a = points[i - 1],
      b = points[i]
    return a.source + ((frame - a.frame) * (b.source - a.source)) / (b.frame - a.frame)
  }
  return c.offset + (frame * c.speed * rate) / RATE
}
export function sourceFrame(c: AudioClip, rate: number, frame: number) {
  return mapSource(c, rate, c.reverse ? c.length - 1 - frame : frame)
}
export function sliceClip(
  c: Clip,
  range: Range,
  map: TempoMap,
  assets: Project['assets'],
  fresh = false,
  retainMIDI?: boolean,
): Clip {
  const start = Math.round(range.start),
    length = Math.round(range.end) - start
  if (length < 1 || start < 0) throw Error('A clip must span at least one frame.')
  const from = start - c.start,
    to = from + length
  const fades = sliceFades(c, from, length)
  if (!fades.fadeRange && !c.fadeRange) delete fades.fadeRange
  const automation = c.automation?.map((l) => {
    const points = envelopeSlice(l.points, from, to, -from)
    if (!l.lfo || !from) return { ...l, points }
    const phase = (l.lfo.phase ?? 0) + (map.frameToTick(start) - map.frameToTick(c.start)) / l.lfo.periodTicks
    return { ...l, points, lfo: { ...l.lfo, phase: phase - Math.floor(phase) } }
  })
  const base = { ...fades, id: fresh ? id() : c.id, start, length, ...(automation ? { automation } : {}) }
  const startTick = start === c.start && c.startTick !== undefined ? c.startTick : musicalTick(map, start)
  const lengthTicks =
    to === c.length && c.lengthTicks !== undefined && c.startTick !== undefined
      ? c.startTick + c.lengthTicks - startTick
      : musicalTick(map, start + length) - startTick
  if (c.kind === 'midi') {
    const result = sliceMidiWindow(
      c,
      { ...c, ...base, startTick, lengthTicks },
      map,
      retainMIDI ?? !!c.midiWindow,
    )
    if (from || to !== c.length) delete result.group
    return result
  }
  const asset = assets[c.assetId]
  const lo = c.reverse ? c.length - to : from
  const offset = mapSource(c, asset.rate, lo)
  const limit = mapSource(c, asset.rate, lo + length)
  if (offset < -1e-6 || limit > asset.frames + Math.max(1, (c.speed * asset.rate) / RATE) * 0.500001)
    throw Error('Trim exceeds the original audio.')
  const result: AudioClip = { ...c, ...base, offset: Math.max(0, offset) }
  if (from || to !== c.length) delete result.group
  if (c.hits) result.hits = c.hits.filter((t) => t >= from && t < to).map((t) => t - from)
  if (c.picture && from >= 0 && to <= c.length) result.picture = sliceStyle(c.picture, from, to, c.length)
  if (c.startTick !== undefined) Object.assign(result, { startTick, lengthTicks })
  if (c.warp)
    result.warp = [
      { frame: 0, source: result.offset },
      ...c.warp
        .filter((p) => p.frame > lo && p.frame < lo + length)
        .map((p) => ({ frame: p.frame - lo, source: p.source })),
      { frame: length, source: limit },
    ]
  return result
}
export function splitAt(
  s: Song,
  selected: string[],
  frame: number,
  assets: Project['assets'],
  descendants?: Map<string, string>,
) {
  const map = new TempoMap(s.tempo)
  const after: string[] = []
  const ids = new Set(selected)
  for (const t of s.tracks) {
    if (t.locked) continue
    const splits: Clip[] = []
    for (const c of t.clips) {
      const end = c.start + c.length
      if ((!ids.size || ids.has(c.id)) && frame > c.start && frame < end) {
        const a = sliceClip(c, { start: c.start, end: frame }, map, assets, false, true)
        const right = descendants?.get(c.id)
        const b = sliceClip(c, { start: frame, end }, map, assets, !right, true)
        if (right) b.id = right
        else descendants?.set(c.id, b.id)
        after.push(b.id)
        splits.push(a, b)
      } else splits.push(c)
    }
    if (splits.length !== t.clips.length) t.clips = splits
  }
  return after
}
export function slip(c: AudioClip, delta: number, asset: Asset) {
  const last = mapSource(c, asset.rate, c.length)
  const d = clamp(delta, -c.offset, Math.max(0, asset.frames - last))
  if (c.warp && d) delete c.hits
  else if (c.hits)
    c.hits = c.hits
      .map((t) => Math.round(t - ((d * RATE) / (c.speed * asset.rate)) * (c.reverse ? -1 : 1)))
      .filter((t) => t >= 0 && t < c.length)
  c.offset += d
  if (c.warp) for (const point of c.warp) point.source += d
}
export function reverseClip(c: AudioClip) {
  c.reverse = !c.reverse
  if (c.hits)
    c.hits = c.hits
      .map((f) => c.length - 1 - f)
      .filter((f) => f >= 0)
      .reverse()
}
export function crossfade(t: Track, selected: string[]) {
  const ids = new Set(selected)
  const sorted = t.clips.filter(visibleClip).sort((a, b) => a.start - b.start)
  let hits = 0
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i]
    if (ids.size && !ids.has(a.id) && !ids.has(b.id)) continue
    const overlap = a.start + a.length - b.start
    if (overlap <= 0 || overlap > b.length) continue
    a.fadeOut = b.fadeIn = overlap
    delete a.fadeRange
    delete b.fadeRange
    a.fadeShape = b.fadeShape = 'power'
    hits++
  }
  return hits
}
export function routes(inst: Instrument | undefined, cb: (p: Record<string, string>) => void) {
  if (!inst) return
  if (inst.outputs) cb(inst.outputs)
  for (const layer of inst.layers ?? []) routes(layer, cb)
}
export function routeSafe(s: Song) {
  try {
    validateMidiRoutes(s)
  } catch {
    return false
  }
  const all = [...s.tracks, s.master],
    out = new Map(all.map((t) => [t.id, [] as string[]]))
  for (const t of all) {
    if (t.kind !== 'master') out.get(t.id)!.push(t.output)
    routes(t.instrument, (table) => out.get(t.id)!.push(...Object.values(table)))
    for (const send of t.sends) out.get(t.id)!.push(send.to)
    for (const e of t.effects)
      if (e.sidechain) {
        const source = out.get(e.sidechain)
        if (!source) return false
        source.push(t.id)
      }
    for (const a of t.automation)
      if (a.mod?.source === 'follower') {
        const source = out.get(a.mod.trackId)
        if (!source) return false
        source.push(t.id)
      }
  }
  const incoming = new Map(all.map((t) => [t.id, 0]))
  for (const targets of out.values())
    for (const to of targets) {
      if (!incoming.has(to)) return false
      incoming.set(to, incoming.get(to)! + 1)
    }
  const ready = all.filter((t) => !incoming.get(t.id)).map((t) => t.id)
  for (const id of ready)
    for (const to of out.get(id)!) {
      const count = incoming.get(to)! - 1
      incoming.set(to, count)
      if (!count) ready.push(to)
    }
  return ready.length === all.length
}
export function removeTrack(s: Song, trackId: string) {
  if (trackId === 'master') return
  s.tracks = s.tracks.filter((t) => t.id !== trackId)
  for (const t of [...s.tracks, s.master]) {
    if (t.midiInput?.trackId === trackId) delete t.midiInput
    if (t.output === trackId) t.output = 'master'
    routes(t.instrument, (table) => {
      for (const [key, dest] of Object.entries(table)) if (dest === trackId) delete table[key]
    })
    t.sends = t.sends.filter((v) => v.to !== trackId)
    for (const e of t.effects) if (e.sidechain === trackId) delete e.sidechain
    for (const a of t.automation) if (a.mod?.trackId === trackId) delete a.mod
    t.automation = t.automation.filter((a) => !a.param.startsWith('send:' + trackId + ':'))
    for (const macro of t.macros ?? [])
      macro.targets = macro.targets.filter((x) => !x.param.startsWith('send:' + trackId + ':'))
  }
  for (const marker of s.markers)
    if (marker.trackIds?.includes(trackId)) {
      marker.trackIds = marker.trackIds.filter((key) => key !== trackId)
      if (!marker.trackIds.length) delete marker.trackIds
    }
  if (s.cue) delete s.cue.tracks[trackId]
  if (s.cueB) delete s.cueB.tracks[trackId]
  removeSpatialTrack(s, trackId)
  for (const v of s.vcas ?? []) v.members = v.members.filter((key) => key !== trackId)
  for (const set of s.liveSets ?? [])
    for (const scene of set.scenes) scene.cells = scene.cells.filter((c) => c.trackId !== trackId)
}
export function update(s: Song, fn: (song: Song) => void): Song {
  return produce(s, (draft) => {
    fn(draft)
  })
}
export function snap(frame: number, map: TempoMap, step: number) {
  return Math.max(
    0,
    step > 0 ? map.tickToFrame(Math.round(map.frameToTick(frame) / step) * step) : Math.round(frame),
  )
}
export const snaps = [
  [0, 'Off'],
  [PPQ * 4, 'Whole'],
  [PPQ * 2, '1/2'],
  [PPQ, '1/4'],
  [PPQ / 2, '1/8'],
  [PPQ / 3, '1/8T'],
  [PPQ / 4, '1/16'],
  [PPQ / 6, '1/16T'],
  [PPQ / 8, '1/32'],
  [PPQ / 16, '1/64'],
] as const
export function clock(frame: number) {
  const ms = Math.floor((1000 * Math.max(0, frame)) / RATE)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (ms >= 3600000 ? pad(Math.floor(ms / 3600000)) + ':' : '') +
    pad(Math.floor(ms / 60000) % 60) +
    ':' +
    pad(Math.floor(ms / 1000) % 60) +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}
export function bbt(frame: number, map: TempoMap, meter: MeterMap) {
  const p = meter.position(Math.round(map.frameToTick(Math.max(0, frame))))
  return (
    String(p.bar).padStart(3, '0') +
    '.' +
    String(p.beat).padStart(2, '0') +
    '.' +
    String(Math.round(p.tick)).padStart(3, '0')
  )
}
export function frameRateText(rate: number) {
  return (rate / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' kHz'
}
