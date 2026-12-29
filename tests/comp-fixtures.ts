import { createHash } from 'node:crypto'
import { newProject, newTrack, songTemplate } from '../src/domain'
import { recordingWave } from '../src/media/pcm'
import type { Asset } from '../src/model'
import { placeTake } from '../src/takes'

export const passLength = 96000
export const micDelay = 13
export function compFixture(count = 8, native = 48000, duration = passLength) {
  const song = songTemplate('Microphone comp proof')
  const length = (duration * native) / 48000
  const channels = Array.from({ length: count }, (_, mic) => {
    const plane = new Float32Array(length * 4)
    for (let pass = 0; pass < 4; pass++)
      for (let i = mic * micDelay; i < length; i++) {
        const elapsed = i - mic * micDelay
        const phase = elapsed % (length / 3)
        const probe =
          phase === Math.round((8000 * native) / 48000)
            ? 0.91
            : 0.14 * Math.cos(elapsed * (0.053 + pass * 0.048)) +
              0.48 * Math.exp(-phase / 4100) * Math.sin(elapsed * 0.42)
        plane[pass * length + i] = probe * (mic % 2 ? -1 : 1) * (1 - 0.09 * pass)
      }
    return plane
  })
  const pcm = { rate: native, channels },
    blob = recordingWave(pcm)
  const tracks = Array.from({ length: count }, (_, i) => newTrack('audio', 'Mic ' + (i + 1), i))
  song.tracks = tracks
  function project(id: string) {
    const asset: Asset = {
      id,
      rate: native,
      channels: count,
      name: 'Passes.wav',
      bits: 32,
      codec: 'WAV float',
      frames: length * 4,
      size: blob.size,
    }
    const assets = { [id]: asset }
    const chosen = placeTake(
      song,
      asset,
      {
        routes: tracks.map((t, i) => ({ id: t.id, channel: i })),
        start: 0,
        loop: { start: 0, end: duration },
        offset: 0,
        replace: false,
      },
      assets,
    )
    return {
      song,
      assets,
      asset,
      chosen,
      channels,
      group: chosen[0].take!.group,
      sources: { [id]: pcm },
      project: { ...newProject(song), assets },
      blob,
    }
  }
  return {
    make: () => project('a'.repeat(64)),
    portable: async () =>
      project(
        createHash('sha256')
          .update(new Uint8Array(await blob.arrayBuffer()))
          .digest('hex'),
      ),
  }
}
