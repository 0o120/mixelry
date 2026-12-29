import { id, newTrack, routeSafe } from '../domain'
import { instrumentRoutes } from '../history'
import type { Asset, Clip, Instrument, Lane, Project, Song, Track, Vca } from '../model'
import { checkJSON, checkRevision } from '../storage/validate'
import { transferTiming, type Placement } from './timing'

export type Parts = {
  clips: boolean
  processing: boolean
  routing: boolean
  automation: boolean
  balance: boolean
}
export const complete: Parts = {
  clips: true,
  processing: true,
  routing: true,
  automation: true,
  balance: true,
}
export const clipsOnly: Parts = {
  clips: true,
  processing: false,
  routing: false,
  automation: false,
  balance: false,
}
export type Request = {
  parts: Parts
  placement: Placement
  picks: Map<string, string>
  contributors: boolean
  chords?: boolean
}
export type Imported = { source: Track; track: Track; target?: Track; reason: string }
export type ImportPlan = {
  song: Song
  media: Asset[]
  reused: Asset[]
  channels: Imported[]
  notices: string[]
  focus: string
}
type Cause = { id: string; why: string; upstream?: boolean }

function contributors(song: Song) {
  const routes = new Map<string, string[]>()
  for (const t of song.tracks) {
    for (const out of [t.output, ...t.sends.map((s) => s.to), ...instrumentRoutes(t.instrument)]) {
      if (!out || out === song.master.id) continue
      const ids = routes.get(out) ?? []
      ids.push(t.id)
      routes.set(out, ids)
    }
  }
  return routes
}

/** Choose a forward route once even if several selected channels use it.
 * A bus pulled in as a destination must not import unrelated contributors.
 * Explicit bus selections and sidechain detectors may require their inputs. */
function collect(song: Song, request: Request) {
  const byId = new Map(song.tracks.map((t) => [t.id, t]))
  const causes = new Map<string, string>()
  const feeders = contributors(song),
    visited = new Set<string>()
  const jobs: Cause[] = [...request.picks.keys()].map((id) => ({
    id,
    why: 'Selected',
    upstream: request.contributors,
  }))
  const add = (id: string | undefined, why: string, upstream = false) => {
    if (id && id !== song.master.id) jobs.push({ id, why, upstream })
  }
  for (let n = 0; n < jobs.length; n++) {
    const { id, why, upstream } = jobs[n]
    const t = byId.get(id)
    if (!t) throw Error('A required source track is unavailable. Select another revision.')
    const parts = request.picks.has(id) ? request.parts : complete
    if (upstream && parts.routing && !visited.has(id)) {
      visited.add(id)
      for (const v of feeders.get(id) ?? []) add(v, 'Feeds ' + t.name, true)
    }
    if (causes.has(id)) continue
    causes.set(id, why)
    const mods = (lanes?: Lane[]) => {
      for (const lane of lanes ?? []) add(lane.mod?.trackId, 'Controls ' + t.name, true)
    }
    if (parts.routing) {
      add(t.output, 'Output of ' + t.name)
      for (const send of t.sends) add(send.to, 'Send from ' + t.name)
      if (parts.processing)
        for (const out of instrumentRoutes(t.instrument)) add(out, 'Instrument output of ' + t.name)
      add(t.midiInput?.trackId, 'Note input for ' + t.name)
    }
    if (parts.processing) for (const fx of t.effects) add(fx.sidechain, 'Sidechain for ' + t.name, true)
    if (parts.automation) mods(t.automation)
    if (parts.clips)
      for (const list of [t, ...(t.playlists ?? [])]) for (const c of list.clips) mods(c.automation)
    if (t.frozen && Object.values(parts).every(Boolean)) {
      for (const c of t.frozen.clips) mods(c.automation)
      mods(t.frozen.automation)
    }
  }
  return causes
}

function remapKey(key: string, table: Map<string, string>) {
  const old = table.get(key)
  if (old) return old
  const fresh = id()
  table.set(key, fresh)
  return fresh
}

