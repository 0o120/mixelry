import assert from 'node:assert/strict'
import { test } from 'node:test'
import { removeCurrentPattern, switchPattern } from '../src/alternates'
import { reconcileLinks } from '../src/arrange'
import { replaceClip } from '../src/clip-replace'
import { outputEvents } from '../src/controller'
import {
  commit,
  head,
  midiClip,
  moveClip,
  newProject,
  newTrack,
  retime,
  sliceClip,
  songTemplate,
  splitAt,
  update,
} from '../src/domain'
import { loopParts } from '../src/edge-loops'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { midiRoom } from '../src/midi-window'
import type { MidiClip, Pattern, Song } from '../src/model'
import { readMidi, writeMidi } from '../src/smf'
import { packProject, unpackProject } from '../src/storage'
import { currentOnly, envelope } from '../src/storage/archive'
import { validateProject } from '../src/storage/validate'
import { resized } from '../src/stretch-edit'

function fixture(ramp = false) {
  const s = songTemplate('Trim probe')
  if (ramp)
    s.tempo = [
      { tick: 0, bpm: 77, ramp: true, endBpm: 176 },
      { tick: 6200, bpm: 162, ramp: true, endBpm: 95 },
      { tick: 9800, bpm: 107 },
    ]
  const map = new TempoMap(s.tempo)
  const t = newTrack('instrument', 'Generated events')
  const c = midiClip(s, map.tickToFrame(3840), 'Probes', 1)
  c.startTick = 3840
  c.lengthTicks = 3840
  c.length = map.tickToFrame(7680) - c.start
  // Deliberately unsorted, with coincident controls and both edge crossings.
  c.notes = [
    { id: 'late', tick: 3102.125, duration: 300.5, channel: 5, pitch: 71, velocity: 89, releaseVelocity: 72 },
    {
      id: 'both',
      tick: 680.5,
      duration: 2450.75,
      channel: 3,
      pitch: 57,
      velocity: 94,
      releaseVelocity: 35,
      probability: 0.79,
      smfOn: 3,
      smfOff: 7,
    },
    { id: 'early', tick: 160.25, duration: 110, channel: 2, pitch: 19, velocity: 33, smfOffAsOn: true },
    { id: 'inside', tick: 1320.375, duration: 237.125, channel: 13, pitch: 98, velocity: 114 },
    { id: 'left', tick: 821.5, duration: 550.25, channel: 1, pitch: 47, velocity: 41 },
    {
      id: 'right',
      tick: 2277.25,
      duration: 900.625,
      channel: 5,
      pitch: 64,
      velocity: 87,
      releaseVelocity: 9,
    },
    { id: 'boundary', tick: 2880, duration: 600, channel: 9, pitch: 27, velocity: 115 },
  ]
  c.controllers = [
    { tick: 3840, channel: 3, cc: 64, value: 0 },
    { tick: 480.25, channel: 6, cc: -1, value: -7201 },
    { tick: 960, channel: 1, cc: 3, value: 21 },
    { tick: 1291.5, channel: 2, cc: -3, value: 101 },
    { tick: 2880, channel: 2, cc: -2, value: 43, smfOrder: 32 },
    { tick: 2880, channel: 2, cc: 7, value: 38, smfOrder: 33 },
    { tick: 3551.375, channel: 5, cc: 190, value: 27 },
  ]
  c.patternName = 'First'
  c.variations = [
    {
      name: 'Other',
      notes: c.notes.map((n) => ({ ...n, id: 'alt-' + n.id, pitch: n.pitch + 1 })),
      controllers: c.controllers.map((e) => ({ ...e, channel: 9 })),
    },
  ]
  t.clips = [c]
  s.tracks = [t]
  return { s, t, c, map }
}
function trim(c: MidiClip, map: TempoMap, from = 960, to = 2880) {
  return sliceClip(
    c,
    { start: map.tickToFrame(c.startTick + from), end: map.tickToFrame(c.startTick + to) },
    map,
    {},
    false,
    true,
  ) as MidiClip
}
function expose(c: MidiClip, map: TempoMap) {
  return sliceClip(
    c,
    { start: c.start - midiRoom(c, 'start', map), end: c.start + c.length + midiRoom(c, 'end', map) },
    map,
    {},
  ) as MidiClip
}
function near(a: number, b: number, tolerance = 1e-7) {
  assert.ok(Math.abs(a - b) <= tolerance, a + ' differs from ' + b)
}
function sameEvents(a: Pick<Pattern, 'notes' | 'controllers'>, b: Pick<Pattern, 'notes' | 'controllers'>) {
  assert.equal(a.notes.length, b.notes.length)
  assert.equal(a.controllers.length, b.controllers.length)
  for (const [i, n] of a.notes.entries()) {
    const old = b.notes[i]
    near(n.tick, old.tick)
    near(n.duration, old.duration)
    assert.deepEqual({ ...n, tick: old.tick, duration: old.duration }, old)
  }
  for (const [i, e] of a.controllers.entries()) {
    near(e.tick, b.controllers[i].tick)
    assert.deepEqual({ ...e, tick: b.controllers[i].tick }, b.controllers[i])
  }
}
function replace(s: Song, c: MidiClip) {
  return { ...s, tracks: [{ ...s.tracks[0], clips: [c] }] }
}

