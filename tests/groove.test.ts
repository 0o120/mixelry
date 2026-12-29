import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newTrack, midiClip, newProject, songTemplate, head, update, commit } from '../src/domain'
import { outputEvents } from '../src/controller'
import { loopParts } from '../src/edge-loops'
import { Renderer } from '../src/engine/render'
import { estimateResources } from '../src/engine/resources'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { expandMidiRoutes, routedClips } from '../src/engine/midi-route'
import { TempoMap } from '../src/engine/time'
import { groovePattern } from '../src/analysis/musical/grid'
import {
  addTemplate,
  assignGroove,
  deleteTemplate,
  editChain,
  insertPrint,
  measureGroove,
  newStep,
  printedPart,
  references,
  template,
} from '../src/groove/project'
import { realizeNoteChains, realizePart } from '../src/groove/realize'
import { grooveLibrary, validateGrooves, type NoteStep } from '../src/groove/state'
import type { MidiClip, Song } from '../src/model'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import { readMidi, writeMidi } from '../src/smf'

function fixture() {
  const song = songTemplate('Groove tests')
  const a = newTrack('instrument', 'Source')
  const b = newTrack('instrument', 'First part')
  const c = newTrack('instrument', 'Second part')
  function part(name: string, source = false) {
    const clip = midiClip(song, 0, name, 2)
    clip.notes = Array.from({ length: 32 }, (_, i) => ({
      id: 'event-' + i,
      tick: i * 240 + (source ? (i % 2 ? 19.75 : 4.125) : 3.375),
      duration: 110.25,
      pitch: 36 + (i % 4) * 13,
      velocity: source ? (i % 2 ? 114 : 78) : 84,
      channel: i % 3,
      releaseVelocity: 22 + i,
      probability: 1,
    }))
    clip.controllers = [
      { tick: 173.125, channel: 1, cc: 74, value: 118 },
      { tick: 719.25, channel: 1, cc: 11, value: 78 },
    ]
    return clip
  }
  const source = part('Measurement', true)
  const first = part('One'),
    second = part('Two')
  a.muted = true
  a.clips = [source]
  b.clips = [first]
  c.clips = [second]
  song.tracks = [a, b, c]
  const groove = template('Offset test', 'midi', 240, measureGroove(source, song.meters, 240, 1))
  addTemplate(song, groove)
  return { song, a, b, c, source, first, second, groove }
}
function get(song: Song, index = 1) {
  return song.tracks[index].clips[0] as MidiClip
}
function render(song: Song) {
  const engine = new Renderer(song, {})
  const left = new Float32Array(48000),
    right = new Float32Array(left.length)
  engine.render(left, right)
  return { left, right }
}

test('Named timing and velocity affect multiple parts with independent mix, shared depth and exact zero identity', () => {
  const { song, source, first, second, groove } = fixture()
  const original = structuredClone([source, first, second])
  assert.equal(groove.slots.length, 16)
  assert.deepEqual(groove.slots.slice(0, 2), [
    { ticks: 4.125, velocity: 78, hits: 2 },
    { ticks: 19.75, velocity: 114, hits: 2 },
  ])
  assignGroove(song, [first.id], groove.id)
  assignGroove(song, [second.id], groove.id, 0.5, 0.2)
  assignGroove(song, [first.id, second.id], groove.id)
  assert.equal(references(song, groove.id), 2)
  const active = realizeNoteChains(song)
  assert.equal(get(active).notes[1].tick, 259.75)
  assert.equal(get(active).notes[1].velocity, 114)
  assert.equal(get(active, 2).notes[1].tick, 251.5625)
  assert.equal(get(active, 2).notes[1].velocity, 90)
  assert.equal(get(active).controllers, first.controllers)
  assert.equal(get(active).notes[1].id, first.notes[1].id)
  assert.equal(get(active).notes[1].releaseVelocity, first.notes[1].releaseVelocity)
  assert.deepEqual(
    [source.notes, first.notes, second.notes],
    original.map((c) => c.notes),
  )
  const half = update(song, (s) => {
    s.grooves![0].depth = 0.5
  })
  const h = realizeNoteChains(half)
  assert.equal(get(h).notes[1].tick, 251.5625)
  assert.equal(get(h, 2).notes[1].tick, 247.46875)
  assert.equal(get(h, 2).notes[1].velocity, 87)
  assert.equal(mixerMoves(song, half), undefined)
  assert.equal(sameRenderState(song, half), false)
  const zero = update(half, (s) => {
    s.grooves![0].depth = 0
  })
  const bypassed = realizeNoteChains(zero)
  for (const index of [1, 2]) {
    assert.equal(get(bypassed, index).notes, get(zero, index).notes)
    assert.equal(get(bypassed, index).controllers, get(zero, index).controllers)
    assert.deepEqual(get(bypassed, index).notes, original[index].notes)
  }
})

