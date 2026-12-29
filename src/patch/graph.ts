import { targets } from '../automation'
import { id, midiClip, newTrack, routeSafe, routes, songTemplate } from '../domain'
import type { Asset, Instrument, Project, Song, Track } from '../model'
import { MAX_CHANNELS, patchCheck, validName } from './state'

export type Patch = {
  format: 'mixelry.patch'
  version: 1
  root: string
  bundled: boolean
  tracks: Track[]
  assets: Project['assets']
}
export type Connection = {
  from: string
  to: string
  kind: 'Output' | 'Send' | 'Instrument out' | 'Sidechain' | 'Modulation' | 'MIDI input'
}

function dependencies(track: Track) {
  const edges: Connection[] = []
  const link = (to: string, kind: Connection['kind']) => {
    if (to !== 'master' && to !== track.id) edges.push({ from: track.id, to, kind })
  }
  link(track.output, 'Output')
  for (const send of track.sends) link(send.to, 'Send')
  routes(track.instrument, (table) => {
    for (const dest of new Set(Object.values(table))) link(dest, 'Instrument out')
  })
  for (const fx of track.effects) if (fx.sidechain) link(fx.sidechain, 'Sidechain')
  for (const lane of track.automation) if (lane.mod) link(lane.mod.trackId, 'Modulation')
  if (track.midiInput) link(track.midiInput.trackId, 'MIDI input')
  return edges
}

/** Include only the selected instrument's device graph. The receiving
 * master remains the sole external endpoint. Never include source clips. */
export function graph(tracks: Track[], root: string) {
  const byId = new Map(tracks.map((t) => [t.id, t]))
  const first = byId.get(root)
  patchCheck(first?.kind === 'instrument' && first.instrument, 'Choose an instrument track to package.')
  const seen = new Set([root])
  const included = [first],
    edges: Connection[] = []
  for (let i = 0; i < included.length; i++)
    for (const edge of dependencies(included[i])) {
      const t = byId.get(edge.to)
      patchCheck(t, 'Missing ' + edge.kind.toLowerCase() + ' dependency for ' + included[i].name + '.')
      edges.push(edge)
      if (!seen.has(t.id)) {
        patchCheck(included.length < MAX_CHANNELS, 'A patch can include up to 32 linked channels.')
        included.push(t)
        seen.add(t.id)
      }
    }
  let entry = first
  const chain = new Set<string>()
  while (entry.midiInput) {
    patchCheck(!chain.has(entry.id), 'MIDI feedback cycle in the patch input.')
    chain.add(entry.id)
    const upstream = byId.get(entry.midiInput.trackId)
    patchCheck(upstream?.kind === 'instrument', 'The MIDI input needs an instrument channel.')
    entry = upstream
  }
  return { included, edges, entry, root: first }
}

export function samples(tracks: Track[]) {
  const keys = new Set<string>()
  function add(instrument?: Instrument, depth = 0) {
    if (!instrument) return
    patchCheck(depth <= 8, 'Nested instrument layers are too deep.')
    if (instrument.assetId) keys.add(instrument.assetId)
    for (const zone of instrument.zones ?? []) keys.add(zone.assetId)
    for (const layer of instrument.layers ?? []) add(layer, depth + 1)
  }
  for (const t of tracks) {
    add(t.instrument)
    for (const e of t.effects) if (e.assetId) keys.add(e.assetId)
  }
  return [...keys].sort()
}
function strip(t: Track): Track {
  patchCheck(!t.frozen, 'Unfreeze ' + t.name + ' before saving the patch.')
  // Copy only device and mixer state, excluding recording metadata, track
  // notes, classifiers, project groups and written automation points.
  return structuredClone({
    name: t.name,
    id: t.id,
    kind: t.kind,
    color: t.color,
    clips: [],
    instrument: t.instrument,
    effects: t.effects,
    sends: t.sends,
    macros: t.macros,
    midiInput: t.midiInput,
    output: t.output,
    muted: t.muted,
    solo: false,
    soloSafe: t.soloSafe,
    pan: t.pan,
    panMode: t.panMode,
    panLaw: t.panLaw,
    panRight: t.panRight,
    gainDb: t.gainDb,
    trimDb: t.trimDb,
    width: t.width,
    polarity: t.polarity,
    patch: t.patch,
    automation: t.automation
      .filter((l) => l.mod || l.lfo)
      .map((l) => ({
        param: l.param,
        points: [],
        mod: l.mod,
        lfo: l.lfo,
        disabled: l.disabled,
      })),
  })
}
function remap(tracks: Track[], allocate: (kind: string) => string) {
  const keys = new Map(tracks.map((t) => [t.id, allocate('channel')]))
  function trackId(key: string) {
    if (key === 'master') return key
    const id = keys.get(key)
    patchCheck(id, 'An external routing destination is missing.')
    return id
  }
  const copies = tracks.map((source) => {
    const t = strip(source)
    t.id = trackId(source.id)
    t.output = trackId(t.output)
    const names = new Map<string, string>()
    for (const send of t.sends) {
      const was = send.to
      send.to = trackId(was)
      names.set('send:' + was + ':db', 'send:' + send.to + ':db')
    }
    if (t.midiInput) t.midiInput.trackId = trackId(t.midiInput.trackId)
    function layers(inst?: Instrument) {
      if (!inst) return
      if (inst.outputs)
        for (const [pitch, output] of Object.entries(inst.outputs)) inst.outputs[pitch] = trackId(output)
      if (inst.techniques) {
        const prior = inst.techniques.active
        for (const profile of inst.techniques.libraries) {
          const key = allocate('techniques')
          if (prior === profile.id) inst.techniques.active = key
          profile.id = key
        }
      }
      for (const child of inst.layers ?? []) layers(child)
    }
    layers(t.instrument)
    const parallel = new Map<string, string>()
    const parameters = targets(source).map((v) => v.param)
    for (const e of t.effects) {
      const prefix = 'fx:' + e.id + ':'
      e.id = allocate('insert')
      if (e.sidechain) e.sidechain = trackId(e.sidechain)
      if (e.parallel) {
        const key = parallel.get(e.parallel) ?? allocate('parallel')
        parallel.set(e.parallel, key)
        e.parallel = key
      }
      for (const p of parameters)
        if (p.startsWith(prefix)) names.set(p, 'fx:' + e.id + ':' + p.slice(prefix.length))
    }
    for (const m of t.macros ?? []) {
      const key = allocate('macro')
      names.set('macro:' + m.id, 'macro:' + key)
      m.id = key
      for (const k of m.targets) k.param = names.get(k.param) ?? k.param
    }
    for (const lane of t.automation) {
      lane.param = names.get(lane.param) ?? lane.param
      if (lane.mod) lane.mod.trackId = trackId(lane.mod.trackId)
    }
    return t
  })
  return { tracks: copies, keys }
}

