import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { formatCode, parseCode, toSamples } from '../src/adr/timecode'
import { hashBlob } from '../src/storage/hash'
import { wave } from './e2e/signals'

export async function cutFixture(rate = 25, drop = false, length = 25) {
  const origin = parseCode(drop ? '01:00:00;00' : '01:00:00:00', rate, drop)
  const code = (n: number) => formatCode(n, rate, drop)
  const start = (i: number) => toSamples(origin + i * length, rate, origin)
  const s = songTemplate('First cut')
  s.pictureRate = rate
  const bytes = wave(48000, Math.max(1, start(5) / 48000), 6754)
  const blob = new Blob([Uint8Array.from(bytes)])
  const asset = {
    id: await hashBlob(blob),
    frames: (bytes.length - 44) / 4,
    rate: 48000,
    channels: 2,
    size: blob.size,
    name: 'Reel.wav',
    codec: 'WAV',
  }
  const tracks = ['Dialogue', 'Music', 'Effects'].map((name) => {
    const t = newTrack('audio', name)
    t.clips = [audioClip(asset)]
    t.muted = name !== 'Dialogue'
    return t
  })
  tracks[1].automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -3, curve: 0.3 },
        { frame: start(5), value: -26, curve: 0 },
      ],
    },
  ]
  s.tracks = tracks
  s.markers = [{ id: 'scene', name: 'New line', frame: start(2) + 400 }]
  s.adr = {
    rate,
    drop,
    origin,
    lines: [
      {
        id: 'cue1',
        code: 'L12',
        actor: 'Test',
        character: 'Narrator',
        text: 'Reference phrase',
        start: start(2) + 480,
        end: start(2) + 4000,
        takes: [
          { id: 'take', assetId: asset.id, trackId: tracks[0].id, clipId: tracks[0].clips[0].id, rating: 5 },
        ],
        approved: 'take',
      },
    ],
    spots: [
      {
        id: 'spot',
        assetId: asset.id,
        trackId: tracks[2].id,
        clipId: tracks[2].clips[0].id,
        frame: start(2) + 530,
        source: start(2) + 530,
      },
    ],
  }
  const p = newProject(s)
  p.assets[asset.id] = asset
  function list(name: string, order: string[]) {
    const rows = order.map(
      (reel, i) =>
        String(1 + i).padStart(3, '0') +
        ' ' +
        reel +
        ' V C ' +
        code(0) +
        ' ' +
        code(length) +
        ' ' +
        code(origin + i * length) +
        ' ' +
        code(origin + (i + 1) * length),
    )
    return ['TITLE: ' + name, drop ? 'FCM: DROP FRAME' : 'FCM: NON-DROP FRAME', ...rows].join('\n')
  }
  const previous = list('Old cut', ['A', 'B', 'A', 'C', 'D'])
  const next = list('Alternate cut', ['B', 'A', 'A', 'E', 'D'])
  return { p, s, asset, bytes, blob, previous, next, origin, length, start, rate, drop }
}