test('Onset templates use native measured residuals while empty subdivisions stay unchanged', () => {
  const { song, first } = fixture()
  const onsets = [
    { frame: 200, strength: 0.4 },
    { frame: 6500, strength: 0.87 },
  ]
  const slots = groovePattern(onsets, [0, 24000, 48000, 72000], 120)
  const g = template('Measured transients', 'audio', 240, slots)
  addTemplate(song, g)
  assignGroove(song, [first.id], g.id)
  const clip = get(expandMidiRoutes(song))
  assert.ok(Math.abs(clip.notes[0].tick - 8) < 1e-9)
  assert.equal(clip.notes[0].velocity, 51)
  assert.ok(Math.abs(clip.notes[1].tick - 260) < 1e-9)
  assert.equal(clip.notes[1].velocity, 110)
  assert.deepEqual(clip.notes[2], first.notes[2])
  assert.throws(() => template('No hits', 'audio', 240, groovePattern([], [0, 24000], 120)), /No attacks/)
})

test('Ordered steps and per-step bypass are reversible. Identical seeds recover exact timing after looping and reopening', async () => {
  const { song, first } = fixture()
  const quantize: NoteStep = { type: 'quantize', stepTicks: 240, strength: 1 }
  const swing: NoteStep = { type: 'swing', stepTicks: 240, amount: 0.25 }
  first.noteChain = { seed: 103, steps: [quantize, swing] }
  assert.equal(get(expandMidiRoutes(song)).notes[1].tick, 300)
  first.noteChain.steps.reverse()
  assert.equal(get(expandMidiRoutes(song)).notes[1].tick, 240)
  quantize.bypass = true
  assert.equal(get(expandMidiRoutes(song)).notes[1].tick, 303.375)
  first.noteChain.bypass = true
  assert.equal(get(expandMidiRoutes(song)).notes, first.notes)
  first.noteChain.bypass = false
  first.noteChain.steps.push(newStep('humanize'), newStep('ratchet'))
  const old = structuredClone(song)
  const expected = get(expandMidiRoutes(song))
  assert.deepEqual(song, old)
  assert.equal(expected.notes.length, 64)
  assert.deepEqual(realizePart(first, grooveLibrary(song.grooves)).notes, expected.notes)
  const duplicate = loopParts(
    first,
    first.length * 2,
    new TempoMap(song.tempo),
    {},
    [],
    'same',
  )[0] as MidiClip
  assert.deepEqual(realizePart(duplicate, grooveLibrary(song.grooves)).notes, expected.notes)
  const other = structuredClone(song)
  get(other).noteChain!.seed++
  assert.notDeepEqual(get(expandMidiRoutes(other)).notes, expected.notes)
  const project = commit(newProject(song), other, 'Seed')
  for (const full of [true, false]) {
    const saved = await unpackProject(await packProject(project, new Map(), full))
    assert.deepEqual(get(head(saved.project).song).noteChain, get(other).noteChain)
    assert.deepEqual(
      get(expandMidiRoutes(head(saved.project).song)).notes,
      get(expandMidiRoutes(other)).notes,
    )
    if (full) assert.deepEqual(get(expandMidiRoutes(saved.project.revisions[0].song)).notes, expected.notes)
  }
})

