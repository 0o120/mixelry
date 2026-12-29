import assert from 'node:assert/strict'
import { test } from 'node:test'
import { head, midiClip, newProject, newTrack, sliceClip, songTemplate, update } from '../src/domain'
import { chase, outputEvents } from '../src/controller'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { expandMidiRoutes } from '../src/engine/midi-route'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { Midi } from '../src/midi'
import type { Studio } from '../src/studio'
import {
  addLibrary,
  assignTechnique,
  bakeMidi,
  removeLibrary,
  selectLibrary,
  techniquePlans,
  updateRule,
} from '../src/articulations/project'
import { resolveTrack } from '../src/articulations/resolve'
import { validateArticulations, type TechniqueRule } from '../src/articulations/state'
import { readMidi, writeMidi } from '../src/smf'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import type { MidiClip, Song } from '../src/model'

function fixture() {
  const song = songTemplate('Technique probe')
  const track = newTrack('instrument', 'Test instrument')
  const clip = midiClip(song, 0, 'Intent', 2)
  clip.notes = [
    { id: 'one', tick: 0, pitch: 66, duration: 1720, velocity: 75, channel: 1, releaseVelocity: 13 },
    { id: 'two', tick: 2400, pitch: 61, duration: 1500, velocity: 77, channel: 1, releaseVelocity: 42 },
    { id: 'three', tick: 4100, pitch: 42, duration: 770, velocity: 82, channel: 1 },
    { id: 'last', tick: 6100, pitch: 77, duration: 370, velocity: 99, channel: 1 },
  ]
  track.clips = [clip]
  song.tracks = [track]
  assignTechnique(song, clip.id, ['one'], 'Short')
  assignTechnique(song, clip.id, ['two'], 'Legato')
  assignTechnique(song, clip.id, ['three'], 'Muted')
  assignTechnique(song, clip.id, ['last'], 'Unmapped')
  const first = addLibrary(song, track.id, 'First')
  const key: TechniqueRule = {
    type: 'key',
    name: 'short',
    pitch: 18,
    velocity: 103,
    leadTicks: 30,
    gateTicks: 24,
    channel: 6,
  }
  updateRule(song, track.id, key)
  updateRule(song, track.id, { type: 'cc', name: 'Legato', cc: 74, value: 42, leadTicks: 9 })
  updateRule(song, track.id, { type: 'channel', name: 'Muted', channel: 9 })
  const second = addLibrary(song, track.id, 'Second')
  updateRule(song, track.id, { ...key, pitch: 32, velocity: 49 })
  selectLibrary(song, track.id, first)
  return { song, track, clip, first, second, key }
}
function notes(song: Song) {
  return song.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])))
}
function controllers(song: Song) {
  return song.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.controllers : [])))
}
function render(song: Song) {
  const left = new Float32Array(48000)
  new Renderer(song, {}).render(left, new Float32Array(left.length))
  return left
}

test('Intent remains musical data across library changes, plain SMF, baked events and both history modes', async () => {
  const { song, track, clip, first, second } = fixture()
  const written = structuredClone(clip)
  const musical = readMidi(new Uint8Array(await writeMidi(song).arrayBuffer()))
  assert.deepEqual(
    notes(musical).map((n) => [n.pitch, n.channel]),
    [
      [66, 1],
      [61, 1],
      [42, 1],
      [77, 1],
    ],
  )
  assert.equal(controllers(musical).length, 0)
  const file = readMidi(new Uint8Array(await bakeMidi(song).arrayBuffer()))
  assert.deepEqual(
    notes(file).map((n) => [n.pitch, n.channel]),
    [
      [18, 6],
      [66, 1],
      [61, 1],
      [42, 9],
      [77, 1],
    ],
  )
  assert.equal(notes(file)[0].duration, 24)
  assert.equal(notes(file)[0].velocity, 103)
  assert.deepEqual(
    controllers(file).map((c) => [c.tick, c.cc, c.value, c.channel]),
    [[2391, 74, 42, 1]],
  )
  const alternate = update(song, (s) => selectLibrary(s, track.id, second))
  const changed = readMidi(new Uint8Array(await bakeMidi(alternate).arrayBuffer()))
  assert.deepEqual(
    notes(changed).map((n) => n.pitch),
    [32, 66, 61, 42, 77],
  )
  assert.equal(controllers(changed).length, 0)
  assert.equal(mixerMoves(song, alternate), undefined)
  assert.equal(sameRenderState(song, alternate), false)
  assert.deepEqual(clip, written)
  const absent = update(song, (s) => selectLibrary(s, track.id, ''))
  assert.deepEqual(await bakeMidi(absent).arrayBuffer(), await writeMidi(absent).arrayBuffer())
  assert.equal(notes(expandMidiRoutes(absent)).length, 4)
  for (const full of [false, true]) {
    const restored = head(
      (await unpackProject(await packProject(newProject(song), new Map(), full))).project,
    ).song
    assert.deepEqual(restored, song)
    assert.equal(restored.tracks[0].instrument!.techniques!.active, first)
    assert.deepEqual(await bakeMidi(restored).arrayBuffer(), await bakeMidi(song).arrayBuffer())
  }
})