test('Opt-in MIDI trim keeps only hidden payloads and timing for cuts, then recovers every ordered event', () => {
  const { s, c, map } = fixture()
  const prior = structuredClone(c)
  const piece = trim(c, map)
  assert.equal(midiRoom(piece, 'start', map), 24000)
  assert.equal(midiRoom(piece, 'end', map), 24000)
  assert.deepEqual(
    piece.notes.map((n) => n.id),
    ['both', 'inside', 'left', 'right'],
  )
  assert.deepEqual(
    piece.controllers.map((e) => e.tick),
    [0, 331.5],
  )
  assert.deepEqual(
    piece.midiWindow?.active?.notes?.map((e) => e.note.id),
    ['late', 'early', 'boundary'],
  )
  const edges = piece.midiWindow!.active!.cuts!
  assert.deepEqual(
    edges.map((e) => e.id),
    ['both', 'left', 'right'],
  )
  assert.ok(edges.every((e) => Object.keys(e).sort().join() === 'duration,id,tick'))
  assert.equal(piece.variations![0].midiHidden!.notes!.length, 3)
  validateProject(newProject(replace(s, piece)))
  const restored = expose(piece, map)
  assert.equal(restored.midiWindow, undefined)
  assert.deepEqual(restored.notes, c.notes)
  assert.deepEqual(restored.controllers, c.controllers)
  assert.deepEqual(restored.variations, c.variations)
  const ordinary = sliceClip(c, { start: piece.start, end: piece.start + piece.length }, map, {}) as MidiClip
  assert.equal(ordinary.midiWindow, undefined)
  const disposable = sliceClip(
    piece,
    { start: piece.start, end: piece.start + 8300 },
    map,
    {},
    true,
    false,
  ) as MidiClip
  assert.equal(disposable.midiWindow, undefined)
  assert.equal(disposable.variations![0].midiHidden, undefined)
  assert.deepEqual(c, prior)
})

test('Repeated fractional trims and stretches through ramps preserve the terminal controller and every hidden endpoint', () => {
  const { s, c, map } = fixture(true)
  let seed = 194
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 128; i++) {
    let view = c
    for (let j = 0; j < 3; j++) {
      const start = view.start + Math.floor(random() * 0.29 * view.length)
      const end = view.start + view.length - Math.floor(random() * 0.29 * view.length)
      view = sliceClip(view, { start, end }, map, {}, false, true) as MidiClip
      validateProject(newProject(replace(s, view)))
      const old = expose(view, map)
      sameEvents(old, c)
      sameEvents(old.variations![0], c.variations![0])
    }
    const length = Math.round(view.length * (0.35 + random() * 0.95))
    const start = i % 2 ? view.start : view.start + view.length - length
    const scaled = resized(view, start, length, map) as MidiClip
    validateProject(newProject(replace(s, scaled)))
    const expanded = expose(scaled, map)
    const frame = (t: number) => map.exactFrame(expanded.startTick + t)
    const origin = map.exactFrame(view.startTick)
    const width = map.exactFrame(view.startTick + view.lengthTicks) - origin
    const target = (t: number) => start + (length * (map.exactFrame(c.startTick + t) - origin)) / width
    assert.equal(expanded.midiWindow, undefined)
    assert.equal(expanded.notes.length, c.notes.length)
    assert.equal(expanded.controllers.length, c.controllers.length)
    for (const [i, n] of expanded.notes.entries()) {
      const initial = c.notes[i]
      near(frame(n.tick), target(initial.tick), 1e-5)
      near(frame(n.tick + n.duration), target(initial.tick + initial.duration), 1e-5)
    }
    for (const [j, e] of expanded.controllers.entries())
      near(frame(e.tick), target(c.controllers[j].tick), 1e-5)
  }
})

