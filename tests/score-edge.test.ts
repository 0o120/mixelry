import assert from 'node:assert/strict'
import { test } from 'node:test'
import { midiClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import type { MidiClip } from '../src/model'
import { tie } from '../src/notes'
import { moveScoreNotes, scoreMotion, scorePreview, scoreSelection } from '../src/score/edit'
import { GRIDS, Score } from '../src/score/notation'
import { spell } from '../src/score/signature'
import { resized } from '../src/stretch-edit'

function fixture() {
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 93, ramp: true, endBpm: 182 },
    { tick: 9900, bpm: 109 },
  ]
  const map = new TempoMap(song.tempo)
  const clip = midiClip(song, 0, 'Timing', 2)
  clip.notes = [
    {
      id: 'start',
      pitch: 60,
      velocity: 73,
      channel: 3,
      tick: 791.125,
      duration: 923.875,
      releaseVelocity: 33,
    },
    {
      id: 'hold',
      pitch: 69,
      velocity: 90,
      channel: 1,
      tick: 2903.75,
      duration: 3271.5,
      releaseVelocity: 89,
      probability: 0.77,
    },
    {
      id: 'end',
      pitch: 60,
      velocity: 57,
      channel: 3,
      tick: 6518.375,
      duration: 409.875,
      releaseVelocity: 71,
    },
  ]
  clip.controllers = [{ tick: 3918.75, cc: 64, value: 113, channel: 1 }]
  return { clip, song, map }
}
function fragments(score: Score, id: string) {
  return Array.from({ length: score.last - score.first + 1 }, (_, i) => score.get(score.first + i)).flatMap(
    (bar) =>
      bar.voices.flatMap((staff) =>
        staff.flatMap((voice) => voice.events.filter((e) => e.heads.some((h) => h.id === id))),
      ),
  )
}

test('Fractional notes retain their attack measure and real ties even when both ends round to one barline', () => {
  const { clip, song } = fixture()
  const event = { ...clip.notes[0], tick: 3839.9375, duration: 0.125 }
  clip.notes = [event]
  for (const [grid] of GRIDS) {
    const score = new Score(clip, song.meters, [], grid)
    const split = fragments(score, event.id)
    assert.equal(split.length, 2)
    assert.deepEqual(
      split.map((e) => [e.start, e.end, e.from, e.to]),
      [
        [3840 - grid, 3840, false, true],
        [3840, 3840 + grid, true, false],
      ],
    )
    assert.equal(score.note(event.id), event)
    for (const duration of [0.03125, 0.0625]) {
      const ends = { ...clip, notes: [{ ...event, duration }] }
      const short = fragments(new Score(ends, song.meters, [], grid), event.id)
      assert.equal(short.length, 1)
      assert.equal(short[0].end, 3840)
      assert.equal(short[0].to, false)
    }
  }
})

test('Edge stretches across a tempo ramp preserve the selected IDs, timing and note-off of a manual tie', () => {
  const { clip, song, map } = fixture()
  const before = structuredClone(clip)
  for (const [start, length] of [
    [0, clip.length + 19367],
    [15833, clip.length - 15833],
  ]) {
    const moved = resized(clip, start, length, map) as MidiClip
    const score = new Score(moved, song.meters, [])
    const selected = scoreSelection(['start'], 'end', true)
    assert.deepEqual(scoreSelection(selected, 'end', true), ['start'])
    assert.equal(scorePreview(clip, moved), moved)
    const right = map.exactFrame(clip.lengthTicks)
    for (const note of clip.notes) {
      const n = score.note(note.id)!
      for (const edge of [0, 1]) {
        const actual = map.exactFrame(moved.startTick + n.tick + edge * n.duration)
        const expected = start + (length * map.exactFrame(note.tick + note.duration * edge)) / right
        assert.ok(Math.abs(actual - expected) < 1e-5)
      }
    }
    const held = fragments(score, 'hold')
    assert.ok(held.some((e) => e.to && e.end === 3840))
    assert.ok(held.some((e) => e.from && e.start === 3840))
    const first = score.note('start')!,
      last = score.note('end')!
    const duration = last.tick + last.duration - first.tick
    assert.deepEqual(
      tie(
        moved,
        selected.map((id) => score.note(id)!),
      ),
      ['start'],
    )
    assert.equal(first.duration, duration)
    assert.equal(first.releaseVelocity, 71)
    assert.ok(fragments(new Score(moved, song.meters, []), 'start').some((e) => e.to && e.end === 3840))
  }
  assert.deepEqual(clip, before)
})

test('Pitch-only group drags retain every timing field and use the diatonic step of the selected head', () => {
  const { clip, map } = fixture()
  const moved = resized(clip, 0, clip.length + 19019, map) as MidiClip
  const before = structuredClone(moved)
  const selection = moved.notes.slice(0, 2)
  const pitch = selection[0].pitch,
    step = spell(pitch, 0).step
  const delta = scoreMotion(943.334, 10, 240, true, step, pitch, 0)
  assert.deepEqual(delta, { ticks: 0, semitones: 4 })
  moveScoreNotes(selection, moved.lengthTicks, delta.semitones, delta.ticks)
  for (const n of before.notes.slice(0, 2)) n.pitch += 4
  assert.deepEqual(moved, before)
  assert.deepEqual(scoreMotion(943.334, 10, 240, false, step, pitch, 0), { ticks: 960, semitones: 4 })
  assert.deepEqual(scoreMotion(-929, 0, 240, true, step, pitch, 0), { ticks: 0, semitones: 0 })
  const huge = { ...moved, notes: Array(1025).fill(selection[0]) }
  assert.equal(scorePreview(clip, huge), clip)
  assert.equal(scorePreview(clip, { ...moved, id: 'different' }), clip)
})
