import { RATE, type AudioClip, type Marker, type Asset, type Project, type Song } from './model'
import { clamp, findClip, id, mapSource, newTrack } from './domain'
import { setChannels } from './channels'
import { sourceMarkers } from './media/cues'

/** WAVEFORMATEXTENSIBLE stores interleaved channels in ascending order of
 * the set bits. Never infer a layout from just the channel count. */
const speakerNames = [
  'Front left',
  'Front right',
  'Center',
  'LFE',
  'Back left',
  'Back right',
  'Left of center',
  'Right of center',
  'Back center',
  'Side left',
  'Side right',
  'Top center',
  'Top front left',
  'Top front center',
  'Top front right',
  'Top back left',
  'Top back center',
  'Top back right',
]
export function channelLayout(asset: Asset) {
  const mask = Number(asset.metadata?.channelMask)
  const valid = Number.isSafeInteger(mask) && mask > 0 && mask < 2 ** speakerNames.length
  const speakers = valid ? speakerNames.filter((_, i) => mask & (1 << i)) : []
  return Array.from(
    { length: asset.channels },
    (_, i) => String(i + 1) + (speakers.length === asset.channels ? ' · ' + speakers[i] : ''),
  )
}

function localFrame(c: AudioClip, rate: number, source: number) {
  const points = c.warp
  if (!points || points.length < 2) return ((source - c.offset) * RATE) / (rate * c.speed)
  let lo = 0,
    hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (source >= points[mid].source) lo = mid
    else hi = mid
  }
  const a = points[lo],
    b = points[hi]
  return a.frame + ((source - a.source) * (b.frame - a.frame)) / (b.source - a.source)
}

export function clipMarkers(c: AudioClip, asset: Asset): Marker[] {
  const native = sourceMarkers(asset.metadata, asset.rate, asset.rate, 0)
  const markers: Marker[] = []
  const first = mapSource(c, asset.rate, 0),
    last = mapSource(c, asset.rate, c.length)
  if (c.warp?.some((p, i) => i && p.source <= c.warp![i - 1].source)) return []
  for (const m of native) {
    const end = m.end
    if (m.frame >= last || m.frame >= asset.frames || (end === undefined ? m.frame < first : end <= first))
      continue
    const a = clamp(Math.round(localFrame(c, asset.rate, m.frame)), 0, c.length - 1)
    if (end === undefined) {
      markers.push({ ...m, frame: c.start + (c.reverse ? c.length - 1 - a : a) })
      continue
    }
    const b = clamp(Math.round(localFrame(c, asset.rate, end)), a + 1, c.length)
    markers.push({
      ...m,
      frame: c.start + (c.reverse ? c.length - b : a),
      end: c.start + (c.reverse ? c.length - a : b),
    })
  }
  return markers.sort((a, b) => a.frame - b.frame)
}

export function mergeMarkers(song: Song, markers: Marker[]) {
  const key = (m: Marker) => m.frame + '/' + (m.end ?? '') + '/' + m.name
  const seen = new Set(song.markers.map(key))
  let added = 0
  for (const m of markers)
    if (!seen.has(key(m))) {
      seen.add(key(m))
      song.markers.push({ ...m, id: id() })
      added++
    }
  if (added) song.markers.sort((a, b) => a.frame - b.frame)
  return added
}

export function broadcastFrame(c: AudioClip, asset: Asset) {
  const value = asset.metadata?.timeReference
  if (!value || !/^\d+$/.test(value) || c.reverse || c.warp || c.speed !== 1) return undefined
  const native = Number(value)
  if (!Number.isSafeInteger(native)) return undefined
  const result = ((native + c.offset) * RATE) / asset.rate
  return result <= 1e12 - c.length ? result : undefined
}
export function broadcastPlan(s: Song, ids: string[], assets: Project['assets'], at?: number) {
  if (!ids.length) throw Error('Select one or more audio clips.')
  let first = Infinity
  const dates = new Set<string>()
  const items = ids.map((key) => {
    const item = findClip(s, key)
    if (!item || item.clip.kind !== 'audio') throw Error('Select only audio clips for broadcast placement.')
    const c = item.clip
    if (item.track.locked) throw Error('Unlock ' + item.track.name + ' before placing these clips.')
    const asset = assets[c.assetId]
    const frame = broadcastFrame(c, asset)
    if (frame === undefined)
      throw Error(c.name + ' needs a valid BWF time reference at the original speed and direction.')
    const date = asset.metadata?.originationDate?.trim()
    if (date && date !== '0000-00-00') dates.add(date)
    first = Math.min(first, frame)
    return { clipId: c.id, position: frame, name: c.name, length: c.length }
  })
  if (dates.size > 1) throw Error('The source dates differ. Place recordings from each date separately.')
  return items.map((p) => {
    const frame = Math.round(p.position - (at !== undefined ? first : 0) + (at ?? 0))
    if (!Number.isSafeInteger(frame) || frame < 0 || frame + p.length > 1e12)
      throw Error('Broadcast position exceeds the timeline range.')
    return { ...p, frame }
  })
}
export function spotBroadcast(s: Song, plan: ReturnType<typeof broadcastPlan>) {
  for (const item of plan) {
    const v = findClip(s, item.clipId)
    if (v?.clip.kind !== 'audio' || v.track.locked)
      throw Error('The selected clips changed. Check the positions and retry.')
    v.clip.start = item.frame
    delete v.clip.startTick
    delete v.clip.lengthTicks
  }
}
export function fanOut(s: Song, clipId: string, asset: Asset) {
  const source = findClip(s, clipId)
  if (source?.clip.kind !== 'audio' || source.clip.assetId !== asset.id || source.track.locked)
    throw Error('Choose a clip on an unlocked audio track.')
  const { clip, track } = source
  if (asset.channels < 2) throw Error('This source contains one channel.')
  const index = s.tracks.findIndex((t) => t.id === track.id) + 1
  const tracks = channelLayout(asset).map((name, n) => {
    const next = newTrack('audio', clip.name + ' · ' + name, index + n)
    next.folder = clip.name + ' channels'
    next.output = track.output
    next.muted = true
    const copy = { ...clip, id: id(), muted: false }
    delete copy.picture
    delete copy.group
    delete copy.take
    setChannels(copy, asset.channels, n)
    next.clips.push(copy)
    return next
  })
  s.tracks.splice(index, 0, ...tracks)
  return tracks.length
}
