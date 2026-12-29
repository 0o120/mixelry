import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commit, head, midiClip, newProject, newTrack, songTemplate, update } from '../src/domain'
import { outputEvents } from '../src/controller'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { expandMidiRoutes, routedClips } from '../src/engine/midi-route'
import { Renderer } from '../src/engine/render'
import { insertPrint } from '../src/groove/project'
import {
  editChord,
  harmonyPrint,
  overrideNotes,
  proposed,
  removeChord,
  setFollow,
  writtenHarmony,
} from '../src/harmony/project'
import { chordIndex, chordLabel, followPart, realizeHarmony } from '../src/harmony/resolve'
import { qualities, validateHarmony, type Quality, type ChordChange } from '../src/harmony/state'
import type { MidiClip, Song } from '../src/model'
import { Score } from '../src/score/notation'
import { readMidi, writeMidi } from '../src/smf'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'

function source() {
  const s = songTemplate('Harmonic placement')
  s.tempo = [
    { tick: 0, bpm: 95, ramp: true, endBpm: 161 },
    { tick: 3840, bpm: 120 },
  ]
  s.meters.push({ tick: 3840, beats: 3, unit: 4 }, { tick: 6720, beats: 5, unit: 8 })
  for (const [i, name] of ['Bass', 'Keys', 'Melody', 'Drums'].entries()) {
    const t = newTrack('instrument', name, i)
    if (i === 3) t.instrument = { type: 'drums', params: {} }
    const c = midiClip(s, 0, name + ' part', 3)
    const add = (pitch: number, tick: number, duration = 320.75) => {
      c.notes.push({
        id: 'note-' + c.notes.length,
        pitch,
        tick,
        duration,
        channel: i,
        velocity: 78,
        releaseVelocity: 56,
      })
    }
    add([40, 65, 74, 36][i], 140.25)
    if (i === 1) {
      for (const [j, p] of [60, 64, 67].entries()) add(p, 960.125 + j * 3, 3112.875)
    } else add([36, 0, 77, 42][i], 960.125, 3240.25)
    add([44, 61, 72, 38][i], 4431.625)
    add([39, 68, 67, 46][i], 6800)
    c.controllers = [{ tick: 964.25, channel: i, cc: 11, value: 83 }]
    t.clips = [c]
    s.tracks.push(t)
  }
  s.chords = [
    { id: 'first', tick: 960, root: 0, quality: 'major', inversion: 0 },
    { id: 'middle', tick: 3840, root: 2, quality: 'minor', inversion: 1 },
    { id: 'stop', tick: 6720, root: 0, quality: 'none', inversion: 0 },
  ]
  setFollow(s, part(s, 0).id, { mode: 'bass' })
  setFollow(s, part(s, 1).id, { mode: 'voicing', spread: 16 })
  setFollow(s, part(s, 2).id, { mode: 'fixed' })
  part(s, 3).harmony = { mode: 'voicing' }
  return s
}
function part(s: Song, t: number) {
  return s.tracks[t].clips[0] as MidiClip
}
function pitches(s: Song, t: number) {
  return part(s, t).notes.map((n) => n.pitch)
}
function render(s: Song) {
  const l = new Float32Array(98000),
    r = new Float32Array(l.length)
  new Renderer(s, {}).render(l, r)
  return { l, r }
}

test('Changing one chord remaps bass and keys while drums, fixed melody, pickup and sustained attacks remain intact', () => {
  const s = source(),
    before = structuredClone(s)
  const first = realizeHarmony(s)
  const changed = update(s, (d) =>
    editChord(d, { ...d.chords![0], root: 2, quality: 'minor', inversion: 1 }, true),
  )
  const heard = expandMidiRoutes(changed)
  assert.equal(chordLabel(changed.chords![0]), 'Dm/F')
  assert.deepEqual(pitches(first, 0), [40, 36, 38, 39])
  assert.deepEqual(pitches(heard, 0), [40, 38, 38, 39])
  assert.deepEqual(pitches(first, 1).slice(1, 4), [60, 64, 67])
  assert.deepEqual(pitches(heard, 1).slice(1, 4), [65, 69, 74])
  assert.deepEqual(part(heard, 1).notes[0], part(s, 1).notes[0])
  for (const index of [2, 3]) {
    assert.equal(part(heard, index).notes, part(changed, index).notes)
    assert.deepEqual(pitches(heard, index), pitches(s, index))
  }
  for (const i of [0, 1]) {
    assert.deepEqual(part(heard, i).controllers, part(s, i).controllers)
    assert.deepEqual(
      part(heard, i).notes.map(({ pitch: _p, ...n }) => n),
      part(s, i).notes.map(({ pitch: _p, ...n }) => n),
    )
  }
  assert.deepEqual(s, before)
  assert.equal(mixerMoves(s, changed), undefined)
  assert.equal(sameRenderState(s, changed), false)
  const inversion = update(changed, (d) => setFollow(d, part(d, 0).id, { mode: 'bass', bass: 'inversion' }))
  assert.equal(pitches(realizeHarmony(inversion), 0)[1], 41)
  assert.deepEqual(pitches(expandMidiRoutes(writtenHarmony(changed)), 0), pitches(s, 0))
  assert.equal(expandMidiRoutes(heard), heard)
})

