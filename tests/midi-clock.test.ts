import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { IncomingClock, transportMessages, firstClockTick, PULSE } from '../src/midi-clock'
import { HeldNotes } from '../src/controller'
import { TempoMap } from '../src/engine/time'
import { PPQ } from '../src/model'

test('MIDI tempo lock waits a beat and rejects missing, irregular and stale clocks', () => {
  const clock = new IncomingClock()
  a.equal(clock.measure(0).state, 'waiting')
  for (const bpm of [20, 48.27, 120, 155.75, 360, 400]) {
    clock.reset()
    let end = 0
    for (let i = 0; i < 1000; i++) {
      end = 500 + (i * 2500) / bpm
      clock.message([0xf8], end)
      if (i < 24) a.equal(clock.measure(end).state, 'acquiring')
    }
    const result = clock.measure(end)
    a.ok(Math.abs(bpm - result.bpm!) < 1e-8)
    a.equal(result.state, 'steady')
    a.ok(result.pulses <= 73)
    a.equal(clock.measure(end + 602).state, 'lost')
  }
  clock.reset()
  for (let i = 0; i < 72; i++) clock.message([0xf8], 500 + i * 20 + Math.sin(i) * 0.29)
  const steady = clock.measure(1950)
  a.equal(steady.state, 'steady')
  a.ok(Math.abs(steady.bpm! - 125) < 0.1 && steady.jitter! < 1)
  for (let i = 72; i < 120; i++) if (i !== 82) clock.message([0xf8], 500 + i * 20)
  a.equal(clock.measure(2900).state, 'unstable')
  clock.message([0xf8], 5000)
  a.equal(clock.measure(5000).state, 'acquiring')
  for (let i = 1; i < 125; i++) clock.message([0xf8], 5000 + 12 * i + 5 * (i % 2 ? 1 : -1))
  a.equal(clock.measure(6500).state, 'unstable')
})
test('Start, Stop, Continue and 14-bit song pointers wait for a real clock edge', () => {
  const input = new IncomingClock()
  for (const bytes of [
    [0xfc, 0],
    [0xf2, 3, 128],
    [0xf2, 1],
    [0xf2, -1, 1],
    [0xfa, 2],
    [0xff],
    [0xf0, 0x41, 0xf7],
  ])
    a.equal(input.message(bytes, 0), undefined)
  a.deepEqual(input.message([0xf2, 1, 2], 1), { kind: 'position', tick: (257 * PPQ) / 4 })
  a.deepEqual(input.message([0xfb], 2), { kind: 'continue', tick: (257 * PPQ) / 4 })
  a.equal(input.message([0xf2, 1, 0], 3), undefined)
  a.deepEqual(input.message([0xf8], 24), { kind: 'pulse', tick: (257 * PPQ) / 4, launch: true })
  a.deepEqual(input.message([0xf8], 45), { kind: 'pulse', tick: (257 * PPQ) / 4 + 40, launch: false })
  const at = (257 * PPQ) / 4 + 80
  a.deepEqual(input.message([0xfc], 51), { kind: 'stop', tick: at })
  input.message([0xf8], 65)
  a.equal(input.position, at)
  input.message([0xfb], 70)
  a.deepEqual(input.message([0xf8], 86), { kind: 'pulse', tick: at, launch: true })
  input.message([0xfa], 93)
  a.deepEqual(input.message([0xf8], 107), { kind: 'pulse', tick: 0, launch: true })
  for (let step = 0; step < 16384; step++) {
    const bytes = transportMessages((step * PPQ) / 4)!
    input.resetTransport()
    for (const packet of bytes) input.message(packet, 201)
    a.equal(input.position, (step * PPQ) / 4)
  }
  a.equal(transportMessages((16384 * PPQ) / 4), undefined)
})
test('outgoing 24 PPQN half-open ranges neither miss nor duplicate a rounded ramp boundary', () => {
  const map = new TempoMap([
    { tick: 0, bpm: 123.45, ramp: true },
    { tick: PPQ * 7, bpm: 67.31 },
    { tick: PPQ * 12, bpm: 187.86 },
  ])
  const expected = Array.from({ length: 24 * 128 }, (_, i) => map.tickToFrame(i * 40))
  const actual: number[] = []
  const end = map.tickToFrame(128 * PPQ)
  for (let at = 0; at < end; at += 983) {
    for (let t = firstClockTick(map, at); map.tickToFrame(t) < Math.min(at + 983, end); t += PULSE)
      actual.push(map.tickToFrame(t))
  }
  a.deepEqual(actual, expected)
  for (let i = 0; i < expected.length; i++) {
    a.equal(firstClockTick(map, expected[i]), i * PULSE)
    a.equal(firstClockTick(map, expected[i] + 1), (i + 1) * PULSE)
  }
})
test('overlapping device releases keep FIFO destinations across changes of the selected instrument', () => {
  const held = new HeldNotes()
  held.press(2, 57, 'first')
  held.press(3, 57, 'other')
  held.press(2, 57, 'second')
  a.equal(held.release(2, 57), 'first')
  a.equal(held.release(3, 57), 'other')
  a.equal(held.release(2, 57), 'second')
  a.equal(held.release(2, 57), undefined)
  for (let i = 0; i < 128; i++) a.equal(held.press(7, 10, 'keys'), true)
  a.equal(held.press(7, 10, 'overflow'), false)
  held.clear()
  a.equal(held.release(7, 10), undefined)
})