test('The software renderer never receives switch notes; CC mapping controls actual samples and comparison is repeatable', () => {
  const { song, track, clip, second } = fixture()
  selectLibrary(song, track.id, second)
  const source = techniquePlans(song, track, clip)
  assert.deepEqual(render(source.plain), render(source.solo))
  assert.deepEqual(notes(expandMidiRoutes(source.solo)), clip.notes)
  updateRule(song, track.id, { type: 'cc', name: 'Short', cc: 11, value: 0, leadTicks: 0 })
  const muted = techniquePlans(song, track, clip)
  const raw = render(muted.plain)
  const controlled = render(muted.solo)
  assert.ok(raw.some((v) => Math.abs(v) > 0.001))
  assert.ok(controlled.every((v) => v === 0))
  assert.deepEqual(render(muted.solo), controlled)
  const resolved = expandMidiRoutes(song)
  assert.equal(expandMidiRoutes(resolved), resolved)
  assert.equal(controllers(resolved).length, 1)
  const renamed = update(song, (s) => {
    s.tracks[0].instrument!.techniques!.libraries[1].rules[0].name = 'Another'
  })
  assert.equal(sameRenderState(song, renamed), false)
})

test('Opted-in output switches precede attacks; chase restores a released selector, active notes and expression without holding a low key', () => {
  const { song, track, second } = fixture()
  const plain = outputEvents(song, track.id)
  assert.equal(
    plain.some((e) => e.switchKey),
    false,
  )
  const active = outputEvents(song, track.id, true)
  assert.deepEqual(
    active.slice(0, 3).map((e) => [e.frame, e.data]),
    [
      [0, [0x96, 18, 103]],
      [0, [0x91, 66, 75]],
      [600, [0x86, 18, 0]],
    ],
  )
  assert.deepEqual(chase(active, 12000), [
    [0x96, 18, 103],
    [0x86, 18, 0],
    [0x91, 66, 75],
  ])
  assert.deepEqual(chase(active, 61000), [
    [0xb1, 74, 42],
    [0x91, 61, 77],
  ])
  assert.deepEqual(chase(active, 48000), [])
  assert.deepEqual(chase(active, 0), [])
  selectLibrary(song, track.id, second)
  assert.deepEqual(chase(outputEvents(song, track.id, true), 12000), [
    [0x96, 32, 49],
    [0x86, 32, 0],
    [0x91, 66, 75],
  ])
  removeLibrary(song, track.id)
  assert.deepEqual(outputEvents(song, track.id, true), plain)
  assert.deepEqual(
    chase(
      [
        { frame: 1, order: 0, data: [0x91, 55, 71] },
        { frame: 2, order: 1, data: [0x91, 55, 0] },
      ],
      3,
    ),
    [],
  )
})

test('One switch per simultaneous selection, no conflicting keys or overlap with the musical channel, valid gate releases before changes', () => {
  const { song, track, key, clip } = fixture()
  clip.notes.push({ ...clip.notes[0], id: 'same', pitch: 69 })
  assert.equal(resolveTrack(track, 'external').keys.length, 1)
  clip.notes.push({ ...clip.notes[0], id: 'different', technique: 'Other' })
  updateRule(song, track.id, { ...key, name: 'Other', pitch: 19 })
  assert.throws(() => outputEvents(song, track.id, true), /Simultaneous/)
  assert.throws(() => bakeMidi(song), /Simultaneous/)
  assert.equal(notes(expandMidiRoutes(song)).length, 6)
  clip.notes.at(-1)!.tick = 7
  const scheduled = resolveTrack(track, 'external').keys
  assert.ok(scheduled[0].end <= scheduled[1].start)
  assert.ok(scheduled.every((k) => k.start < k.end && k.start <= k.target))
  updateRule(song, track.id, { ...key, pitch: 66, channel: 1 })
  assert.throws(() => bakeMidi(song), /musical key/)
  assert.equal(
    outputEvents(song, track.id).some((e) => e.switchKey),
    false,
  )
})

