import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MidiClip, MidiInput } from '../src/model'
import { Deck } from '../src/engine/deck'
import { LIVE_MIDI_CAPACITY } from '../src/engine/midi-live'
import { expandMidiRoutes, routedClips, validateMidiRoutes } from '../src/engine/midi-route'
import { Renderer } from '../src/engine/render'
import { testSong, testTrack } from '../scripts/engine-fixtures'

function session(generator?: MidiInput['generator']) {
  const song = testSong(),
    source = testTrack('keys', 'instrument'),
    destination = testTrack('out', 'instrument')
  const clip: MidiClip = {
    id: 'original',
    kind: 'midi',
    startTick: 0,
    lengthTicks: 960,
    start: 0,
    length: 24000,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    name: 'Generated probe',
    notes: [
      { id: 'first', pitch: 60, tick: 0, duration: 960, velocity: 120, channel: 1 },
      { id: 'second', pitch: 72, tick: 0, duration: 960, velocity: 90, channel: 1 },
      { id: 'third', pitch: 73, tick: 0, duration: 960, velocity: 64, channel: 0 },
    ],
    controllers: [
      { channel: 1, tick: 1, cc: -1, value: 100 },
      { channel: 0, tick: 2, cc: 7, value: 52 },
      { channel: 1, tick: 3, cc: 128 + 60, value: 32 },
    ],
  }
  source.clips = [clip]
  source.muted = true
  destination.instrument = { type: 'synth', params: { attack: 0, release: 0.005, gainDb: -6 } }
  destination.midiInput = { trackId: source.id, transpose: 2, channel: 1, velocity: 0.5, generator }
  song.tracks = [destination, source]
  return { song, source, destination, clip }
}

test('MIDI link emits only selected channels, carries bend and pressure, and leaves the source unmodified', () => {
  const { song, destination } = session()
  const original = structuredClone(song)
  const clip = routedClips(song, destination.id)[0]
  assert.deepEqual(
    clip.notes.map((n) => [n.pitch, n.channel, n.velocity]),
    [
      [62, 1, 60],
      [74, 1, 45],
    ],
  )
  assert.deepEqual(
    clip.controllers.map((c) => c.cc),
    [-1, 190],
  )
  assert.deepEqual(song, original)
  const expanded = expandMidiRoutes(song)
  assert.equal(expanded.tracks[0].midiInput, undefined)
  assert.deepEqual(expanded.tracks[0].clips, [clip])
  const render = (s: typeof song) => {
    const out = new Float32Array(2000)
    new Renderer(s, {}).render(out, new Float32Array(out.length))
    return out
  }
  const linked = render(song)
  assert.ok(linked.some((v) => v !== 0))
  assert.deepEqual(linked, render(expanded))
})

test('up, down and bounce arps preserve active pitch ordering and crop final gates', () => {
  for (const mode of ['up', 'down', 'bounce'] as const) {
    const { song, destination } = session({ mode, stepTicks: 150, gate: 0.5, octaves: 2 })
    const notes = routedClips(song, destination.id)[0].notes
    const expected =
      mode === 'up'
        ? [62, 74, 74, 86, 62, 74, 74]
        : mode === 'down'
          ? [86, 74, 74, 62, 86, 74, 74]
          : [62, 74, 74, 86, 74, 74, 62]
    assert.deepEqual(
      notes.map((n) => n.pitch),
      expected,
    )
    assert.deepEqual(
      notes.map((n) => n.tick),
      [0, 150, 300, 450, 600, 750, 900],
    )
    assert.equal(notes[6].duration, 60)
  }
})

test('two separated short input notes retrigger without losing the second onset to the previous step grid', () => {
  const { song, destination, clip } = session({ mode: 'up', stepTicks: 240 })
  clip.notes.length = 2
  clip.notes[0].duration = 10
  clip.notes[1].tick = 20
  clip.notes[1].duration = 15
  const result = routedClips(song, destination.id)[0]
  assert.deepEqual(
    result.notes.map((n) => [n.tick, n.duration]),
    [
      [0, 10],
      [20, 15],
    ],
  )
})

