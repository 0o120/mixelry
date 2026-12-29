import { createHash } from 'node:crypto'
import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { recordingWave } from '../src/media/pcm'
import type { Asset } from '../src/model'
import { micDelay } from './comp-fixtures'

export const hitFrames = Array.from({ length: 24 }, (_, i) => (i + 1) * 12000 + [96, -134, 208, -252][i % 4])
export const protectTail = 248000
export const kitLength = 300000
export async function drumFixture() {
  const rate = 48000,
    song = songTemplate('Timing verification')
  const channels = Array.from({ length: 8 }, (_, mic) => {
    const plane = new Float32Array(kitLength).fill(1 / 65536)
    for (const [i, frame] of hitFrames.entries()) {
      const at = frame + mic * micDelay
      const gain = mic < 2 && i % 2 !== mic ? 0.65 : 0.9
      plane[at] = gain
      for (let j = 1; j < 400; j++)
        plane[at + j] = 0.17 * Math.exp(-j / 100) * (1 + Math.sin(j * (0.093 + i * 0.005))) + 1 / 65536
    }
    return plane
  })
  const pcm = { rate, channels }
  const blob = recordingWave(pcm)
  const id = createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
  const asset: Asset = {
    id,
    rate,
    channels: 8,
    name: 'Impulse kit.wav',
    bits: 32,
    codec: 'WAV float',
    frames: kitLength,
    size: blob.size,
  }
  const names = ['Kick', 'Snare', 'Tom 1', 'Tom 2', 'Overhead L', 'Overhead R', 'Room L', 'Room R']
  const clips = names.map((name, i) => ({
    ...audioClip(asset),
    name,
    channel: i,
    hits: hitFrames.map((f) => f + micDelay * i),
  }))
  song.tracks = names.map((name, i) => ({ ...newTrack('audio', name, i), group: 'kit', clips: [clips[i]] }))
  const assets = { [id]: asset }
  return {
    song,
    asset,
    assets,
    sources: { [id]: pcm },
    channels,
    clips,
    blob,
    project: { ...newProject(song), assets },
  }
}
