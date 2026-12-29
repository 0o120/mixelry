import { instrumentOutputs as instrumentRoutes } from '../../engine/graph'
import { SegmentList } from '../../engine/math'
import type { Lane, Song, Track } from '../../model'
import { hashBytes } from '../../storage/hash'
import { pcmScope, printSong } from '../window'
import type { Print } from '../delivery'

declare const __MIXELRY_RENDER_BUILD__: string
const build = typeof __MIXELRY_RENDER_BUILD__ === 'undefined' ? 'source-test' : __MIXELRY_RENDER_BUILD__
const digest = (value: unknown) => hashBytes(new TextEncoder().encode(JSON.stringify(value)))

/** Use the renderer's stable ordering for simultaneous onsets. For a
 * stateful signal, build each prefix once instead of hashing the entire
 * history again at every marker. Source release precedes lookahead, so
 * later PCM clips cannot excite either a detector or a printed tail. */
function audioIndex(track: Track, history: boolean) {
  const clips = new SegmentList(
    track.clips.map((c) => ({ start: c.start, end: c.start + c.length, hash: digest(c) })),
  )
  const items = clips.items
  if (history) {
    let previous = ''
    for (const entry of items) {
      previous = digest([previous, entry.hash])
      entry.hash = previous
    }
    return (_first: number, end: number) => {
      let low = 0,
        high = items.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (items[mid].start < end) low = mid + 1
        else high = mid
      }
      return items[low - 1]?.hash ?? ''
    }
  }
  return (first: number, end: number) => {
    const found: string[] = []
    for (let i = clips.first(first); i < items.length && items[i].start < end; i = clips.next(first, i + 1))
      found.push(items[i].hash)
    return found
  }
}

/** Include every feeding and control path. Keep earlier contributions
 * whenever an insert, sidechain, modulator or other state can affect it. */
function graph(song: Song, game: boolean) {
  const scope = pcmScope(song)
  const scoped = scope !== 'all'
  const media = new Map<string, ReturnType<typeof audioIndex>>()
  const tracks = [...song.tracks, song.master]
  const edges = new Map(tracks.map((t) => [t.id, new Set<string>()]))
  const states = new Map<string, string>()
  const global = digest([
    build,
    song.rate,
    song.tempo,
    song.meters,
    song.keys,
    game ? undefined : song.markers,
    song.grooves,
    song.chords,
    tracks.map((t) => [
      t.id,
      t.solo,
      t.soloSafe,
      t.output,
      t.sends.map((s) => s.to),
      instrumentRoutes(t.instrument),
      t.effects.map((f) => f.sidechain),
      t.automation.map((l) => l.mod?.trackId),
    ]),
  ])
  for (const t of tracks) {
    const upstream = edges.get(t.id)!
    if (t !== song.master) edges.get(t.output || song.master.id)?.add(t.id)
    for (const send of t.sends) edges.get(send.to)?.add(t.id)
    for (const out of instrumentRoutes(t.instrument)) edges.get(out)?.add(t.id)
    for (const fx of t.effects) if (fx.sidechain) upstream.add(fx.sidechain)
    if (t.midiInput) upstream.add(t.midiInput.trackId)
    const controls = (lanes?: Lane[]) => {
      for (const lane of lanes ?? []) if (lane.mod) upstream.add(lane.mod.trackId)
    }
    controls(t.automation)
    for (const clip of t.clips) controls(clip.automation)
    const groups = song.vcas?.filter((group) => group.members.includes(t.id)) ?? []
    for (const group of groups) controls(group.automation)
    // Hash whole active signal states, including processor IDs and immutable
    // source content IDs. Exclude notes about the track and visual-only layout.
    if (scoped) media.set(t.id, audioIndex(t, scope === 'history'))
    states.set(
      t.id,
      digest([
        {
          ...t,
          name: undefined,
          clips: scoped ? undefined : t.clips,
          notes: undefined,
          icon: undefined,
          color: undefined,
          playlists: undefined,
          height: undefined,
          folder: undefined,
          locked: undefined,
          hidden: undefined,
        },
        groups,
      ]),
    )
  }
  const cache = new Map<string, string>()
  return (id: string, file: Print) => {
    const cacheKey = scoped ? JSON.stringify([id, file.start, file.end, file.options.rate, file.frames]) : id
    const prior = cache.get(cacheKey)
    if (prior) return prior
    const seen = new Set<string>()
    const visit = id === song.master.id ? tracks.map((t) => t.id) : [id]
    while (visit.length) {
      const key = visit.pop()!
      if (seen.has(key)) continue
      seen.add(key)
      if (!states.has(key)) throw Error('Missing batch dependency. Review the routing before comparing.')
      for (const upstream of edges.get(key) ?? []) visit.push(upstream)
    }
    const rate = file.options.rate ?? song.rate
    const offset = Math.round((file.start * rate) / song.rate)
    const start = (offset * song.rate) / rate
    // At fractional output clocks the cut may fall between two project
    // samples. Include a boundary clip conservatively for a stateful print.
    const end = scope === 'history' && !Number.isInteger(rate / song.rate) ? file.end + 1 : file.end
    const value = digest([
      global,
      tracks
        .filter((t) => seen.has(t.id))
        .map((t) => {
          const state = states.get(t.id)
          if (!scoped) return state
          return [state, media.get(t.id)!(start, end)]
        }),
    ])
    cache.set(cacheKey, value)
    return value
  }
}

export function batchInputs(song: Song, files: Print[]) {
  const variations = new Map<string, ReturnType<typeof graph>>()
  return files.map((f) => {
    const options = f.options
    const mode = f.matrix!.point + (f.matrix!.game ? '-game' : '')
    let inputs = variations.get(mode)
    if (!inputs) {
      inputs = graph(printSong(song, options), !!f.matrix!.game)
      variations.set(mode, inputs)
    }
    return digest([
      inputs(options.tap ?? options.masterInput ?? song.master.id, f),
      f.frames,
      options,
      f.matrix!.game,
    ])
  })
}
