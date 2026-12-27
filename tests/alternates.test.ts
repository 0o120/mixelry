import { test } from 'node:test'
import { strict as a } from 'node:assert'
import {
  audioClip,
  midiClip,
  newTrack,
  newProject,
  retime,
  reverseClip,
  slip,
  sliceClip,
  songTemplate,
  splitAt,
  update,
} from '../src/domain'
import { switchPattern, removeCurrentPattern, switchPlaylist } from '../src/alternates'
import { cloneTrack, loopCopies, mergeSlices, reconcileLinks } from '../src/arrange'
import { snapFrame } from '../src/snapping'
import { templateTrack } from '../src/templates'
import { cellFrom, emptySet } from '../src/scenes'
import { validateProject } from '../src/storage/validate'
import { TempoMap } from '../src/engine/time'
import { clipFade } from '../src/engine/math'
import type { Asset, MidiClip, Song } from '../src/model'

const asset: Asset = {
  id: 'e'.repeat(64),
  name: 'lab.wav',
  frames: 441000,
  channels: 1,
  rate: 44100,
  size: 882044,
  codec: 'wav',
}
const assets = { [asset.id]: asset }
const validate = (s: Song) => validateProject({ ...newProject(s), assets })
function notes() {
  const s = songTemplate(),
    t = newTrack('instrument', 'Air'),
    c = midiClip(s, 24000, 'Phrase', 1)
  c.notes = [{ id: 'xx', pitch: 55, velocity: 89, tick: 900, duration: 240 }]
  c.controllers = [{ channel: 1, cc: 7, value: 51, tick: 961 }]
  t.clips.push(c)
  s.tracks.push(t)
  return { s, t, c }
}
test('playlist duplicate makes independent clips, retains original media, unshares take IDs and persists after a swap', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'Input'),
    c = audioClip(asset)
  c.group = 'linked'
  c.take = { group: 'loop', index: 0, rating: 5 }
  t.clips.push(c, { ...c, id: 'pass-2', take: { ...c.take, index: 1 } })
  s.tracks.push(t)
  const duplicated = update(s, (d) => switchPlaylist(d.tracks[0], 0, 'duplicate'))
  const alt = duplicated.tracks[0],
    v = alt.clips[0]
  a.equal(alt.playlistName, 'Playlist 2')
  a.notEqual(v.id, c.id)
  a.equal(v.group, undefined)
  if (v.kind === 'audio' && alt.clips[1].kind === 'audio') {
    a.equal(v.assetId, asset.id)
    a.notEqual(v.take!.group, 'loop')
    a.equal(v.take!.group, alt.clips[1].take!.group)
  } else a.fail()
  const edited = update(duplicated, (d) => {
    d.tracks[0].clips[0].gainDb = -8
  })
  const swapped = update(edited, (d) => switchPlaylist(d.tracks[0], 0, 'switch'))
  a.equal(swapped.tracks[0].clips[0].gainDb, 0)
  a.equal(swapped.tracks[0].playlists![0].clips[0].gainDb, -8)
  const copy = cloneTrack(swapped.tracks[0])
  a.notEqual(copy.playlists![0].id, swapped.tracks[0].playlists![0].id)
  a.equal(templateTrack(copy).playlists, undefined)
  validate({ ...swapped, tracks: [...swapped.tracks, copy] })
  const bad = structuredClone(swapped)
  bad.tracks[0].playlists![0].clips[1].id = c.id
  a.throws(() => validate(bad), /clip/)
  a.throws(() => switchPlaylist({ ...t, locked: true }, 0, 'new'), /Unlock/)
})
test('alternate note patterns and controller timing survive linked edits, splitting both sides detaches both new slices', () => {
  const { s, c } = notes()
  loopCopies(s, s.tracks[0].id, c.id, c.start + c.length * 2, assets)
  const changed = reconcileLinks(
    s,
    update(s, (d) => {
      const source = d.tracks[0].clips[0] as MidiClip
      switchPattern(source, 0, 'duplicate')
      source.notes[0].velocity = 35
    }),
  )
  const [first, repeat] = changed.tracks[0].clips as MidiClip[]
  a.equal(first.variations![0].notes[0].velocity, 89)
  a.equal(repeat.notes[0].velocity, 35)
  a.equal(repeat.patternName, 'Pattern 2')
  a.equal(repeat.variations![0].controllers[0].value, 51)
  const split = reconcileLinks(
    changed,
    update(changed, (d) => {
      splitAt(d, [c.id], c.start + 24000, assets)
    }),
  )
  const [left, right, other] = split.tracks[0].clips as MidiClip[]
  a.equal(left.group, undefined)
  a.equal(right.group, undefined)
  a.ok(other.group)
  a.equal(left.variations![0].notes[0].duration, 60)
  a.equal(right.variations![0].notes[0].duration, 180)
  a.equal(right.variations![0].controllers[0].tick, 1)
  const old = update(split, (d) => removeCurrentPattern(d.tracks[0].clips[1] as MidiClip))
  a.equal((old.tracks[0].clips[1] as MidiClip).notes[0].velocity, 89)
  validate(split)
  validate(old)
  const bad = structuredClone(changed)
  ;(bad.tracks[0].clips[0] as MidiClip).variations![0].notes[0].pitch = 128
  a.throws(() => validate(bad), /note pitch/)
})
test('hidden playlists and cells stay aligned to meter ticks when tempo changes', () => {
  const { s, t, c } = notes()
  s.liveSets = [emptySet()]
  s.liveSets[0].scenes[0].cells = [cellFrom(t, c)]
  switchPlaylist(t, 0, 'new')
  const changed = update(s, (d) => {
    d.tempo[0].bpm = 80
    retime(d)
  })
  const stored = changed.tracks[0].playlists![0].clips[0]
  a.equal(stored.start, 36000)
  a.equal(stored.length, 144000)
  a.equal(changed.liveSets![0].scenes[0].cells[0].clips[0].length, 144000)
  const back = update(changed, (d) => switchPlaylist(d.tracks[0], 0, 'switch'))
  a.equal(back.tracks[0].clips[0].start, 36000)
  a.equal(c.start, 24000)
  validate(back)
})
test('absolute and relative musical snapping handle ramps, millisecond grid, marker edges, transient hits and temporary bypass', () => {
  const { s, c } = notes()
  const a1 = newTrack('audio', 'Lab'),
    v = audioClip(asset, 135)
  v.hits = [100, 10005]
  a1.clips.push(v)
  s.tracks.push(a1)
  s.markers.push({ id: 'm', frame: 8660, end: 9674, name: 'test' })
  const map = new TempoMap(s.tempo)
  a.equal(snapFrame(s, map, 4600, 240), 6000)
  a.equal(snapFrame(s, map, 6600, 240, 513), 6513)
  a.equal(snapFrame(s, map, 4600, -10), 4800)
  a.equal(snapFrame(s, map, 4600, -10, 70), 4390)
  a.equal(snapFrame(s, map, 9676, -2), 9674)
  a.equal(snapFrame(s, map, 10131, -3), 10140)
  a.equal(snapFrame(s, map, 10131, -3, undefined, [v.id]), 46500)
  a.equal(snapFrame(s, map, 10131, 0, 700), 10131)
  a.equal(snapFrame(s, map, 10131, -3, undefined, [v.id, c.id]), 10131)
  s.tempo = [
    { tick: 0, bpm: 100, ramp: true },
    { tick: 6000, bpm: 180 },
  ]
  const ramp = new TempoMap(s.tempo),
    origin = ramp.tickToFrame(751)
  a.equal(snapFrame(s, ramp, ramp.tickToFrame(1669), 960, origin), ramp.tickToFrame(1711))
})
test('source guides track reverse, fractional-rate slip, splits, merge and repeated shaped fade cuts', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'Signal'),
    c = audioClip(asset)
  c.hits = [4, 56000, 180000]
  c.fadeIn = 190000
  c.fadeOut = 390000
  c.fadeShape = 'smooth'
  reverseClip(c)
  a.deepEqual(c.hits, [299999, 423999, 479995])
  reverseClip(c)
  a.deepEqual(c.hits, [4, 56000, 180000])
  const map = new TempoMap(s.tempo)
  const mid = sliceClip(c, { start: 70000, end: 340000 }, map, assets)
  const inner = sliceClip(mid, { start: 102003, end: 238000 }, map, assets)
  for (let i = 0; i < inner.length; i += 19)
    a.ok(Math.abs(clipFade(inner, i) - clipFade(c, i + inner.start)) < 2e-15)
  if (mid.kind === 'audio') {
    slip(mid, 441, asset)
    a.deepEqual(mid.hits, [109520])
  } else a.fail()
  c.fadeIn = c.fadeOut = 0
  t.clips.push(c)
  s.tracks.push(t)
  splitAt(s, [c.id], 120000, assets)
  mergeSlices(
    t,
    t.clips.map((q) => q.id),
    assets,
  )
  a.deepEqual(t.clips[0], c)
  validate(s)
})
