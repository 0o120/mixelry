import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MidiTake, parseEvent } from '../src/controller'
import { songTemplate, newTrack, newProject } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { MidiJournal } from '../src/midi-journal'
import type { MidiClip } from '../src/model'
import { MidiReplay } from '../src/storage/midi'
import {
  captureClock,
  checkEntries,
  MIDI_BATCH,
  MIDI_CONTEXT_POINTS,
  midiEntry,
  projectMidiClip,
  type MidiEntry,
} from '../src/storage/midiFormat'
import { validateProject } from '../src/storage/validate'

function notes(c: MidiClip) {
  return c.notes.map((n) => ({ ...n, id: '' }))
}
function values(c: MidiClip) {
  return { ...c, id: '', notes: notes(c) }
}

test('MIDI checkpoint replays FIFO releases across packets, velocities, channels, expressive controls and explicit panic', () => {
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 80, ramp: true, endBpm: 185 },
    { tick: 2200, bpm: 100 },
  ]
  const live = new MidiTake('source', 137, song)
  const recovered = new MidiReplay('source', 137, captureClock(song))
  const data = [
    [0x93, 41, 74],
    [0x9e, 41, 9],
    [0xb3, 64, 127],
    [0x93, 41, 26],
    [0x83, 41, 83],
    [0x83, 41, 115],
    [0xe1, 0, 0],
    [0xe1, 127, 127],
    [0xd3, 23],
    [0xa3, 127, 97],
    [0xc4, 41],
    [0x91, 0, 122],
    [0xbe, 123, 0],
    [0xb3, 64, 0],
    [0x9e, 126, 13],
    [0x9e, 126, 0],
  ]
  const entries: MidiEntry[] = []
  for (const [i, bytes] of data.entries()) {
    const frame = 6480 + 4747 * i
    const m = parseEvent(bytes)!
    live.add(m, frame, 0)
    entries.push(midiEntry(m, frame, 0))
  }
  live.release(83001, 0)
  entries.push([83001, 0, 2])
  const last = parseEvent([0x97, 37, 93])!
  live.add(last, 88523)
  entries.push(midiEntry(last, 88523))
  for (let i = 0; i < entries.length; i += 4) recovered.append(entries.slice(i, i + 4))
  const original = live.finish(song, 98389, 0)!
  const { clip } = recovered.finish(98389, 0)
  assert.deepEqual(values(clip), values(original))
  assert.deepEqual(
    clip.notes.slice(0, 3).map((n) => [n.channel, n.velocity, n.releaseVelocity]),
    [
      [3, 74, 83],
      [14, 9, undefined],
      [3, 26, 115],
    ],
  )
  assert.deepEqual(
    clip.controllers.map((c) => [c.cc, c.value]),
    [
      [64, 127],
      [-1, -8192],
      [-1, 8191],
      [-3, 23],
      [255, 97],
      [-2, 41],
      [123, 0],
      [64, 0],
    ],
  )
  const map = new TempoMap(song.tempo)
  assert.deepEqual(
    clip.notes.slice(-3).map((n) => map.tickToFrame(clip.startTick + n.tick + n.duration)),
    [83001, 77685, 98389],
  )
})

test('MIDI checkpoints retain silent traversals, split partial loop holds and fold full passes once', () => {
  const song = songTemplate()
  song.loopEnabled = true
  song.loop = { start: 12000, end: 36000 }
  const one = new MidiReplay('part', 24000, captureClock(song))
  one.append([
    [28800, 0, 0, 1, 85, 31, null],
    [17300, 1, 0, 1, 85, 0, 53],
  ])
  const { clip: split } = one.finish(17600, 1)
  assert.deepEqual(
    split.notes.map((n) => [n.tick, n.duration, n.releaseVelocity]),
    [
      [0, 212, 53],
      [672, 288, undefined],
    ],
  )
  const full = new MidiReplay('part', 30000, captureClock(song))
  full.append([[31800, 0, 0, 4, 68, 8, null]])
  const { clip } = full.finish(34500, 4)
  assert.equal(clip.start, 12000)
  assert.equal(clip.length, 24000)
  assert.deepEqual(
    clip.notes.map((n) => [n.tick, n.duration]),
    [[0, 960]],
  )
  const ordinary = new MidiReplay('part', 30000, captureClock(song))
  ordinary.append([[31800, null, 0, 4, 68, 8, null]])
  assert.equal(ordinary.finish(34500).clip.notes[0].duration, 108)
})