test('Exact chord boundaries, manual pitch overrides, staggered voicings and bypass preserve the written notes', () => {
  const s = source()
  const c = part(s, 1)
  editChord(s, { id: 'new', tick: 960.125, root: 7, quality: 'major', inversion: 1 })
  assert.equal(chordIndex(s.chords!, 960.124), 0)
  assert.equal(chordIndex(s.chords!, 960.125), 1)
  assert.equal(chordLabel(s.chords![1]), 'G/B')
  assert.throws(() => editChord(s, { ...s.chords![1], id: 'conflict' }), /already/)
  const written = c.notes.map((n) => n.pitch)
  overrideNotes(s, c.id, [c.notes[1].id], 'fixed')
  overrideNotes(s, c.id, [c.notes[2].id], 83)
  const active = proposed(s, { clip: c, track: s.tracks[1] })
  assert.equal(active[1].result.pitch, 60)
  assert.equal(active[2].result.pitch, 83)
  assert.deepEqual(pitches(s, 1), written)
  overrideNotes(s, c.id, [c.notes[2].id])
  assert.notEqual(pitches(realizeHarmony(s), 1)[2], 83)
  c.harmony!.bypass = true
  assert.equal(part(realizeHarmony(s), 1).notes, c.notes)
  removeChord(s, 'new')
  assert.equal(s.chords!.length, 3)
  assert.throws(() => setFollow(s, part(s, 3).id, { mode: 'bass' }), /melodic/)
})

test('One resolved path feeds MIDI links, sample rendering and SMF. Printing removes live processing and survives full and current-only transfers', async () => {
  const song = source()
  const b = part(song, 0)
  b.noteChain = { seed: 14, steps: [{ type: 'humanize', timing: 2, velocity: 8 }] }
  song.tracks[2].midiInput = { trackId: song.tracks[0].id, transpose: 5, velocity: 1 }
  const voice = { track: song.tracks[0], clip: b }
  const print = harmonyPrint(song, voice)
  const planned = expandMidiRoutes(song)
  assert.deepEqual(print.notes, part(planned, 0).notes)
  assert.equal(print.harmony, undefined)
  assert.equal(print.noteChain, undefined)
  assert.equal(print.notes[0].harmonyPitch, undefined)
  const incoming = routedClips(song, song.tracks[2].id)[0]
  assert.deepEqual(
    incoming.notes.map((n) => n.pitch),
    pitches(planned, 0).map((p) => p + 5),
  )
  const printed = update(song, (d) => insertPrint(d, b.id, print))
  assert.equal(part(printed, 0).muted, true)
  assert.deepEqual(outputEvents(song, song.tracks[0].id), outputEvents(printed, song.tracks[0].id))
  const original = render(song)
  assert.ok(original.l.some((v) => v !== 0))
  assert.deepEqual(render(printed), original)
  const smf = await writeMidi(song).arrayBuffer()
  assert.deepEqual(await writeMidi(printed).arrayBuffer(), smf)
  assert.deepEqual(pitches(readMidi(new Uint8Array(smf)), 0), pitches(planned, 0))
  const project = commit(newProject(song), printed, 'Print harmony')
  for (const full of [true, false]) {
    const recovered = (await unpackProject(await packProject(project, new Map(), full))).project
    const s = head(recovered).song
    assert.deepEqual(s.chords, song.chords)
    assert.deepEqual(s.meters, song.meters)
    assert.deepEqual(part(s, 0).notes, b.notes)
    const score = new Score(part(s, 1), s.meters, [])
    assert.ok(
      score
        .get(2)
        .voices.flatMap((v) => v.flatMap((p) => p.events))
        .some((e) => e.from),
    )
    assert.deepEqual(await writeMidi(s).arrayBuffer(), smf)
    if (full) assert.deepEqual(recovered.revisions[0].song, song)
  }
})

test('All roots, inversions and chord types stay within MIDI limits. Malformed lanes and dormant overrides fail validation', () => {
  const song = source(),
    clip = part(song, 1)
  const sourceEvents = structuredClone(clip.notes)
  for (let root = 0; root < 12; root++)
    for (const quality of Object.keys(qualities) as Quality[]) {
      for (let inversion = 0; inversion < Math.max(1, qualities[quality].length); inversion++) {
        const chord: ChordChange = { id: 'test', tick: 0, root, quality, inversion }
        assert.ok(chordLabel(chord).length)
        const result = followPart(clip, [chord])
        assert.ok(result.notes.every((n) => Number.isInteger(n.pitch) && n.pitch >= 0 && n.pitch <= 127))
      }
    }
  assert.deepEqual(clip.notes, sourceEvents)
  for (const value of [
    { root: -1 },
    { root: 12 },
    { tick: -1 },
    { id: '__proto__' },
    { quality: 'invalid' },
    { inversion: 3 },
  ]) {
    const copy = structuredClone(song)
    Object.assign(copy.chords![0], value)
    assert.throws(() => validateProject(newProject(copy)), /harmony/)
  }
  const bad = structuredClone(song)
  bad.chords!.reverse()
  assert.throws(() => validateHarmony(bad), /order/)
  clip.variations = [{ name: 'Alt', notes: [{ ...clip.notes[0], harmonyPitch: 128 }], controllers: [] }]
  assert.throws(() => validateHarmony(song), /override/)
})