test('Window validation rejects negative extents, forged cut events, reordered or malformed payloads and orphaned variations', () => {
  const { s, c, map } = fixture()
  const part = trim(c, map)
  const cases: ((c: MidiClip) => void)[] = [
    (c) => {
      c.midiWindow!.before = -1
    },
    (c) => {
      c.midiWindow!.after = Infinity
    },
    (c) => {
      c.midiWindow!.after = 0
      c.midiWindow!.before = 0
    },
    (c) => {
      c.midiWindow!.active!.cuts![0].duration = 0
    },
    (c) => {
      c.midiWindow!.active!.cuts![1].id = c.midiWindow!.active!.cuts![0].id
    },
    (c) => {
      c.midiWindow!.active!.cuts![0].tick = 3870
    },
    (c) => {
      c.midiWindow!.active!.notes![0].note.pitch = 133
    },
    (c) => {
      c.midiWindow!.active!.notes![0].note.id = c.notes[0].id
    },
    (c) => {
      c.midiWindow!.active!.notes![0].note.tick = 1491
    },
    (c) => {
      c.midiWindow!.active!.notes![0].index = 99999999
    },
    (c) => {
      c.midiWindow!.active!.controllers![0].event.tick = 1500
    },
    (c) => {
      c.midiWindow!.active!.controllers!.reverse()
    },
    (c) => {
      c.variations![0].midiHidden!.controllers![0].event.smfOrder = -1
    },
    (c) => {
      delete c.midiWindow
    },
  ]
  for (const mutation of cases) {
    const copy = structuredClone(part)
    mutation(copy)
    assert.throws(() => validateProject(newProject(replace(s, copy))), /Invalid mixelry project/)
  }
})

test('Multi-part right-edge previews retain sparse tails and avoid a second copy of visible events', () => {
  const { c, map } = fixture()
  const clips = Array.from({ length: 32 }, (_, i) => {
    const part = { ...c, id: 'part-' + i }
    delete part.variations
    part.notes = Array.from({ length: 512 }, (_, j) => ({
      id: 'note-' + j,
      tick: j * 7.5,
      duration: 6.25,
      channel: j % 16,
      pitch: j % 128,
      velocity: 70,
    }))
    part.controllers = Array.from({ length: 256 }, (_, j) => ({
      tick: j * 15,
      channel: j % 16,
      cc: 21,
      value: j % 128,
    }))
    return part
  })
  const samples: number[] = []
  let last: MidiClip[] = []
  for (let i = 0; i < 31; i++) {
    const t = performance.now()
    last = clips.map((part) => trim(part, map, 0, 3780 - (i % 2) * 60))
    samples.push(performance.now() - t)
  }
  samples.shift()
  samples.sort((a, b) => a - b)
  const tail = last[0].midiWindow!.active!
  assert.equal(tail.notes!.length, 8)
  assert.equal(tail.controllers!.length, 4)
  assert.equal(tail.cuts, undefined)
  assert.equal(last[0].notes.length, 504)
  assert.ok(JSON.stringify(last[0].midiWindow).length < JSON.stringify(clips[0]).length * 0.04)
  for (const [i, view] of last.entries()) sameEvents(expose(view, map), clips[i])
  console.log('32 MIDI trims over 24576 events, ms p50/p95', samples[15].toFixed(2), samples[28].toFixed(2))
})