export function describePatch(
  song: Song,
  assets: Project['assets'],
  root: string,
  name: string,
  bundled = true,
): Patch {
  patchCheck(validName(name), 'Enter a patch name of up to 96 characters.')
  const source = graph(song.tracks, root)
  let serial = 0
  const saved = remap(source.included, (kind) => kind + '-' + ++serial)
  const current = saved.tracks[0]
  current.patch = { columns: 2, ...current.patch, name: name.trim() }
  const files: Record<string, Asset> = {}
  for (const key of samples(saved.tracks)) {
    const asset = assets[key]
    patchCheck(asset && asset.channels > 0, 'Relink every referenced audio sample before exporting.')
    const terms = song.collection?.find((entry) => entry.assetId === key)?.license
    files[key] =
      terms && !asset.metadata?.mixelryLicense
        ? { ...asset, metadata: { ...asset.metadata, mixelryLicense: terms } }
        : { ...asset }
  }
  return {
    format: 'mixelry.patch',
    version: 1,
    root: current.id,
    bundled,
    tracks: saved.tracks,
    assets: files,
  }
}

/** Always import into new channels. Two imports of one patch cannot share
 * a control, insert or route ID. Media hashes are intentionally reused. */
export function instantiate(patch: Patch, song: Song, start: number) {
  patchCheck(
    Number.isSafeInteger(start) && start >= 0 && start < 1e12,
    'Choose a valid patch insertion point.',
  )
  const remapped = remap(patch.tracks, id)
  const root = remapped.keys.get(patch.root)!
  const info = graph(remapped.tracks, root)
  const used = new Set(song.tracks.map((t) => t.name.toLowerCase()))
  for (const t of remapped.tracks) {
    const label = (t.id === root ? info.root.patch!.name : t.name).trim().slice(0, 120) || 'Patch channel'
    t.name = label
    let i = 1
    while (used.has(t.name.toLowerCase())) t.name = label + ' ' + ++i
    used.add(t.name.toLowerCase())
  }
  const clip = midiClip(song, start, info.root.patch!.name)
  info.entry.clips.push(clip)
  const plan = { ...song, tracks: [...song.tracks, ...remapped.tracks] }
  patchCheck(routeSafe(plan), 'The patch would create a missing route or feedback cycle.')
  return { ...info, tracks: remapped.tracks, clip, plan }
}

/** Optional silent MIDI source. The regular routing engine handles both
 * sequenced notes and live performances through the same generator. */
export function addInput(song: Song, track: string, start: number) {
  const target = song.tracks.find((t) => t.id === track)
  patchCheck(
    target?.kind === 'instrument' && !target.locked && !target.frozen && !target.midiInput,
    'Choose an unlocked instrument without an existing note input.',
  )
  const input = newTrack('instrument', 'Input · ' + target.name.slice(0, 80), song.tracks.length)
  input.muted = true
  input.clips.push(midiClip(song, start, 'Patch input'))
  target.midiInput = { trackId: input.id, transpose: 0, velocity: 1 }
  song.tracks.splice(song.tracks.indexOf(target), 0, input)
}
export function patchSong(patch: Patch) {
  return { ...songTemplate('Patch preview'), tracks: patch.tracks }
}
