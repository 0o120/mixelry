import { createHash } from 'node:crypto'
import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { recordingWave } from '../src/media/pcm'
import type { Asset, Sources } from '../src/model'
import { layouts, type Layout, type SpatialProfile } from '../src/spatial/model'

/** Two signed impulses identify the plane and expose both end cuts. */
export async function spatialFixture(
  layout: Layout = '7.1.4',
  frames = 2401,
  channels = layouts[layout].length as number,
  rate = 48000,
  initialize?: (channels: Float32Array[]) => void,
) {
  const planes = Array.from({ length: channels }, (_, i) => {
    const p = new Float32Array(frames)
    p[37 + i * 41] = (i + 1) / 32
    p[frames - 1 - i * 23] = -(i + 1) / 64
    return p
  })
  initialize?.(planes)
  const pcm = { rate, channels: planes }
  const blob = recordingWave(pcm)
  const id = createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
  const asset: Asset = {
    id,
    frames,
    channels,
    rate,
    codec: 'WAV float',
    bits: 32,
    size: blob.size,
    name: 'Identification.wav',
  }
  const song = songTemplate('Spatial proof')
  const track = newTrack('audio', 'Array')
  const clip = audioClip(asset)
  track.clips = [clip]
  song.tracks.push(track)
  const profile: SpatialProfile = {
    name: 'Speaker map',
    id: 'speaker-map',
    layout,
    foldGainDb: -12,
    routes: layouts[layout].map((to, i) => ({
      id: 'send-' + i,
      trackId: track.id,
      signal: i,
      gainDb: 0,
      to,
    })),
  }
  song.spatial = [profile]
  const project = { ...newProject(song), assets: { [id]: asset } }
  const sources: Sources = { [id]: pcm }
  return { song, sources, profile, project, track, clip, blob, asset, pcm, planes, frames }
}