function checkDestinations(t: Track) {
  const check = (param: string) => {
    const valid =
      (!param.startsWith('send:') || t.sends.some((v) => param === 'send:' + v.to + ':db')) &&
      (!param.startsWith('fx:') || t.effects.some((e) => param.startsWith('fx:' + e.id + ':'))) &&
      (!param.startsWith('macro:') || t.macros?.some((m) => param === 'macro:' + m.id)) &&
      (!param.startsWith('instrument:') || t.instrument)
    if (!valid)
      throw Error(
        'Controls on ' +
          t.name +
          ' refer to a different processor or send. Import matching processing, routing and automation together, or keep the destination mix.',
      )
  }
  for (const lane of t.automation) check(lane.param)
  for (const m of t.macros ?? []) for (const target of m.targets) check(target.param)
}

function resolveTargets(current: Song, source: Song, request: Request, notices: Set<string>) {
  const required = collect(source, request)
  const mapping = new Map<string, string>([[source.master.id, current.master.id]])
  const dest = new Map(current.tracks.map((t) => [t.id, t]))
  const reserved = new Set<string>()
  const usedNames = new Set(current.tracks.map((t) => t.name.toLowerCase()))
  const channels: Imported[] = []
  for (const src of source.tracks) {
    const reason = required.get(src.id)
    if (!reason) continue
    const key = request.picks.get(src.id)
    const target = key ? dest.get(key) : undefined
    if (key && (!target || target.kind !== src.kind))
      throw Error('Choose a matching channel type for ' + src.name + '.')
    if (target?.locked || target?.frozen)
      throw Error('Unlock or unfreeze ' + target.name + ' before importing into it.')
    if (target && reserved.has(target.id)) throw Error('Two tracks cannot replace the same destination.')
    const track = target
      ? structuredClone(target)
      : newTrack(src.kind, src.name, current.tracks.length + channels.length)
    if (!target) {
      track.color = src.color
      track.icon = src.icon
      track.notes = src.notes
      if (usedNames.has(track.name.toLowerCase())) {
        let i = 2
        const original = track.name.slice(0, 150)
        while (usedNames.has((original + ' (' + i + ')').toLowerCase())) i++
        track.name = original + ' (' + i + ')'
        notices.add('Duplicate names receive a numbered suffix. Targets are matched by ID.')
      }
      usedNames.add(track.name.toLowerCase())
    }
    mapping.set(src.id, track.id)
    reserved.add(track.id)
    channels.push({ source: src, target, track, reason })
  }
  return { channels, mapping }
}

/** Build and validate an isolated proposal before decoding, changing a route
 * or registering a new asset. All copied IDs belong to the receiving project. */