test('echo and chord generators cascade through muted intermediary strips, with cycle detection', () => {
  const { song, destination, clip, source } = session({
    mode: 'echo',
    stepTicks: 120,
    repeats: 3,
    decay: 0.5,
  })
  clip.notes.length = 1
  clip.notes[0].duration = 60
  const downstream = testTrack('final', 'instrument')
  destination.muted = true
  downstream.midiInput = {
    trackId: destination.id,
    velocity: 1,
    transpose: -2,
    generator: { mode: 'chord', intervals: [4, 7] },
  }
  song.tracks.push(downstream)
  const result = routedClips(song, downstream.id)[0]
  assert.equal(result.notes.length, 12)
  assert.deepEqual(
    result.notes.slice(0, 3).map((n) => n.pitch),
    [60, 64, 67],
  )
  assert.deepEqual(
    result.notes.filter((n) => n.pitch === 60).map((n) => n.velocity),
    [60, 30, 15, 8],
  )
  source.midiInput = { trackId: downstream.id, velocity: 1, transpose: 0 }
  assert.throws(() => validateMidiRoutes(song), /cycle/)
  source.midiInput.trackId = 'missing'
  assert.throws(() => validateMidiRoutes(song), /instrument/)
})

test('live input renders the same arpeggiated note boundaries as printed MIDI on a running or stopped transport', () => {
  const { song, destination, source, clip } = session({ mode: 'up', stepTicks: 120, gate: 0.5 })
  clip.controllers = []
  const print = expandMidiRoutes(song)
  const expected = new Float32Array(17922)
  new Renderer(print, {}).render(expected, new Float32Array(expected.length))
  source.clips = []
  for (const running of [true, false]) {
    const deck = new Deck(song, {}, 48000)
    if (running) deck.play(0, false, 0, true)
    deck.note(source.id, 60, 120, 1)
    deck.note(source.id, 72, 90, 1)
    deck.note(source.id, 73, 64, 0)
    const actual = new Float32Array(expected.length)
    for (let i = 0; i < actual.length; i += 129) {
      const dst = actual.subarray(i, i + 129)
      deck.render(dst, new Float32Array(dst.length))
    }
    assert.deepEqual(actual, expected)
    assert.equal(deck.frame, running ? expected.length : 0)
    deck.note(source.id, 60, 0, 1)
    deck.note(source.id, 72, 0, 1)
    deck.note(source.id, 73, 0, 0)
    const tail = new Float32Array(5000)
    deck.render(tail, new Float32Array(tail.length))
    assert.ok(tail.subarray(500).every((v) => v === 0))
  }
  assert.equal(destination.clips.length, 0)
})

test('live echo waits in musical time across a tempo change, panic flushes outstanding events, overflow is observable', () => {
  const { song, source } = session({ mode: 'echo', stepTicks: 240, repeats: 3, decay: 0.5 })
  source.clips = []
  song.tempo.push({ tick: 240, bpm: 60 })
  const engine = new Renderer(song, {})
  engine.note(source.id, 69, 127, 1)
  const a = new Float32Array(240),
    b = new Float32Array(240)
  engine.render(a, b)
  engine.note(source.id, 69, 0, 1)
  const out = new Float32Array(19000)
  engine.render(out, new Float32Array(out.length))
  assert.ok(out[6001 - 240] !== 0)
  assert.equal(out[12001 - 240], 0)
  assert.ok(out[18001 - 240] !== 0)
  engine.panic()
  assert.ok(!engine.pendingNotes)
  for (let i = 0; i <= LIVE_MIDI_CAPACITY; i++) engine.note(source.id, 69, 127, 1)
  engine.render(a, b)
  assert.equal(engine.midiOverflows, 1)
  assert.ok(!engine.pendingNotes && a.every((x) => x === 0))
})