test('Malformed rules, orphan profiles and invalid hidden techniques are rejected even when the affected part is cropped', () => {
  const { song, track, clip } = fixture()
  const valid = track.instrument!.techniques!
  for (const patch of [
    { pitch: -1 },
    { pitch: 128 },
    { velocity: 0 },
    { leadTicks: 5000 },
    { gateTicks: 0 },
    { channel: 16 },
    { name: ' ' },
    { type: 'unknown' },
    { type: 'cc', cc: 120, value: 0 },
  ]) {
    const copy = structuredClone(song)
    Object.assign(copy.tracks[0].instrument!.techniques!.libraries[0].rules[0], patch)
    assert.throws(() => validateProject(newProject(copy)), /articulation/)
  }
  valid.active = 'missing'
  assert.throws(() => validateArticulations(song), /library/)
  delete valid.active
  const view = sliceClip(
    clip,
    { start: 0, end: 64000 },
    new TempoMap(song.tempo),
    {},
    false,
    true,
  ) as MidiClip
  track.clips = [view]
  validateProject(newProject(song))
  view.midiWindow!.active!.notes![0].note.technique = ' '.repeat(67)
  assert.throws(() => validateArticulations(song), /note technique/)
})

test('Virtual port queues release held switches before a library change, loop, panic, output replacement and consent reset', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let pulse: () => void = () => {}
  const host = Object.assign(new EventTarget(), {
    setInterval(fn: () => void) {
      pulse = fn
      return 17
    },
    clearInterval() {},
    clearTimeout() {},
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: host })
  try {
    const { song, track, first, second } = fixture()
    for (const lib of track.instrument!.techniques!.libraries) {
      for (const rule of lib.rules) if (rule.type === 'key') rule.gateTicks = 960
    }
    song.loopEnabled = true
    song.loop = { start: 0, end: 18000 }
    let frame = 0,
      pass = 0
    const u = {
      song,
      project: { id: 'project' },
      trackId: track.id,
      playing: false,
      notify() {},
      warn(e: unknown) {
        throw Error(String(e))
      },
      transport: { playing: true, recordPosition: () => ({ frame, pass }), panic() {} },
      live: { releasePads() {} },
      scrub: { active: false },
    }
    const midi = new Midi(u as unknown as Studio)
    function port() {
      const messages: number[][] = []
      return {
        state: 'connected',
        messages,
        open: async () => {},
        close: async () => {},
        clear() {},
        send(data: number[]) {
          messages.push([...data])
        },
      }
    }
    const a = port(),
      b = port(),
      uncancellable = { ...port(), clear: undefined }
    midi.access = {
      inputs: new Map(),
      outputs: new Map<string, unknown>([
        ['first', a],
        ['next', b],
        ['unsafe', uncancellable],
      ]),
    } as unknown as MIDIAccess
    midi.output = 'first'
    await midi.connect()
    midi.startOutput()
    const switches = (p: ReturnType<typeof port>) => p.messages.filter((v) => [0x96, 0x86].includes(v[0]))
    assert.deepEqual(switches(a), [])
    midi.setTechniques(true)
    pulse()
    assert.deepEqual(switches(a), [[0x96, 18, 103]])
    u.song = update(u.song, (d) => selectLibrary(d, track.id, second))
    frame = 700
    pulse()
    assert.deepEqual(switches(a).slice(-3), [
      [0x86, 18, 0],
      [0x96, 32, 49],
      [0x86, 32, 0],
    ])
    frame = 0
    pass++
    pulse()
    pass++
    pulse()
    assert.deepEqual(switches(a).slice(-3), [
      [0x96, 32, 49],
      [0x86, 32, 0],
      [0x96, 32, 49],
    ])
    midi.panic()
    assert.deepEqual(switches(a).at(-1), [0x86, 32, 0])
    u.song = update(u.song, (d) => selectLibrary(d, track.id, first))
    pulse()
    assert.deepEqual(switches(a).at(-1), [0x96, 18, 103])
    midi.output = 'next'
    await midi.connect()
    assert.deepEqual(switches(a).at(-1), [0x86, 18, 0])
    assert.equal(midi.techniquesEnabled, false)
    midi.startOutput()
    assert.deepEqual(switches(b), [])
    midi.setTechniques(true)
    pulse()
    midi.resetTechniques()
    assert.deepEqual(switches(b), [
      [0x96, 18, 103],
      [0x86, 18, 0],
    ])
    assert.equal(midi.techniquesEnabled, false)
    midi.output = 'unsafe'
    await midi.connect()
    midi.setTechniques(true)
    assert.equal(midi.techniquesEnabled, false)
    midi.disconnect()
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