test('Recovering into a changed tempo leaves both maps untouched and preserves project frames through ramps', () => {
  const song = songTemplate('destination')
  song.tempo = [
    { tick: 0, bpm: 153, ramp: true },
    { tick: 1900, bpm: 51.7 },
    { tick: 5143, bpm: 73 },
  ]
  const original = songTemplate('source')
  original.tempo = [
    { tick: 0, bpm: 97, ramp: true, endBpm: 123 },
    { tick: 960, bpm: 124.3, ramp: true },
    { tick: 2100, bpm: 98.3 },
  ]
  const saved = structuredClone([original.tempo, song.tempo])
  const replay = new MidiReplay('recorded', 7104, original)
  replay.append([
    [7104, 0, 0, 14, 29, 101, null],
    [18022, 0, 1, 12, -1, 1393],
    [99474, 0, 0, 14, 29, 0, 73],
  ])
  const { clip, clock } = replay.finish(113085)
  assert.equal(projectMidiClip(clip, clock, original.tempo), clip)
  const placed = projectMidiClip(clip, clock, song.tempo)
  const dest = new TempoMap(song.tempo)
  const frame = (t: number) => dest.tickToFrame(placed.startTick + t)
  assert.equal(frame(placed.notes[0].tick), 7104)
  assert.equal(frame(placed.notes[0].tick + placed.notes[0].duration), 99474)
  assert.equal(frame(placed.controllers[0].tick), 18022)
  assert.equal(frame(placed.lengthTicks), 113085)
  assert.deepEqual([original.tempo, song.tempo], saved)
  const track = newTrack('instrument', 'Recovered')
  track.clips.push(placed)
  song.tracks.push(track)
  validateProject(newProject(song))
})

test('MIDI recovery rejects invalid frames, controls, passes, packet sizes and clock data', () => {
  const bad: unknown[] = [
    null,
    {},
    [],
    [1.2, 0, 2],
    [-1, 0, 2],
    [3, null, 2, 4],
    [12, -1, 2],
    [1, 0, 7],
    [0, 1, 0, 16, 75, 97, null],
    [0, 1, 0, 0, 71, 128, null],
    [0, 1, 0, 1, 67, 99, -1],
    [0, 1, 0, 0, 128, 10, null],
    [2, null, 1, 7, -4, 9],
    [2, null, 1, 7, 256, 9],
    [2, null, 1, 7, -1, 8192],
    [2, null, 1, 7, -1, -8193],
    [2, null, 1, 5, 255, 128],
    [2, null, 1, 0, -2, Number.NaN],
  ]
  for (const row of bad) assert.throws(() => checkEntries([row as MidiEntry]), /MIDI/)
  assert.throws(() => checkEntries(Array(MIDI_BATCH + 1).fill([0, 0, 2])), /size/)
  assert.throws(() => captureClock({ ...songTemplate(), keys: Array(MIDI_CONTEXT_POINTS).fill({}) }), /size/)
  assert.throws(
    () => new MidiReplay('test', 12, { ...songTemplate(), tempo: [{ tick: 0, bpm: 0 }] }),
    /tempo/,
  )
  assert.throws(
    () => new MidiReplay('test', 12, { ...songTemplate(), meters: [{ tick: 0, beats: 0, unit: 4 }] }),
    /meter/,
  )
  assert.throws(() => new MidiReplay('test', 12, songTemplate()).finish(2800), /no recoverable/)
})

test('Only numeric MIDI and clock fields cross the worker boundary', () => {
  const song = songTemplate('PRIVATE')
  Object.assign(song.tempo[0], { port: 'PRIVATE' })
  Object.assign(song.meters[0], { id: 'PRIVATE' })
  Object.assign(song.loop, { user: 'PRIVATE' })
  song.keys = [{ tick: 0, fifths: -3, minor: true }]
  Object.assign(song.keys[0], { device: 'PRIVATE' })
  const event = Object.assign(parseEvent([0x81, 88, 12])!, { device: 'PRIVATE', id: 'PRIVATE' })
  const packet = midiEntry(event, 13, 2)
  const clock = captureClock(song)
  song.loop.start = 314
  song.tempo[0].bpm = 89
  assert.equal(clock.loop.start, 0)
  assert.equal(clock.tempo[0].bpm, 120)
  assert.deepEqual(packet, [13, 2, 0, 1, 88, 0, 12])
  assert.ok(!JSON.stringify({ packet, clock }).includes('PRIVATE'))
})

test('An empty take never opens storage. Overflow disables only recovery, warns once and never drops a middle packet', async () => {
  const warnings: string[] = []
  const config = {
    song: songTemplate(),
    start: 0,
    trackId: 'part',
    projectId: 'project',
    cursor: () => 42,
    warn: (v: string) => warnings.push(v),
  }
  const empty = new MidiJournal(config)
  assert.equal(empty.checkpoint, 'waiting')
  empty.add({ kind: 'note', channel: 0, pitch: 60, velocity: 0 }, 0)
  empty.release(1)
  assert.equal(empty.checkpoint, 'waiting')
  await empty.seal(240, 0)
  await empty.discard()
  assert.deepEqual(warnings, [])
  const busy = new MidiJournal(config)
  await assert.rejects(busy.discard(), /Stop/)
  const event = parseEvent([0xb0, 9, 3])!
  busy.add(event, 0, 0)
  assert.equal(busy.checkpoint, 'pending')
  for (let i = 1; i < 9000; i++) busy.add(event, i, 0)
  assert.equal(busy.checkpoint, 'unavailable')
  await Promise.all([busy.seal(9100), busy.seal(9120)])
  await busy.discard()
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /queue is full/)
})
