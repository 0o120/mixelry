import type { Instrument, Song, Track } from '../model'
import { runtimeState } from '../processor-state'
import { automatedTail } from './effects'
import { hasOneShot, releaseSeconds } from './voices'
import type { SourceMap } from './pages'
import { expandMidiRoutes, validateMidiRoutes } from './midi-route'
import { TempoMap } from './time'

export type Route = { track: Track; audible: boolean; trigger: boolean; allowed?: Set<string> }

export function instrumentOutputs(instrument?: Instrument, depth = 0): string[] {
  if (depth > 8) throw new Error('Instrument layers exceed the supported depth')
  const ids = Object.values(instrument?.outputs ?? {})
  for (const layer of instrument?.layers ?? []) ids.push(...instrumentOutputs(layer, depth + 1))
  return ids
}

function mark(root: string, graph: Map<string, Set<string>>, marked: Set<string>) {
  const pending = [root]
  while (pending.length) {
    const key = pending.pop()!
    if (marked.has(key)) continue
    marked.add(key)
    for (const next of graph.get(key) ?? []) pending.push(next)
  }
}

/** Mix graph edges run from a source to a consumer. Sidechains contribute
 * ordering dependencies without leaking their audio into a soloed mix.
 */
export function routing(song: Song): Route[] {
  validateMidiRoutes(song)
  const tracks = [...song.tracks, song.master]
  const byId = new Map(tracks.map((t) => [t.id, t]))
  if (byId.size !== tracks.length) throw new Error('Routing needs unique track IDs')
  const downstream = new Map<string, Set<string>>()
  const upstream = new Map<string, Set<string>>()
  const dependencies = new Map<string, Set<string>>()
  const outputs = new Map<string, Set<string>>()
  const triggers = new Set<string>()
  for (const track of tracks) {
    downstream.set(track.id, new Set())
    upstream.set(track.id, new Set())
    dependencies.set(track.id, new Set())
    outputs.set(track.id, new Set())
  }
  function add(from: string, to: string, sidechain = false) {
    if (!byId.has(from) || !byId.has(to)) throw new Error('Missing routing destination or sidechain source')
    if (!sidechain) {
      downstream.get(from)!.add(to)
      upstream.get(to)!.add(from)
    } else triggers.add(from)
    dependencies.get(to)!.add(from)
    outputs.get(from)!.add(to)
  }
  for (const t of tracks) {
    if (t !== song.master) add(t.id, t.output || song.master.id)
    for (const send of t.sends) add(t.id, send.to)
    for (const id of instrumentOutputs(t.instrument)) add(t.id, id)
    for (const fx of t.effects) if (fx.sidechain) add(fx.sidechain, t.id, true)
    for (const lane of t.automation)
      if (lane.mod?.source === 'follower' && !lane.disabled) add(lane.mod.trackId, t.id, true)
  }
  const soloed = song.tracks.filter((t) => t.solo)
  const soloIn = new Set<string>()
  const soloOut = new Set<string>()
  const side = new Set<string>()
  if (soloed.length) {
    for (const s of soloed) {
      mark(s.id, upstream, soloIn)
      mark(s.id, downstream, soloOut)
    }
    for (const t of song.tracks) if (t.soloSafe) mark(t.id, downstream, soloOut)
    for (const root of triggers) mark(root, upstream, side)
  }
  const order = tracks.filter((t) => dependencies.get(t.id)!.size === 0)
  for (let i = 0; i < order.length; i++) {
    const source = order[i].id
    for (const id of outputs.get(source)!) {
      const needs = dependencies.get(id)!
      needs.delete(source)
      if (!needs.size) order.push(byId.get(id)!)
    }
  }
  if (order.length !== tracks.length)
    throw new Error('This route creates feedback. Choose a different output, send or sidechain.')
  return order.map((track) => ({
    track,
    audible: !soloed.length || soloIn.has(track.id) || soloOut.has(track.id),
    trigger: side.has(track.id),
    allowed: soloIn.has(track.id) && !soloOut.has(track.id) ? soloIn : undefined,
  }))
}

export function tailFrames(song: Song, sources?: SourceMap) {
  return tailSamples(song, sources, song.rate)
}

/** Host output samples, including per-processor rounding at the chosen
 * rate. Scaling an already rounded project-rate tail can drop late echoes. */
export function tailSamples(song: Song, sources: SourceMap | undefined, rate: number) {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 384000)
    throw new RangeError('Unsupported tail sample rate')
  const tails = new Map<string, number>()
  const shots = sources && song.tracks.some((track) => hasOneShot(track.instrument))
  const time = shots ? new TempoMap(song.tempo, song.rate) : undefined
  const order = routing(shots ? expandMidiRoutes(song) : song)
  for (const { track } of order) {
    let tail = tails.get(track.id) ?? 0
    if (track.midiInput || track.clips.some((c) => c.kind === 'midi' && c.notes.length && !c.muted)) {
      const context = time && sources ? { track, sources, time, rate: song.rate } : undefined
      tail = Math.max(tail, Math.ceil(rate * releaseSeconds(track.instrument, 0, context) - 1e-8))
    }
    for (let i = 0; i < track.effects.length;) {
      const parallel = track.effects[i].parallel
      let branch = 0
      do {
        const fx = runtimeState(track.effects[i++])
        if (fx)
          branch = Math.max(
            branch,
            automatedTail(
              fx,
              rate,
              track.automation,
              fx.assetId ? sources?.[fx.assetId] : undefined,
              track.macros,
            ),
          )
      } while (parallel && i < track.effects.length && track.effects[i].parallel === parallel)
      tail += branch
    }
    if (track === song.master) return tail
    const output = track.output || song.master.id
    tails.set(output, Math.max(tails.get(output) ?? 0, tail))
    for (const send of track.sends) tails.set(send.to, Math.max(tails.get(send.to) ?? 0, tail))
    for (const id of instrumentOutputs(track.instrument)) tails.set(id, Math.max(tails.get(id) ?? 0, tail))
  }
  return 0
}

export function endFrame(song: Song, sources?: SourceMap, rate = song.rate) {
  let end = 0,
    visualEnd = 0
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clip.start + clip.length)
      if (clip.kind === 'audio' && clip.picture) {
        const duration = clip.length + (clip.picture.durationOffset ?? 0)
        if (duration > 0) visualEnd = Math.max(visualEnd, clip.start + duration + clip.picture.sync)
      }
    }
  }
  if (end) end += Math.ceil((tailSamples(song, sources, rate) * song.rate) / rate)
  for (const picture of song.picture ?? [])
    visualEnd = Math.max(visualEnd, picture.start + picture.length + Math.max(0, picture.sync))
  return Math.max(end, visualEnd)
}