test('A missing cut ID never recreates a note and manual edits take priority on either edge', () => {
  const { s, c, map } = fixture()
  const piece = trim(c, map)
  piece.notes = piece.notes.filter((n) => n.id !== 'both')
  const left = piece.notes.find((n) => n.id === 'left')!
  Object.assign(left, { pitch: 55, channel: 10, velocity: 120, releaseVelocity: 51 })
  const right = piece.notes.find((n) => n.id === 'right')!
  right.duration = 53.75
  piece.controllers = piece.controllers.filter((e) => e.tick !== 0)
  piece.notes.push({ id: 'added', tick: 111.25, duration: 33, pitch: 46, velocity: 99 })
  validateProject(newProject(replace(s, piece)))
  for (const view of [piece, trim(piece, map, 190, 1620)]) {
    const restored = expose(view, map)
    assert.equal(
      restored.notes.some((n) => n.id === 'both'),
      false,
    )
    assert.deepEqual(
      restored.notes.find((n) => n.id === 'left'),
      { ...left, tick: 821.5, duration: 550.25 },
    )
    assert.equal(restored.notes.find((n) => n.id === 'right')!.duration, 53.75)
    assert.equal(restored.notes.find((n) => n.id === 'added')!.tick, 1071.25)
    assert.equal(
      restored.controllers.some((e) => e.cc === 3),
      false,
    )
  }
})

test('Split halves, partial repeats, silent handles, and a tempo-map edit recover exact boundaries independently', () => {
  const { s, c, map } = fixture(true)
  const cut = map.tickToFrame(5261) + 27
  const split = update(s, (d) => {
    splitAt(d, [c.id], cut, {})
  })
  const [a, b] = split.tracks[0].clips as MidiClip[]
  assert.notEqual(a.id, b.id)
  assert.equal(midiRoom(a, 'end', map), b.length)
  assert.equal(midiRoom(b, 'start', map), a.length)
  for (const piece of [a, b]) {
    const full = expose(piece, map)
    assert.equal(full.length, c.length)
    sameEvents(full, c)
    sameEvents(full.variations![0], c.variations![0])
  }
  const full = expose(a, map)
  const copies = loopParts(full, full.start + full.length + 12000, map, {}, [], 'linked')
  assert.equal(copies.length, 1)
  assert.equal(copies[0].start, c.start + c.length)
  const silent = trim({ ...c, notes: [], controllers: [], variations: [] }, map)
  assert.ok(midiRoom(silent, 'end', map) > 0)
  const altered = update(split, (d) => {
    d.tempo = [{ tick: 0, bpm: 115 }]
    retime(d)
  })
  const fixed = new TempoMap(altered.tempo)
  for (const piece of altered.tracks[0].clips as MidiClip[]) {
    const restored = expose(piece, fixed)
    near(restored.startTick, c.startTick)
    near(restored.lengthTicks, c.lengthTicks)
    sameEvents(restored, c)
    assert.equal(restored.start, fixed.tickToFrame(c.startTick))
  }
  const moved = structuredClone(b)
  moveClip(moved, 0, map)
  assert.equal(midiRoom(moved, 'start', map), 0)
  moveClip(moved, b.start, map, b.startTick)
  sameEvents(expose(moved, map), c)
})

test('Ctrl-stretch retimes both hidden sides and active fragments at exact ramped frame positions', () => {
  const { s, c, map } = fixture(true)
  const piece = sliceClip(
    c,
    { start: c.start + 17081, end: c.start + c.length - 18419 },
    map,
    {},
    false,
    true,
  ) as MidiClip
  for (const [start, length] of [
    [piece.start, piece.length + 15517],
    [piece.start + 11113, piece.length - 11113],
  ]) {
    const moved = resized(piece, start, length, map) as MidiClip
    validateProject(newProject(replace(s, moved)))
    const originalStart = map.exactFrame(piece.startTick)
    const width = map.exactFrame(piece.startTick + piece.lengthTicks) - originalStart
    const target = (tick: number) =>
      start + (length * (map.exactFrame(c.startTick + tick) - originalStart)) / width
    const full = expose(moved, map)
    assert.equal(full.start, Math.round(target(0)))
    assert.equal(full.start + full.length, Math.round(target(c.lengthTicks)))
    assert.equal(full.midiWindow, undefined)
    const frame = (tick: number) => map.exactFrame(full.startTick + tick)
    for (const [actual, initial] of [
      [full, c],
      [full.variations![0], c.variations![0]],
    ]) {
      assert.deepEqual(
        actual.notes.map((n) => n.id),
        initial.notes.map((n) => n.id),
      )
      for (const [i, n] of actual.notes.entries()) {
        const orig = initial.notes[i]
        near(frame(n.tick), target(orig.tick), 1e-5)
        near(frame(n.tick + n.duration), target(orig.tick + orig.duration), 1e-5)
        assert.deepEqual({ ...n, tick: orig.tick, duration: orig.duration }, orig)
      }
      assert.equal(actual.controllers.length, initial.controllers.length)
      for (const [i, e] of actual.controllers.entries())
        near(frame(e.tick), target(initial.controllers[i].tick), 1e-5)
    }
  }
})

