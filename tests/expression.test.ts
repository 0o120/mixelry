import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { drawStroke, editExpression, RELEASE, CHANCE, VELOCITY } from '../src/expression'
import { midiClip, newTrack, songTemplate } from '../src/domain'
import { MidiTake, parseEvent } from '../src/controller'
import { readMidi, writeMidi } from '../src/smf'
import type { MidiClip } from '../src/model'

test('bidirectional controller strokes keep other channels and note selections isolated', () => {
  const c = midiClip(songTemplate(), 0, 'Two keys')
  c.notes = [
    { id: 'a', pitch: 52, tick: 240, duration: 120, velocity: 72 },
    { id: 'b', pitch: 70, tick: 480, duration: 160, velocity: 66 },
  ]
  const stroke = new Map([[0, 8]])
  drawStroke(stroke, 0, 960, 104, 240)
  a.deepEqual([...stroke.values()], [8, 32, 56, 80, 104])
  drawStroke(stroke, 960, 480, 0, 240)
  a.deepEqual([...stroke.values()], [8, 32, 0, 52, 104])
  editExpression(c, 74, 2, 240, stroke)
  editExpression(c, 74, 1, 240, new Map([[240, 117]]))
  editExpression(c, 74, 2, 240, new Map([[240, 19]]))
  a.equal(c.controllers.length, 6)
  a.equal(c.controllers.find((e) => e.channel === 1)?.value, 117)
  a.equal(c.controllers.find((e) => e.channel === 2 && e.tick === 240)?.value, 19)
  for (const cc of [VELOCITY, RELEASE, CHANCE]) editExpression(c, cc, 0, 240, stroke, new Set(['a']))
  a.equal(c.notes[0].probability, 0.32)
  a.equal(c.notes[0].releaseVelocity, 32)
  a.equal(c.notes[1].velocity, 66)
  a.equal(c.notes[1].releaseVelocity, undefined)
})

test('MIDI note-off velocity, per-note pressure, channel aftertouch, expression, program and signed bend survive capture to SMF', async () => {
  const s = songTemplate(),
    t = newTrack('instrument', 'Input')
  s.tracks.push(t)
  const input = new MidiTake(t.id, 480, s)
  for (const [k, event] of [
    [0xb3, 0, 2],
    [0xc3, 15],
    [0x93, 64, 103],
    [0xa3, 64, 59],
    [0xd3, 45],
    [0xb3, 74, 100],
    [0xe3, 1, 31],
    [0x83, 64, 73],
  ].entries())
    input.add(parseEvent(event)!, 480 + 600 * k)
  const part = input.finish(s, 5500)!
  t.clips.push(part)
  const parsed = readMidi(new Uint8Array(await writeMidi(s).arrayBuffer()))
  const c = parsed.tracks[0].clips[0] as MidiClip
  a.equal(c.notes[0].channel, 3)
  a.equal(c.notes[0].releaseVelocity, 73)
  a.deepEqual(
    c.controllers.map((e) => [e.channel, e.cc, e.value]),
    [
      [3, 0, 2],
      [3, -2, 15],
      [3, 192, 59],
      [3, -3, 45],
      [3, 74, 100],
      [3, -1, -4223],
    ],
  )
})