test('unlinking or muting a live destination cannot leave an unreleasable held key', () => {
  for (const edit of ['unlink', 'mute']) {
    const { song, source } = session()
    source.clips = []
    const deck = new Deck(song, {}, 48000)
    deck.play(0, false, 0, true)
    const a = new Float32Array(1024),
      b = new Float32Array(a.length)
    deck.note(source.id, 72, 120, 1)
    deck.render(a, b)
    assert.ok(a.some((x) => Math.abs(x) > 0.1))
    const changed = structuredClone(song)
    if (edit === 'mute') changed.tracks[0].muted = true
    else delete changed.tracks[0].midiInput
    deck.update(changed, {})
    deck.render(a, b)
    deck.note(source.id, 72, 0, 1)
    deck.render(a, b)
    deck.update(song, {})
    deck.render(a, b)
    assert.ok(a.slice(300).every((v) => v === 0))
  }
})

test('overlapping live echoes of one key each receive matching delayed releases after a graph change', () => {
  const { song, source } = session({ mode: 'echo', stepTicks: 120, repeats: 5, decay: 0.33 })
  source.clips = []
  const deck = new Deck(song, {}, 48000)
  deck.play(0, false, 0, true)
  const part = new Float32Array(512),
    tmp = new Float32Array(part.length)
  deck.note(source.id, 69, 123, 1)
  deck.render(part, tmp)
  deck.note(source.id, 69, 61, 1)
  deck.render(part, tmp)
  deck.update(structuredClone(song), {})
  deck.note(source.id, 69, 0, 1)
  deck.render(part, tmp)
  deck.note(source.id, 69, 0, 1)
  const tail = new Float32Array(18000)
  deck.render(tail, new Float32Array(tail.length))
  assert.ok(tail.slice(2200, 2500).some((x) => x !== 0))
  assert.ok(
    tail.slice(15300).every((x) => x === 0),
    'An echoed overlap remained sounding.',
  )
  assert.equal(deck.renderer.midiOverflows, 0)
})

test('an arpeggiated repeated press remains held through the first release', () => {
  const { song, source } = session({ mode: 'up', gate: 0.5, stepTicks: 120 })
  source.clips = []
  const engine = new Renderer(song, {})
  const part = new Float32Array(300),
    r = new Float32Array(part.length)
  engine.note(source.id, 69, 83, 1)
  engine.render(part, r)
  engine.note(source.id, 69, 103, 1)
  engine.render(part, r)
  engine.note(source.id, 69, 0, 1)
  const b = new Float32Array(3550)
  engine.render(b, new Float32Array(b.length))
  assert.ok(b.slice(2500).some((x) => Math.abs(x) > 0.1))
  engine.note(source.id, 69, 0, 1)
  engine.render(b, new Float32Array(b.length))
  assert.ok(b.slice(300).every((x) => x === 0))
})

test('channel mode resets clear one channel without cancelling pending notes on another', () => {
  for (const mode of ['echo', 'up'] as const) {
    const { song, source, destination } = session({ mode, stepTicks: 120, gate: 0.5, repeats: 1, decay: 0.8 })
    delete destination.midiInput!.channel
    source.clips = []
    const e = new Renderer(song, {})
    const uninterrupted = new Renderer(song, {})
    e.note(source.id, 69, 127, 1)
    uninterrupted.note(source.id, 69, 127, 1)
    const intro = new Float32Array(512)
    e.render(intro, new Float32Array(512))
    uninterrupted.render(intro, new Float32Array(512))
    e.control(source.id, 120, 0, 2)
    const body = new Float32Array(3100)
    e.render(body, new Float32Array(body.length))
    const expected = new Float32Array(body.length)
    uninterrupted.render(expected, new Float32Array(body.length))
    assert.deepEqual(body, expected)
    if (mode === 'up') assert.ok(body.slice(1300, 2300).every((x) => x === 0))
    if (mode === 'echo') assert.ok(body.slice(2610).some((x) => Math.abs(x) > 0.26))
    else assert.ok(body.slice(2500).some((x) => Math.abs(x) > 0.1))
    e.note(source.id, 69, 0, 1)
    const tail = new Float32Array(5600)
    e.render(tail, new Float32Array(tail.length))
    assert.ok(tail.slice(3600).every((x) => x === 0))
  }
})
