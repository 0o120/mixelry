import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { audioClip, midiClip, newTrack, songTemplate, update, newProject } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import {
  boundary,
  assignPad,
  padMap,
  liveAt,
  captureLaunches,
  cellFrom,
  emptySet,
  occurrences,
  recordCell,
  renderOverrides,
  setCell,
} from '../src/scenes'
import type { Asset } from '../src/model'
import { validateProject } from '../src/storage/validate'

const source: Asset = {
  id: 'a'.repeat(64),
  name: 'Pulse',
  frames: 48000,
  channels: 1,
  rate: 48000,
  codec: 'WAV',
  size: 96044,
}
const assets = { [source.id]: source }
test('step and ramp launches use the next musical boundary and stay on the tick grid', () => {
  const s = songTemplate()
  a.equal(boundary(s, 24000, 'beat'), 24000)
  a.equal(boundary(s, 24001, 'beat'), 48000)
  a.equal(boundary(s, 48000, 'bar'), 96000)
  a.equal(boundary(s, 96001, 'two'), 192000)
  s.tempo = [
    { tick: 0, bpm: 120, ramp: true },
    { tick: 3840, bpm: 72 },
    { tick: 7680, bpm: 101 },
  ]
  const map = new TempoMap(s.tempo)
  const t = newTrack('instrument', 'Pad')
  const c = midiClip(s, 0, 'Test', 1)
  c.lengthTicks = 960
  c.length = map.tickToFrame(960)
  const cell = cellFrom(t, c)
  const launched = occurrences(
    s,
    { frame: 0, cell, trackId: t.id },
    { start: 0, end: map.tickToFrame(19 * 960) },
    assets,
    true,
  )
  a.equal(launched.length, 19)
  for (let i = 0; i < launched.length; i++) {
    a.equal(launched[i].start, map.tickToFrame(i * 960))
    a.equal(launched[i].start + launched[i].length, map.tickToFrame((i + 1) * 960))
  }
})
test('live cell timing, stop, one shot, release, follow and history round-trip', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'A')
  s.tracks.push(t)
  const base = audioClip(source, 24000)
  t.clips.push(base)
  const set = emptySet(),
    first = cellFrom(t, base),
    second = cellFrom(t, base)
  first.follow = 'next'
  first.cycles = 2
  second.mode = 'once'
  second.gainDb = -6
  setCell(set.scenes[0], first)
  setCell(set.scenes[1], second)
  s.liveSets = [set]
  const cue = { frame: 48000, trackId: t.id, cell: first }
  const plan = renderOverrides(s, new Map([[t.id, cue]]), 48000, assets)
  a.deepEqual(
    plan.song.tracks[0].clips.map((c) => [c.start, c.gainDb]),
    [
      [48000, 0],
      [96000, 0],
      [144000, -6],
    ],
  )
  const captured = update(s, (s) => {
    captureLaunches(s, [cue, { frame: 160000, trackId: t.id, release: true }], 200000, assets)
  })
  a.deepEqual(
    captured.tracks[0].clips.map((c) => [c.start, c.length]),
    [
      [24000, 24000],
      [48000, 48000],
      [96000, 48000],
      [144000, 16000],
    ],
  )
  a.equal(s.tracks[0].clips[0].length, 48000)
  const p = newProject(captured)
  p.assets = assets
  validateProject(p)
  const overdub = update(captured, (d) => {
    recordCell(d, { setId: set.id, sceneId: set.scenes[0].id, trackId: t.id, overdub: true }, base)
  })
  a.equal(overdub.liveSets![0].scenes[0].cells[0].clips.length, 2)
})

test('duplicate pad assignments are rejected before applying and imported conflicts are inert', () => {
  const t = newTrack('audio', 'Clip')
  const set = emptySet()
  const slot = cellFrom(t, audioClip(source))
  setCell(set.scenes[0], slot)
  assignPad(set, set.scenes[0], slot, 60)
  assignPad(set, set.scenes[1], undefined, 61)
  a.equal(padMap(set).get(60)?.cell, slot)
  a.equal(padMap(set).get(61)?.scene, set.scenes[1])
  a.throws(() => assignPad(set, set.scenes[0], undefined, 60), /already launches/)
  a.throws(() => assignPad(set, set.scenes[0], slot, 61), /already launches/)
  a.equal(slot.mapping, 60)
  assignPad(set, set.scenes[0], slot, undefined)
  a.equal(padMap(set).has(60), false)
  set.scenes[2].mapping = 61
  a.equal(padMap(set).get(61), null)
  for (const n of [-1, 0.5, 128, NaN]) a.throws(() => assignPad(set, set.scenes[0], slot, n))
})

test('live and captured cell level offsets every enabled gain knot without changing source layers', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'Cell')
  s.tracks = [t]
  const clip = audioClip(source)
  clip.gainDb = 2
  clip.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: 2, curve: 0.5 },
        { frame: 48000, value: -10, curve: 0 },
      ],
    },
    { param: 'other', points: [{ frame: 0, value: 123, curve: 0 }] },
  ]
  const cell = cellFrom(t, clip)
  cell.gainDb = -6
  const original = structuredClone(cell)
  const cue = { frame: 3001, cell, trackId: t.id }
  const range = { start: 3001, end: 51001 }
  const live = occurrences(s, cue, range, assets)[0]
  const printed = occurrences(s, cue, range, assets, true)[0]
  for (const layer of [live, printed]) {
    a.equal(layer.gainDb, -4)
    a.deepEqual(
      layer.automation?.[0].points.map((p) => p.value),
      [-4, -16],
    )
    a.equal(layer.automation?.[1].points[0].value, 123)
  }
  a.deepEqual(cell, original)
})

test('live display shares the rendered follow boundaries across a beat ramp and trim', () => {
  const s = songTemplate(),
    t = newTrack('instrument', 'Split')
  s.tempo = [
    { tick: 0, bpm: 136.35, ramp: true },
    { tick: 4401, bpm: 87.92 },
    { tick: 7500, bpm: 155.19 },
  ]
  const map = new TempoMap(s.tempo)
  s.tracks = [t]
  const set = emptySet()
  s.liveSets = [set]
  const first = cellFrom(t, midiClip(s, 0, 'A', 1)),
    second = cellFrom(t, midiClip(s, 0, 'B', 1))
  first.follow = 'next'
  first.cycles = 2
  second.mode = 'once'
  setCell(set.scenes[0], first)
  setCell(set.scenes[1], second)
  const start = map.tickToFrame(1281)
  const plan = renderOverrides(
    s,
    new Map([[t.id, { frame: start, trackId: t.id, cell: first }]]),
    start,
    assets,
  )
  const rows = plan.intervals.get(t.id)!
  a.equal(rows.length, 3)
  const clips = plan.song.tracks[0].clips
  for (let i = 0; i < 3; i++) {
    const c = clips[i],
      window = rows[i]
    a.equal(window.cellId, i === 2 ? second.id : first.id)
    a.equal(window.pass, i === 1 ? 2 : 1)
    a.equal(window.start, c.start)
    a.equal(window.end, c.start + c.length)
    a.equal(liveAt(rows, window.start - 1), rows[i - 1])
    a.equal(liveAt(rows, window.start), window)
    a.equal(liveAt(rows, window.end - 1), window)
    a.equal(liveAt(rows, window.end), rows[i + 1])
  }
})
