import { routing } from '../engine/graph'
import type { TapSink } from '../engine/render'
import type { AudioClip, Instrument, Song, Sources, Track } from '../model'
import { pairs, type Speaker, type SpatialFeed, type SpatialRoute } from './model'

type Coefficients = { l: number; r: number; output: Float64Array }
export type Connection = { feed: SpatialFeed; output: Float64Array; weight?: number }

export function speakerSends(routes: SpatialRoute[], order: readonly Speaker[], planes: Float64Array[]) {
  const sends: Connection[] = []
  for (const feed of routes) {
    const output = planes[order.indexOf(feed.to)]
    if (feed.pan === undefined) sends.push({ feed, output })
    else {
      const theta = ((feed.pan + 1) * Math.PI) / 4
      if (feed.pan < 1) sends.push({ feed, output, weight: Math.cos(theta) })
      if (feed.pan > -1)
        sends.push({ feed, output: planes[order.indexOf(pairs[feed.to]!)], weight: Math.sin(theta) })
    }
  }
  return sends
}

function verifySources(song: Song, sources: Sources) {
  function need(id: string, label: string) {
    if (!Object.hasOwn(sources, id)) throw Error('Missing source on ' + label + '. Relink the media first.')
  }
  function instrument(v: Instrument, name: string, depth = 0) {
    if (depth > 8) throw Error('Instrument layers exceed the supported depth.')
    if (v.assetId) need(v.assetId, name)
    for (const z of v.zones ?? []) need(z.assetId, name)
    for (const layer of v.layers ?? []) instrument(layer, name, depth + 1)
  }
  for (const t of [...song.tracks, song.master]) {
    for (const clip of t.clips) if (clip.kind === 'audio') need(clip.assetId, clip.name)
    for (const fx of t.effects) if (fx.enabled && fx.assetId) need(fx.assetId, t.name)
    if (t.instrument) instrument(t.instrument, t.name)
  }
}

function silentStrip(id: string, output: string, sink: boolean): Track {
  return {
    id,
    output,
    kind: sink ? 'bus' : 'audio',
    name: 'Discrete source',
    color: '#79d6ce',
    clips: [],
    effects: [],
    sends: [],
    automation: [],
    gainDb: 0,
    pan: 0,
    panLaw: 0,
    muted: sink,
    solo: false,
    soloSafe: true,
  }
}

/** One shared offline graph. Pair up raw source planes on private unity
 * strips routed to a muted sink. Their audio can only enter the bed via
 * explicit taps. Stereo inserts, detector feeds and actual buses retain
 * their original topology, histories and sample delays. */
export function spatialGraph(song: Song, sources: Sources, connections: Connection[]) {
  verifySources(song, sources)
  const strips = new Map(routing(song).map((v) => [v.track.id, v]))
  const warnings = new Set<string>()
  const tracks = [...song.tracks]
  const matrix = new Map<string, Coefficients[]>()
  let sequence = 0
  function nextId() {
    let name: string
    do name = '@spatial-' + sequence++
    while (strips.has(name))
    return name
  }
  const sink = silentStrip(nextId(), song.master.id, true)
  const planes = new Map<string, Map<number, { id: string; right: boolean }>>()
  const eligible = connections.filter(({ feed }) => {
    if (feed.muted) return false
    const source = strips.get(feed.trackId)
    if (!source) throw Error('Spatial routing refers to a missing source.')
    if (!source.audible || source.track.muted) {
      warnings.add(source.track.name + ' is muted or excluded by solo.')
      return false
    }
    if (typeof feed.signal === 'number') {
      let map = planes.get(feed.trackId)
      if (!map) planes.set(feed.trackId, (map = new Map()))
      map.set(feed.signal, { id: '', right: false })
    }
    return true
  })
  if (!eligible.length) throw Error('No active spatial sources. Check routing, mutes and solos.')
  if (planes.size) tracks.push(sink)
  for (const [id, map] of planes) {
    const source = strips.get(id)!.track
    const clips = source.clips.filter((c): c is AudioClip => c.kind === 'audio' && !c.muted)
    if (!clips.length) throw Error(source.name + ' needs an active audio clip for discrete channel routing.')
    const channels = [...map.keys()].sort((a, b) => a - b)
    const last = channels[channels.length - 1]
    for (const c of clips) {
      const pcm = sources[c.assetId]
      if (last >= (pcm.stream?.channels ?? pcm.channels.length))
        throw Error('Media channel ' + (last + 1) + ' is missing from ' + c.name + ' on ' + source.name + '.')
    }
    for (let i = 0; i < channels.length; i += 2) {
      const t = silentStrip(nextId(), sink.id, false)
      const left = channels[i],
        right = channels[i + 1]
      map.set(left, { id: t.id, right: false })
      if (right !== undefined) map.set(right, { id: t.id, right: true })
      t.clips = clips.map((clip) => ({ ...clip, channel: left, channelRight: right }))
      tracks.push(t)
    }
  }
  for (const { feed, output, weight = 1 } of eligible) {
    const amp = (feed.polarity ? -1 : 1) * 10 ** (feed.gainDb / 20) * weight
    let id = feed.trackId,
      signal = feed.signal
    if (typeof signal === 'number') {
      const selected = planes.get(id)!.get(signal)!
      id = selected.id
      signal = selected.right ? 'right' : 'left'
    }
    const l = signal === 'left' ? amp : signal === 'right' ? 0 : amp * 0.5
    const r = signal === 'right' ? amp : signal === 'left' ? 0 : signal === 'side' ? -amp * 0.5 : amp * 0.5
    let rows = matrix.get(id)
    if (!rows) matrix.set(id, (rows = []))
    rows.push({ l, r, output })
  }
  // Sink calls may cover short tiles at latency or automation boundaries.
  // A separate counter per strip avoids rebuilding phase from seconds.
  const offsets = new Uint32Array(matrix.size)
  const taps = new Map<string, TapSink>()
  for (const [id, rows] of matrix) {
    const index = taps.size
    taps.set(id, (a, b, n) => {
      const at = offsets[index]
      for (const { l, r, output } of rows) {
        for (let j = 0; j < n; j++) output[at + j] += a[j] * l + b[j] * r
      }
      offsets[index] += n
    })
  }
  return {
    song: { ...song, tracks },
    taps,
    warnings: [...warnings],
    begin: () => offsets.fill(0),
    verify(n: number) {
      if (offsets.some((length) => length !== n)) throw Error('A spatial tap returned an incomplete block.')
    },
  }
}