export function planTransfer(
  current: Song,
  currentAssets: Project['assets'],
  source: Song,
  sourceAssets: Project['assets'],
  request: Request,
): ImportPlan {
  if (!request.picks.size) throw Error('Select at least one track to import.')
  if (!Object.values(request.parts).some(Boolean)) throw Error('Choose at least one track property.')
  const notices = new Set<string>()
  const { channels, mapping } = resolveTargets(current, source, request, notices)
  const resolve = (key: string) => {
    const value = mapping.get(key)
    if (!value)
      throw Error('A required track could not be mapped. Include the referenced routing or automation.')
    return value
  }
  const groupIds = new Map<string, string>(),
    takeGroups = new Map<string, string>(),
    clipGroups = new Map<string, string>(),
    faderGroups = new Map<string, string>()
  const timing = transferTiming(source, current, request.placement)
  if (!timing.same || JSON.stringify(source.meters) !== JSON.stringify(current.meters))
    notices.add(
      'Tempo or meter differs. The receiving tempo and meter stay in place. Tempo-synced effects and generators follow them.',
    )
  const grooves = new Map<string, string>()
  const channelParam = (param: string) => {
    if (!param.startsWith('send:') || !param.endsWith(':db')) return param
    return 'send:' + resolve(param.slice(5, -3)) + ':db'
  }
  const lanes = (items?: Lane[], local = false) => {
    if (!local) timing.lanes(items)
    for (const lane of items ?? []) {
      lane.param = channelParam(lane.param)
      if (lane.mod) lane.mod.trackId = resolve(lane.mod.trackId)
    }
  }
  const movedClips = new Map<string, string>()
  const translate = (clips: Clip[], visible = false) => {
    for (const clip of clips) {
      // A WebCLAP print can recall controls against its dry clip, even
      // when the print arrives before the source channel. Never resolve a
      // missing link against a coincidental ID in the receiving project.
      clip.id = visible ? remapKey(clip.id, movedClips) : id()
      if (clip.kind === 'audio') {
        const recipe = clip.webclap ?? clip.vstPrint
        if (recipe) recipe.source = remapKey(recipe.source, movedClips)
      }
      if (clip.group) clip.group = remapKey(clip.group, clipGroups)
      if (clip.kind === 'audio' && clip.take) clip.take.group = remapKey(clip.take.group, takeGroups)
      if (clip.kind === 'midi') {
        for (const step of clip.noteChain?.steps ?? [])
          if (step.type === 'groove') step.templateId = remapKey(step.templateId, grooves)
      }
      lanes(clip.automation, true)
      timing.clip(clip)
    }
  }
  const vcaMembers = new Set<string>()
  for (const entry of channels) {
    const { target, track: t, source: src } = entry
    const p = request.picks.has(src.id) ? request.parts : complete
    // Clone each clip independently. Linked repetitions can share note and
    // take objects in the original graph. Time conversion must run only once.
    if (p.clips) {
      const sourceClips = src.clips.map((c) => structuredClone(c))
      translate(sourceClips, true)
      if (target && ['audio', 'instrument'].includes(t.kind) && t.clips.length) {
        const saved = { id: t.playlistId ?? id(), name: t.playlistName ?? 'Before import', clips: t.clips }
        t.playlists = [...(t.playlists ?? []), saved]
        notices.add('Each replaced performance is retained on its track as a playlist.')
      }
      t.clips = sourceClips
      if (t.kind === 'audio' || t.kind === 'instrument') {
        t.playlistId = id()
        t.playlistName = src.playlistName ?? src.name
        if (!target && src.playlists)
          t.playlists = src.playlists.map((p) => {
            const clips = p.clips.map((c) => structuredClone(c))
            translate(clips)
            return { id: id(), name: p.name, clips }
          })
      }
    }
    if (p.balance) {
      for (const key of [
        'muted',
        'gainDb',
        'pan',
        'panRight',
        'panLaw',
        'panMode',
        'polarity',
        'trimDb',
        'width',
        'soloSafe',
      ] as const)
        Object.assign(t, { [key]: src[key] })
    }
    if (p.processing) {
      t.effects = structuredClone(src.effects)
      t.macros = structuredClone(src.macros)
      t.instrument = structuredClone(src.instrument)
      t.patch = structuredClone(src.patch)
      for (const fx of t.effects) if (fx.sidechain) fx.sidechain = resolve(fx.sidechain)
      for (const m of t.macros ?? []) for (const k of m.targets) k.param = channelParam(k.param)
      const route = (instrument?: Instrument) => {
        if (!instrument) return
        if (instrument.outputs) {
          if (p.routing)
            for (const [key, v] of Object.entries(instrument.outputs)) instrument.outputs[key] = resolve(v)
          else {
            delete instrument.outputs
            notices.add('Separate instrument outputs are folded into their instrument channel.')
          }
        }
        for (const layer of instrument.layers ?? []) route(layer)
      }
      route(t.instrument)
    } else if (!target && src.kind === 'instrument') {
      notices.add('New MIDI tracks without imported instruments use the default synth.')
    }
    if (p.routing) {
      t.output = resolve(src.output)
      t.sends = src.sends.map((send) => ({ ...send, to: resolve(send.to) }))
      t.midiInput = src.midiInput
        ? { ...structuredClone(src.midiInput), trackId: resolve(src.midiInput.trackId) }
        : undefined
      if (p.balance && !target) vcaMembers.add(src.id)
      if (!target && src.group) t.group = remapKey(src.group, groupIds)
      if (!target && src.faderGroup) t.faderGroup = remapKey(src.faderGroup, faderGroups)
    }
    if (p.automation) {
      t.automation = structuredClone(src.automation)
      lanes(t.automation)
    }
    if (src.frozen && p.clips) {
      if (!target && Object.values(p).every(Boolean)) {
        t.frozen = structuredClone(src.frozen)
        t.frozen.clips = src.frozen.clips.map((c) => structuredClone(c))
        translate(t.frozen.clips)
        lanes(t.frozen.automation)
        t.locked = true
      } else
        notices.add(
          'Partial imports use the frozen audio print. Use a full new track to retain the editable original.',
        )
    }
    if (!target && src.solo) notices.add('Incoming solo switches are ignored to preserve the receiving mix.')
    checkDestinations(t)
  }
  const extraVcas: Vca[] = []
  for (const group of source.vcas ?? []) {
    const members = group.members.filter((key) => vcaMembers.has(key)).map(resolve)
    if (!members.length) continue
    const copy = structuredClone(group)
    copy.id = id()
    copy.members = members
    lanes(copy.automation)
    extraVcas.push(copy)
  }
  const extraGrooves = (source.grooves ?? [])
    .filter((g) => grooves.has(g.id))
    .map((g) => ({ ...structuredClone(g), id: grooves.get(g.id)! }))
  const replacements = new Map(channels.filter((x) => x.target).map((x) => [x.track.id, x.track]))
  const added = channels.filter((x) => !x.target).map((x) => x.track)
  const tracks = current.tracks.map((t) => replacements.get(t.id) ?? t).concat(added)
  const song = { ...current, tracks }
  if (request.chords && source.chords?.length) {
    if (current.chords?.length)
      throw Error('This destination already has a chord lane. Keep it or import into an empty lane.')
    song.chords = source.chords.map((c) => ({ ...c, id: id(), tick: timing.chordTick(c.tick) }))
    notices.add('The imported chord changes will also affect any existing parts set to follow harmony.')
  } else if (
    channels.some((c) =>
      c.source.clips.some(
        (clip) =>
          clip.kind === 'midi' && clip.harmony && clip.harmony.mode !== 'fixed' && !clip.harmony.bypass,
      ),
    )
  ) {
    notices.add(
      'Following MIDI parts use the destination chord lane. With no active chord, the written notes play.',
    )
  }
  if (extraGrooves.length) song.grooves = [...(current.grooves ?? []), ...extraGrooves]
  if (extraVcas.length) song.vcas = [...(current.vcas ?? []), ...extraVcas]
  if (!routeSafe(song))
    throw Error('These destinations would create feedback or a missing connection. Choose a different track.')
  const hashes = new Set<string>()
  checkJSON(
    channels.map((c) => c.track),
    hashes,
  )
  const media: Asset[] = [],
    reused: Asset[] = []
  for (const key of hashes) {
    const asset = sourceAssets[key],
      prior = currentAssets[key]
    if (!asset) continue
    if (prior) {
      if (
        prior.frames !== asset.frames ||
        prior.channels !== asset.channels ||
        prior.rate !== asset.rate ||
        prior.size !== asset.size
      )
        throw Error('Conflicting media metadata for ' + asset.name + '.')
      reused.push(asset)
    } else media.push(asset)
  }
  const assets = { ...currentAssets, ...Object.fromEntries(media.map((a) => [a.id, a])) }
  checkRevision(
    { id: 'staged', parent: null, branch: 'Import', label: 'Import tracks', time: 0, song },
    assets,
  )
  const focus = channels.find((c) => request.picks.has(c.source.id))!.track.id
  return { song, media, reused, channels, notices: [...notices], focus }
}
