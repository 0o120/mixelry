import test from 'node:test'
import assert from 'node:assert/strict'
import { placeSection, ripple } from '../src/arrange'
import { newTrack, songTemplate, update } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { validateHarmony } from '../src/harmony/state'
import type { Song } from '../src/model'

function make() {
  const s = songTemplate()
  s.tracks = [newTrack('instrument', 'Keys')]
  s.chords = [
    { id: 'a', tick: 240, root: 2, quality: 'minor', inversion: 1 },
    { id: 'b', tick: 960, root: 7, quality: '7', inversion: 0 },
    { id: 'c', tick: 1920, root: 5, quality: 'sus2', inversion: 0 },
    { id: 'd', tick: 3500, root: 4, quality: 'major', inversion: 1 },
  ]
  return s
}
function read(s: Song, frame: number) {
  const map = new TempoMap(s.tempo)
  const chord = s.chords?.findLast((c) => map.exactFrame(c.tick) <= frame + 1e-7)
  return chord && chord.quality !== 'none' ? chord.quality + chord.root + '/' + chord.inversion : 'none'
}
const include = {
  duplicate: true,
  linked: false,
  automation: false,
  markers: false,
  tempo: false,
  harmony: true,
}
test('a copied section carries pickup silence, sustains and the destination tail with unique chord IDs', () => {
  const s = make()
  const result = update(s, (d) => {
    placeSection(d, { start: 0, end: 27800 }, 70000, include, {})
  })
  validateHarmony(result)
  for (const f of [0, 5999, 6000, 69999, 70000, 75999, 76000, 93999, 94000, 97799, 97800, 97801]) {
    assert.equal(read(result, f), read(s, f >= 70000 && f < 97800 ? f - 70000 : f), 'at frame ' + f)
  }
  assert.equal(result.chords?.find((c) => c.id === 'a')?.tick, 240)
  const unpicked = update(s, (d) => {
    placeSection(d, { start: 11000, end: 54810 }, 22000, { ...include, harmony: false }, {})
  })
  assert.deepEqual(unpicked.chords, s.chords)
})
test('ramp-aware overlap, duplicated or moved, keeps the intended chord changes at the destination', () => {
  for (const duplicate of [false, true])
    for (const tempo of [false, true]) {
      const s = make()
      s.tempo = [
        { tick: 0, bpm: 78, ramp: true },
        { tick: 2320, bpm: 160 },
        { tick: 2800, bpm: 72 },
      ]
      const range = { start: 8000, end: 62400 },
        at = 28901,
        width = range.end - range.start
      const result = update(s, (d) => {
        placeSection(d, range, at, { ...include, duplicate, tempo }, {})
      })
      validateHarmony(result)
      for (let f = 0; f < width; f += 68) assert.equal(read(result, at + f), read(s, range.start + f))
      assert.equal(read(result, at + width), read(s, at + width))
    }
})
test('global insert and cut move harmony in frames. A track-only ripple keeps the lane unchanged', () => {
  const s = make()
  s.tempo = [
    { tick: 0, bpm: 76, ramp: true },
    { tick: 2150, bpm: 164 },
  ]
  const range = { start: 19040, end: 49999 }
  const copied = update(s, (d) => ripple(d, range, true, {}))
  const removed = update(s, (d) => ripple(d, range, false, {}))
  validateHarmony(copied)
  validateHarmony(removed)
  for (let f = 0; f < 125000; f += 67) {
    const shift = range.end - range.start
    assert.equal(read(copied, f), read(s, f < range.start ? f : f < range.end ? range.start - 1 : f - shift))
    assert.equal(read(removed, f), read(s, f < range.start ? f : f + shift))
  }
  const partial = update(s, (d) => ripple(d, range, false, {}, [s.tracks[0].id]))
  assert.deepEqual(partial.chords, s.chords)
})
