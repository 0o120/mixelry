import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  audioClip,
  commit,
  crossfade,
  difference,
  findTrack,
  fx,
  head,
  midiClip,
  moveClip,
  newProject,
  newTrack,
  removeTrack,
  retime,
  routeSafe,
  sliceClip,
  slip,
  songTemplate,
  sourceFrame,
  splitAt,
  update,
} from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { validateProject } from '../src/storage/validate'
import type { Asset } from '../src/model'

const source: Asset = {
  id: 'f'.repeat(64),
  name: 'Signal.wav',
  frames: 44100,
  rate: 44100,
  size: 176444,
  channels: 2,
  codec: 'WAV',
}
const assets = { [source.id]: source }
test('cuts preserve all fractional native positions on both sides, forward and reversed', () => {
  for (const reverse of [false, true]) {
    const s = songTemplate(),
      track = newTrack('audio', 'One'),
      original = audioClip(source, 31)
    original.reverse = reverse
    track.clips.push(original)
    s.tracks.push(track)
    for (const cut of [32, 127, 128, 129, 44100, 48030]) {
      const next = update(s, (draft) => {
        splitAt(draft, [], cut, assets)
      })
      assert.equal(track.clips.length, 1)
      for (const c of next.tracks[0].clips) {
        assert.equal(c.kind, 'audio')
        for (let i = 0; i < c.length; i++) {
          const expected = sourceFrame(original, source.rate, c.start + i - 31)
          assert.ok(Math.abs(sourceFrame(c, source.rate, i) - expected) < 1e-8)
        }
      }
    }
  }
})
test('slip clamps to media boundaries, crossfades cover overlap only', () => {
  const t = newTrack('audio', 'One'),
    a = audioClip(source),
    b = audioClip(source, 46200)
  t.clips.push(a, b)
  assert.equal(crossfade(t, []), 1)
  assert.equal(a.fadeOut, 1800)
  assert.equal(b.fadeIn, 1800)
  const piece = sliceClip(a, { start: 500, end: 24500 }, new TempoMap(songTemplate().tempo), assets)
  assert.equal(piece.kind, 'audio')
  slip(piece, 50000, source)
  assert.equal(piece.offset, 22050)
  slip(piece, -50000, source)
  assert.equal(piece.offset, 0)
})
test('musical and absolute origins diverge after tempo changes, warp mapping stays in native frames', () => {
  const s = songTemplate(),
    a = audioClip(source, 24000),
    track = newTrack('audio', 'One')
  const b = {
    ...a,
    id: 'b',
    startTick: 960,
    lengthTicks: 1920,
    warp: [
      { frame: 0, source: 0 },
      { frame: 24000, source: 11200 },
      { frame: 48000, source: 44100 },
    ],
  }
  const c = midiClip(s, 24000, 'Keys')
  s.tracks.push(track)
  track.clips.push(a, b, c)
  s.tempo[0].bpm = 60
  retime(s)
  assert.deepEqual([a.start, a.length, b.start, b.length, c.start], [24000, 48000, 48000, 96000, 48000])
  assert.equal(sourceFrame(b, 44100, 48000), 11200)
  moveClip(c, 12345, new TempoMap(s.tempo))
  assert.equal(c.start, 12345)
})
test('branching and restoring append independent immutable revisions', () => {
  const p = newProject()
  const a = commit(
    p,
    update(head(p).song, (s) => {
      s.tracks.push(newTrack('audio', 'Input'))
    }),
    'Add',
  )
  const b = commit(
    a,
    update(head(a).song, (s) => {
      s.tracks[0].gainDb = -3
    }),
    'Fader',
    { branch: 'Side' },
  )
  const restored = commit(b, head(a).song, 'Restore', { branch: 'Main' })
  validateProject(restored)
  assert.equal(head(restored).parent, b.head)
  assert.equal(head(b).song.tracks[0].gainDb, -3)
  assert.equal(head(restored).song.tracks[0].gainDb, 0)
  assert.match(difference(head(a).song, head(b).song).join(), /-3 dB/)
})
test('feedback includes sends and sidechain dependencies, deleting a bus cleans links', () => {
  const s = songTemplate(),
    a = newTrack('audio', 'A'),
    bus = newTrack('bus', 'Bus'),
    b = newTrack('return', 'B')
  s.tracks.push(a, bus, b)
  a.output = bus.id
  bus.sends.push({ db: -3, pre: false, to: b.id })
  a.effects.push({ ...fx('compressor'), sidechain: b.id })
  assert.equal(routeSafe(s), false)
  removeTrack(s, b.id)
  assert.equal(routeSafe(s), true)
  assert.equal(findTrack(s, bus.id)?.sends.length, 0)
  assert.equal(a.effects[0].sidechain, undefined)
})
