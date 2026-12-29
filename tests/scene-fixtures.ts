import { createHash } from 'node:crypto'
import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { recordingWave } from '../src/media/pcm'
import { cellFrom, emptySet } from '../src/scenes'
import type { Asset } from '../src/model'

/** Each section has a distinct signed calibration level. Tick-based
 * layers cross the ramp without requiring audio from any real device. */
export async function conditionalSceneFixture() {
  const song = songTemplate('Follow timing')
  song.tempo = [
    { tick: 0, bpm: 240, ramp: true },
    { tick: 4 * 3840, bpm: 300 },
    { tick: 6 * 3840, bpm: 210 },
  ]
  const mono = new Float32Array(3 * 50000)
  const levels = [0.125, -0.25, 0.375]
  for (let i = 0; i < levels.length; i++) mono.fill(levels[i], i * 50000, (i + 1) * 50000)
  const pcm = { rate: 48000, channels: [mono] }
  const blob = recordingWave(pcm)
  const id = createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
  const asset: Asset = {
    id,
    rate: 48000,
    channels: 1,
    bits: 32,
    frames: mono.length,
    codec: 'WAV float',
    size: blob.size,
    name: 'Scene markers.wav',
  }
  const set = emptySet()
  set.scenes = set.scenes.slice(0, 3)
  const [verse, fill, breakdown] = set.scenes
  verse.name = 'Verse'
  fill.name = 'Fill'
  breakdown.name = 'Break'
  const tracks = [newTrack('audio', 'Left'), newTrack('audio', 'Right', 1)]
  tracks[0].pan = -1
  tracks[1].pan = 1
  for (const track of tracks)
    for (const [i, scene] of set.scenes.entries()) {
      const clip = {
        ...audioClip(asset),
        name: scene.name + ' probe',
        length: 48000,
        startTick: 0,
        lengthTicks: 3840,
        offset: i * 50000 + 640,
      }
      const cell = cellFrom(track, clip)
      if (!i) {
        cell.cycles = 4
        cell.followRule = {
          a: { kind: 'scene', sceneId: fill.id },
          b: { kind: 'scene', sceneId: verse.id },
          weight: 100,
        }
      } else cell.mode = 'once'
      scene.cells.push(cell)
    }
  song.tracks = tracks
  song.liveSets = [set]
  const assets = { [id]: asset }
  return {
    song,
    set,
    verse,
    fill,
    breakdown,
    tracks,
    asset,
    assets,
    blob,
    sources: { [id]: pcm },
    project: { ...newProject(song), assets },
  }
}
