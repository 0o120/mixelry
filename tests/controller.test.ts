import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { chase, MidiTake, outputEvents, parseEvent, studioEight } from '../src/controller'
import { newTrack, songTemplate } from '../src/domain'
test('MIDI note overlap, nonzero start, chase, pedal, bank and panic controls', () => {
  const s = songTemplate(),
    t = newTrack('instrument', 'Notes')
  s.tracks.push(t)
  const take = new MidiTake(t.id, 12000, s)
  take.add(parseEvent([0x96, 56, 43])!, 12000)
  take.add(parseEvent([0xb6, 64, 127])!, 12500)
  take.add(parseEvent([0x96, 56, 90])!, 12600)
  take.add(parseEvent([0x86, 56, 0])!, 13600)
  take.add(parseEvent([0x96, 56, 0])!, 14000)
  const out = take.finish(s, 15000)!
  a.equal(out.notes[0].duration, 64)
  a.equal(out.notes[1].duration, 56)
  a.equal(out.controllers[0].tick, 20)
  t.clips.push(out)
  const events = outputEvents(s, t.id)
  a.equal(chase(events, 12999).length, 3)
  a.deepEqual(chase(events, 13999), [
    [0xb6, 64, 127],
    [0x96, 56, 90],
  ])
  a.deepEqual(studioEight.decode(parseEvent([0xb0, 17, 113])!, 8), { action: 'gain', index: 9, value: 113 })
  a.equal(studioEight.decode(parseEvent([0xb0, 86, 127])!, 8)?.action, 'panic')
  a.equal(studioEight.feedback(s, 0).length, 16)
  a.equal(parseEvent([0xf0, 4, 127]), undefined)
  a.equal(parseEvent([0x92, 72]), undefined)
})
test('live notes straddling a loop split into the end and the next attack', () => {
  const s = songTemplate()
  s.loopEnabled = true
  s.loop = { start: 12000, end: 60000 }
  const take = new MidiTake('a', 12000, s)
  take.add(parseEvent([0x90, 37, 56])!, 58000)
  take.add(parseEvent([0x80, 37, 0])!, 14000)
  const c = take.finish(s, 14500)!
  a.equal(c.notes.length, 2)
  a.equal(c.notes[0].tick, 0)
  a.equal(c.notes[0].duration, 80)
  a.equal(c.notes[1].tick, 1840)
  a.equal(c.notes[1].duration, 80)
})

test('project pass counters protect long held input and late events inside the same pass', () => {
  const s = songTemplate()
  s.loopEnabled = true
  s.loop = { start: 12000, end: 60000 }
  const take = new MidiTake('instrument', 12000, s)
  take.add(parseEvent([0x93, 49, 115])!, 32000, 0)
  take.add(parseEvent([0x83, 49, 79])!, 41000, 1200)
  const clip = take.finish(s, 44000, 1200)!
  a.equal(clip.notes.length, 1)
  a.deepEqual(
    [clip.notes[0].tick, clip.notes[0].duration, clip.notes[0].channel, clip.notes[0].releaseVelocity],
    [0, 1920, 3, 79],
  )
  a.equal(clip.start, 12000)
  a.equal(clip.length, 48000)
  a.ok(!Object.hasOwn(clip.notes[0], 'pass'))
  const short = new MidiTake('instrument', 12000, s)
  short.add(parseEvent([0x90, 39, 120])!, 59899, 0)
  short.add(parseEvent([0x80, 39, 73])!, 12054, 1)
  const spans = short.finish(s, 12233, 1)!.notes
  a.equal(spans.length, 2)
  a.equal(spans[0].releaseVelocity, 73)
  a.ok(Math.abs(spans.reduce((n, p) => n + p.duration, 0) - 155 / 25) < 1e-8)
  const late = new MidiTake('instrument', 12000, s)
  late.add(parseEvent([0x91, 67, 99])!, 18000, 0)
  late.add(parseEvent([0xb1, 67, 0])!, 16500, 0)
  late.add(parseEvent([0x81, 67, 32])!, 24000, 0)
  const item = late.finish(s, 25000, 0)!
  a.equal(item.notes.length, 1)
  a.equal(item.notes[0].duration, 240)
})
test('all sound off closes only matching held notes and recorded controller data remains intact', () => {
  const s = songTemplate(),
    take = new MidiTake('t', 0, s)
  take.add(parseEvent([0x91, 41, 80])!, 1000, 0)
  take.add(parseEvent([0x92, 42, 90])!, 1000, 0)
  take.add(parseEvent([0xb1, 120, 0])!, 3400, 0)
  take.add(parseEvent([0xb2, 123, 0])!, 5250, 0)
  const c = take.finish(s, 8400, 0)!
  a.deepEqual(
    c.notes.map((n) => n.duration),
    [96, 170],
  )
  a.deepEqual(
    c.controllers.map((m) => m.cc),
    [120, 123],
  )
})