test('Sub-tick attacks next to a trim stay outside the active interval after strong compression', () => {
  const { s, c, map } = fixture()
  c.notes = [
    { id: 'tiny', pitch: 29, tick: 960 - 1.5e-7, duration: 1e-7, velocity: 55 },
    { id: 'last', pitch: 86, tick: 3840 - 1.5e-7, duration: 1e-7, velocity: 55 },
  ]
  c.controllers = [
    { tick: 960 - 1.5e-7, cc: 65, channel: 4, value: 78 },
    { tick: 2880 + 1.5e-7, cc: 66, channel: 4, value: 88 },
  ]
  delete c.variations
  const piece = trim(c, map)
  const smaller = resized(piece, piece.start, Math.round(piece.length / 16), map) as MidiClip
  validateProject(newProject(replace(s, smaller)))
  const shortened = sliceClip(
    smaller,
    { start: smaller.start, end: smaller.start + smaller.length - 1 },
    map,
    {},
    false,
    true,
  ) as MidiClip
  assert.equal(shortened.notes.length, 0)
  assert.equal(shortened.controllers.length, 0)
  const restored = expose(shortened, map)
  assert.equal(restored.notes.length, 2)
  assert.equal(restored.controllers.length, 2)
  assert.ok(restored.notes.every((n) => n.duration > 0))
})

test('Left-edge stretch of a split followed by full untrim clears hidden metadata and restores each ID once', async () => {
  const song = songTemplate('Fixed release')
  const c = midiClip(song, 48000, 'Timing', 2)
  c.notes = [
    { id: 'a', tick: 460.25, duration: 220, pitch: 61, velocity: 81, channel: 2 },
    { id: 'b', tick: 3480, duration: 780, pitch: 62, velocity: 80, channel: 2, releaseVelocity: 11 },
    { id: 'c', tick: 4320, duration: 260, pitch: 63, velocity: 67, channel: 3 },
    { id: 'd', tick: 7370, duration: 200, pitch: 64, velocity: 79, channel: 3 },
  ]
  c.controllers = [
    { tick: 120, channel: 2, cc: 7, value: 90 },
    { tick: 4480, channel: 3, cc: 11, value: 76 },
  ]
  c.variations = [
    { name: 'Other', notes: [{ ...c.notes[2], id: 'v1' }], controllers: [{ ...c.controllers[1] }] },
  ]
  const t = newTrack('instrument', 'Trim')
  t.clips = [c]
  song.tracks = [t]
  const map = new TempoMap(song.tempo)
  const split = update(song, (d) => {
    splitAt(d, [c.id], 144000, {})
    d.tracks[0].clips.shift()
  })
  const right = split.tracks[0].clips[0] as MidiClip
  const partial = resized(right, 168000, 72000, map) as MidiClip
  assert.equal(midiRoom(partial, 'start', map), 72000)
  const out = sliceClip(partial, { start: 96000, end: 240000 }, map, {}, false, true) as MidiClip
  assert.deepEqual(
    out.notes.map((n) => n.id),
    ['a', 'b', 'c', 'd'],
  )
  assert.equal(out.notes[0].tick, 345.1875)
  assert.equal(out.notes[1].duration, 585)
  assert.equal(out.controllers[0].tick, 90)
  assert.equal(out.midiWindow, undefined)
  const applied = update(replace(song, partial), (draft) => replaceClip(draft.tracks[0].clips[0], out))
  assert.deepEqual(applied.tracks[0].clips[0], out)
  const doc = newProject(applied)
  validateProject(doc)
  assert.equal((await unpackProject(await packProject(doc, new Map(), false))).project.head, doc.head)
  const stale = { ...partial, ...out, midiWindow: partial.midiWindow }
  assert.throws(() => validateProject(newProject(replace(song, stale))), /duplicate|ID|placement/)
})