test('Printing a generated part is sample-identical to the active chain and cannot run it twice in MIDI routes or SMF', async () => {
  const { song, first, second, groove, b, c } = fixture()
  song.tempo = [
    { tick: 0, bpm: 89, ramp: true, endBpm: 144 },
    { tick: 3840, bpm: 105 },
  ]
  c.midiInput = { trackId: b.id, transpose: -3, velocity: 0.8 }
  c.clips = []
  assignGroove(song, [first.id], groove.id)
  editChain(song, first.id, (chain) => {
    chain.steps.push(newStep('humanize'), newStep('chord'), newStep('echo'))
  })
  const original = structuredClone(song)
  const expanded = expandMidiRoutes(song)
  assert.equal(expandMidiRoutes(expanded), expanded)
  const result = get(expanded)
  assert.ok(estimateResources(song, {}).notes >= result.notes.length)
  const routed = routedClips(song, c.id)[0]
  assert.equal(routed.notes.length, result.notes.length)
  assert.equal(routed.noteChain, undefined)
  assert.ok(result.notes.length > first.notes.length * 4)
  const copy = printedPart(song, first)
  assert.equal(copy.noteChain, undefined)
  assert.equal(copy.midiWindow, undefined)
  assert.deepEqual(copy.notes, result.notes)
  assert.equal(new Set(copy.notes.map((n) => n.id)).size, copy.notes.length)
  const committed = update(song, (s) => insertPrint(s, first.id, copy))
  validateProject(newProject(committed))
  assert.equal(get(committed).muted, true)
  assert.equal(get(expandMidiRoutes(committed)).notes, first.notes)
  assert.deepEqual(song, original)
  assert.deepEqual(get(committed).notes, first.notes)
  assert.deepEqual(outputEvents(committed, b.id), outputEvents(song, b.id))
  assert.deepEqual(outputEvents(committed, c.id), outputEvents(song, c.id))
  const dry = render(song),
    wet = render(committed)
  assert.ok(dry.left.some((v) => v !== 0))
  assert.deepEqual(wet, dry)
  const smf = await writeMidi(song).arrayBuffer()
  assert.deepEqual(await writeMidi(committed).arrayBuffer(), smf)
  assert.equal(readMidi(new Uint8Array(smf)).tracks.length, 3)
  assert.deepEqual(second.controllers, first.controllers)
})

test('Generator combinations are bounded, distinct, deterministic and preserve MIDI ranges', () => {
  const { song, first } = fixture()
  for (const effect of [
    'quantize',
    'swing',
    'transpose',
    'humanize',
    'ratchet',
    'chord',
    'arpeggio',
    'echo',
  ] as const) {
    first.noteChain = { steps: [newStep(effect)], seed: 790 }
    const result = get(expandMidiRoutes(song))
    assert.equal(result.noteChain, undefined)
    assert.equal(result.controllers, first.controllers)
    assert.ok(
      result.notes.every(
        (n) =>
          n.pitch >= 0 &&
          n.pitch <= 127 &&
          n.velocity >= 1 &&
          n.velocity <= 127 &&
          n.tick >= 0 &&
          n.duration > 0 &&
          n.tick + n.duration <= result.lengthTicks + 1e-8,
      ),
    )
    assert.deepEqual(result.notes, get(expandMidiRoutes(song)).notes)
    assert.equal(new Set(result.notes.map((n) => n.id)).size, result.notes.length)
  }
  first.noteChain = { seed: 123, steps: Array.from({ length: 5 }, () => ({ type: 'ratchet', count: 16 })) }
  assert.throws(() => validateGrooves(song), /too many events/)
  assert.throws(() => expandMidiRoutes(song), /too many events/)
})

test('Template references in hidden playlists and frozen material block deletion and unknown or malformed operations fail closed', () => {
  const { song, first, b, groove } = fixture()
  assignGroove(song, [first.id], groove.id)
  b.clips = []
  b.playlists = [{ id: 'stored', name: 'Hidden', clips: [first] }]
  validateProject(newProject(song))
  assert.throws(() => deleteTemplate(song, groove.id), /assigned/)
  const hidden = structuredClone(song)
  delete hidden.grooves
  assert.throws(() => validateProject(newProject(hidden)), /template reference/)
  b.playlists = []
  b.kind = 'audio'
  b.frozen = { kind: 'instrument', clips: [first], effects: [], automation: [], instrument: b.instrument }
  delete b.instrument
  assert.throws(() => deleteTemplate(song, groove.id), /assigned/)
  for (const step of [
    { type: 'bad' },
    { type: 'ratchet', count: 0 },
    { type: 'chord', intervals: [4, 4] },
    { type: 'swing', amount: 2, stepTicks: 20 },
    { type: 'echo', decay: 2, count: 2, stepTicks: 0 },
    { type: 'groove', templateId: groove.id, timing: 1.1, velocity: 1 },
  ]) {
    const bad = structuredClone(song)
    const c = bad.tracks[1].frozen!.clips[0] as MidiClip
    c.noteChain!.steps[0] = step as NoteStep
    assert.throws(() => validateGrooves(bad))
  }
  delete first.noteChain
  deleteTemplate(song, groove.id)
  assert.equal(song.grooves, undefined)
})