test('Pattern switching, independent duplicates, empty takes and linked copies preserve hidden ownership in Immer', () => {
  const { s, c, map } = fixture()
  const piece = trim(c, map)
  piece.group = 'link'
  const song = replace(s, piece)
  const copy = { ...piece, id: 'linked-copy' }
  moveClip(copy, piece.start + piece.length, map)
  song.tracks[0].clips.push(copy)
  const swap = reconcileLinks(
    song,
    update(song, (d) => {
      switchPattern(d.tracks[0].clips[0] as MidiClip, 0, 'switch')
    }),
  )
  validateProject(newProject(swap))
  for (const active of swap.tracks[0].clips as MidiClip[]) sameEvents(expose(active, map), c.variations![0])
  const dup = update(swap, (d) => switchPattern(d.tracks[0].clips[0] as MidiClip, 0, 'duplicate'))
  const unpacked = structuredClone(dup)
  const active = unpacked.tracks[0].clips[0] as MidiClip
  const restored = expose(active, map)
  const original = c.variations![0]
  assert.equal(restored.notes.length, original.notes.length)
  assert.equal(new Set(restored.notes.map((n) => n.id)).size, original.notes.length)
  for (const [i, n] of restored.notes.entries()) {
    assert.notEqual(n.id, original.notes[i].id)
    assert.deepEqual({ ...n, id: original.notes[i].id }, original.notes[i])
  }
  switchPattern(active, 0, 'new')
  assert.deepEqual(expose(active, map).notes, [])
  removeCurrentPattern(active)
  sameEvents(expose(active, map), restored)
  validateProject(newProject(unpacked))
})

test('Live output, engine samples and SMF contain only the visible subset, even when every event is hidden', async () => {
  const { s, c, map } = fixture()
  const piece = trim(c, map)
  const visible = structuredClone(piece)
  delete visible.midiWindow
  delete visible.variations
  const saved = replace(s, piece),
    ordinary = replace(s, visible)
  assert.deepEqual(outputEvents(saved, s.tracks[0].id), outputEvents(ordinary, s.tracks[0].id))
  const encoded = await writeMidi(saved).arrayBuffer()
  assert.deepEqual(encoded, await writeMidi(ordinary).arrayBuffer())
  const back = readMidi(new Uint8Array(encoded))
  const pitches = back.tracks.flatMap((t) =>
    t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes.map((n) => n.pitch) : [])),
  )
  assert.deepEqual(pitches.sort(), piece.notes.map((n) => n.pitch).sort())
  function render(song: Song) {
    const engine = new Renderer(song, {})
    engine.seek(piece.start)
    const out = new Float32Array(48000)
    engine.render(out, new Float32Array(out.length))
    return out
  }
  const audible = render(saved)
  assert.ok(audible.some((x) => x !== 0))
  assert.deepEqual(audible, render(ordinary))
  const blank = trim({ ...c, notes: [c.notes[0]], controllers: [c.controllers[1]] }, map)
  const empty = replace(s, blank)
  assert.deepEqual(outputEvents(empty, s.tracks[0].id), [])
  assert.ok(render(empty).every((v) => v === 0))
  assert.equal(expose(blank, map).notes.length, 1)
})

test('Full and current-only v1/v2 archives reconstruct deleted-edge decisions, independent variations and controllers', async () => {
  const { s, c, map } = fixture(true)
  const piece = trim(c, map)
  piece.notes = piece.notes.filter((n) => n.id !== 'right')
  const project = commit(newProject(s), replace(s, piece), 'Hide MIDI edges')
  for (const full of [false, true]) {
    const target = full ? project : currentOnly(project)
    for (const file of [
      await packProject(project, new Map(), full),
      ...([1, 2] as const).map((v) => new Blob(envelope(target, full, v))),
    ]) {
      const restored = (await unpackProject(file)).project
      assert.deepEqual(restored, target)
      const copy = head(restored).song.tracks[0].clips[0] as MidiClip
      const out = expose(copy, map)
      sameEvents(out, { ...c, notes: c.notes.filter((n) => n.id !== 'right') })
      sameEvents(out.variations![0], c.variations![0])
    }
  }
})
