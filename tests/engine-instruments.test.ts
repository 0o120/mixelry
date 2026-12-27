import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Instrument, MidiClip, Sources } from '../src/model'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import { drumPads, instrumentPresets, makeInstrument } from '../src/engine/instruments'
import { Expression } from '../src/engine/controllers'
import { bank, PREVIEW_PHASES, PREVIEW_TAPS } from '../src/engine/sampler'
import { testEffect, testSong, testTrack } from '../scripts/engine-fixtures'

function instrument(inst: Instrument = { type: 'synth', params: { attack: 0, release: 0.01, gainDb: 0 } }) {
  const song = testSong(),
    track = testTrack('notes', 'instrument')
  track.instrument = inst
  const clip: MidiClip = {
    id: 'clip',
    kind: 'midi',
    name: 'Probe',
    start: 0,
    startTick: 0,
    length: 48000,
    lengthTicks: 1920,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    controllers: [],
    notes: [{ id: 'n', tick: 0, pitch: 69, duration: 960, velocity: 127 }],
  }
  track.clips.push(clip)
  song.tracks.push(track)
  const sources: Sources = {}
  const left = new Float32Array(48000),
    right = new Float32Array(48000)
  const print = () => {
    const engine = new Renderer(song, sources)
    engine.render(left, right)
    assert.equal(engine.faults, 0)
  }
  return { song, track, clip, sources, left, right, print }
}

test('all bundled synthesis recipes have deterministic, distinct, non-silent responses', () => {
  const unique = new Set<string>()
  for (const recipe of instrumentPresets) {
    const inst = makeInstrument(recipe.id)
    const { print, left, clip } = instrument(inst)
    if (inst.type === 'drums') clip.notes[0].pitch = 38
    print()
    assert.ok(left.every(Number.isFinite))
    assert.ok(
      left.some((x) => Math.abs(x) > 0.01),
      recipe.name,
    )
    const early = left.slice(0, 1200)
    const signature = [left[73], left[128], left[1200], left[7503]].join(',')
    assert.ok(!unique.has(signature), 'Distinct preset expected: ' + recipe.name)
    unique.add(signature)
    print()
    assert.deepEqual(left.subarray(0, early.length), early)
  }
})

test('studio drum pads produce distinct responses, and closed hats choke open hats', () => {
  const { print, left, clip } = instrument(makeInstrument('drums'))
  const signatures = new Set<string>()
  for (const { pitch, name } of drumPads) {
    clip.notes[0].pitch = pitch
    print()
    const signature = [left[63], left[811], left[2034]].join(',')
    assert.ok(!signatures.has(signature), name)
    signatures.add(signature)
  }
  clip.notes[0].pitch = 46
  clip.notes.push({ ...clip.notes[0], tick: 120, pitch: 42, id: 'choke' })
  print()
  const tail = left.slice(3300)
  clip.notes.shift()
  print()
  assert.deepEqual(left.subarray(3300), tail)
})

test('simultaneous notes, velocity scaling, deterministic probability, note-off and release', () => {
  const { print, left, clip } = instrument()
  const root = clip.notes[0]
  print()
  const single = left.slice()
  assert.ok(single.subarray(24480).every((v) => v === 0))
  clip.notes.push({ ...root, id: 'n2' })
  print()
  for (let i = 0; i < 24000; i++) assert.equal(left[i], single[i] * 2)
  clip.notes[1].probability = 0
  print()
  assert.deepEqual(left, single)
  root.velocity = 46
  print()
  for (let i = 0; i < left.length; i++) assert.ok(Math.abs(left[i] - single[i] * (46 / 127)) < 5e-8)
})

test('pitch bend is continuous and chaseable, sustain and expression honor channel boundaries', () => {
  const { song, sources, print, left, right, clip } = instrument()
  clip.notes[0].duration = 200
  clip.notes[0].channel = 4
  clip.controllers = [
    { tick: 20, cc: 64, value: 127, channel: 4 },
    { tick: 75, cc: -1, value: -8192, channel: 4 },
    { tick: 100, cc: 10, value: 0, channel: 4 },
    { tick: 110, cc: 11, value: 0, channel: 2 },
    { tick: 300, cc: 11, value: 64, channel: 4 },
    { tick: 400, cc: 64, value: 0, channel: 4 },
  ]
  print()
  const bend = 2 ** (-2 / 12)
  for (let i = 0; i < 10000; i++) {
    const time = i < 1875 ? i : 1875 + (i - 1875) * bend
    const expected = Math.sin((2 * Math.PI * time * 440) / 48000) * (i >= 7500 ? 64 / 127 : 1)
    assert.ok(Math.abs(left[i] - expected) < 6e-8)
    if (i >= 2500) assert.equal(Math.abs(right[i]), 0)
  }
  assert.ok(left.subarray(10480).every((x) => x === 0))
  const engine = new Renderer(song, sources)
  engine.seek(6834)
  const l = new Float32Array(4000)
  engine.render(l, new Float32Array(l.length))
  assert.deepEqual(l, left.subarray(6834, 10834))
})

test('sample zones honor velocity, round robin, slice and loop points at unity', () => {
  const { clip, left, right, print, sources } = instrument({
    type: 'sampler',
    params: { gainDb: 0, attack: 0, release: 0.001 },
    zones: [
      {
        low: 60,
        high: 69,
        root: 69,
        assetId: 'a',
        offset: 2,
        end: 8,
        loopStart: 3,
        loopEnd: 5,
        roundRobin: 1,
        minVelocity: 100,
      },
      { low: 60, high: 69, root: 69, assetId: 'b', roundRobin: 2, minVelocity: 100 },
      { low: 60, high: 69, root: 69, assetId: 'c', maxVelocity: 99 },
    ],
  })
  sources.a = { rate: 48000, channels: [new Float32Array([0, 0, 1, 2, 3, 4, 5, 6])] }
  sources.b = { rate: 48000, channels: [new Float32Array([5, 4, 3]), new Float32Array([-1, -2, -3])] }
  sources.c = { rate: 48000, channels: [new Float32Array([1, 0])] }
  const note = clip.notes[0]
  note.duration = 1
  clip.notes.push({ ...note, id: 'n2', tick: 10 }, { ...note, id: 'n3', tick: 20, velocity: 73 })
  print()
  assert.deepEqual(Array.from(left.slice(0, 8)), [1, 2, 3, 2, 3, 2, 3, 2])
  assert.deepEqual(Array.from(left.slice(250, 253)), [5, 4, 3])
  assert.deepEqual(Array.from(right.slice(250, 253)), [-1, -2, -3])
  assert.ok(Math.abs(left[500] - 73 / 127) < 5e-8)
})

test('mod wheel, reset and pitch changes integrate vibrato from note onset without restarting the carrier', () => {
  const { song, sources, clip, print, left } = instrument({
    type: 'synth',
    params: { attack: 0, gainDb: 0, vibrato: 30, rate: 6, bendRange: 12 },
  })
  clip.notes[0].tick = 49
  const messages = [
    { tick: 13, cc: 1, value: 32, depth: 30 + (50 * 32) / 127, pitch: 1 },
    { tick: 194, cc: 1, value: 127, depth: 80, pitch: 1 },
    { tick: 221, cc: -1, value: 4096, depth: 80, pitch: Math.SQRT2 },
    { tick: 355, cc: 121, value: 0, depth: 30, pitch: 1 },
    { tick: 449, cc: -1, value: -8192, depth: 30, pitch: 0.5 },
    { tick: 701, cc: 1, value: 0, depth: 30, pitch: 0.5 },
  ]
  clip.controllers = messages.map(({ tick, cc, value }) => ({ tick, cc, value, channel: 0 }))
  print()
  const onset = clip.notes[0].tick * 25
  const omega = (2 * Math.PI * 6) / 48000
  let integrated = 0,
    index = 0,
    max = 0
  for (let i = onset; i < 24000; i++) {
    while (index + 1 < messages.length && messages[index + 1].tick * 25 <= i) index++
    const { depth, pitch } = messages[index]
    max = Math.max(max, Math.abs(left[i] - Math.sin(2 * Math.PI * integrated)))
    const angle = omega * (i - onset)
    const vibrato = (((depth * Math.LN2) / 1200) * (Math.cos(angle) - Math.cos(angle + omega))) / omega
    integrated += ((440 * pitch) / 48000) * (1 + vibrato)
  }
  assert.ok(max < 1e-6, 'carrier phase error ' + max)
  const engine = new Renderer(song, sources)
  engine.seek(7521)
  const l = new Float32Array(12000)
  engine.render(l, new Float32Array(l.length))
  assert.deepEqual(l, left.slice(7521, 19521))
  const live = new Renderer(song, sources)
  const a = new Float32Array(24000),
    b = new Float32Array(a.length)
  let position = 0
  for (const m of messages) {
    if (position < onset && m.tick * 25 >= onset) {
      live.render(a, b, position, onset - position, true)
      live.note('notes', 69, 127)
      position = onset
    }
    live.render(a, b, position, m.tick * 25 - position, true)
    position = m.tick * 25
    live.control('notes', m.cc, m.value)
  }
  live.render(a, b, position, a.length - position, true)
  assert.deepEqual(a, left.slice(0, a.length))
})

test('an abrupt vibrato lane move changes frequency without a phase jump across variable callback sizes', () => {
  const { song, sources, track, print, left } = instrument({
    type: 'synth',
    params: { attack: 0, gainDb: 0, vibrato: 30, rate: 6 },
  })
  track.automation = [
    {
      param: 'instrument:vibrato',
      points: [
        { frame: 3777, value: 0, curve: 0 },
        { frame: 3778, value: 100, curve: 0 },
        { frame: 8213, value: 100, curve: 0 },
        { frame: 8214, value: 0, curve: 0 },
      ],
    },
  ]
  print()
  let phase = 0,
    peak = 0
  const omega = (2 * Math.PI * 6) / 48000
  for (let i = 0; i < 22000; i++) {
    peak = Math.max(peak, Math.abs(Math.sin(phase * 2 * Math.PI) - left[i]))
    const depth = i >= 3778 && i < 8214 ? 100 : 0
    const amount = (((depth * Math.LN2) / 1200) * (Math.cos(omega * i) - Math.cos(omega * (i + 1)))) / omega
    phase += (440 * (1 + amount)) / 48000
  }
  assert.ok(peak < 1e-6)
  const engine = new Renderer(song, sources)
  const l = new Float32Array(22000),
    r = new Float32Array(l.length)
  for (let i = 0; i < l.length; i += 113) engine.render(l, r, i, Math.min(113, l.length - i))
  assert.deepEqual(l, left.slice(0, l.length))
})

test('pad outputs are processed exactly once by their independent mixer strips, including solo and mute', () => {
  const { song, clip, track, left, right, print, sources } = instrument(makeInstrument('drums'))
  const bus = testTrack('kick', 'bus')
  song.tracks.unshift(bus)
  clip.notes[0].pitch = 36
  track.instrument!.outputs = { '36': bus.id }
  bus.effects = [testEffect('eq', { freq: 90, gain: 6 })]
  bus.pan = -1
  print()
  const solo = left.slice()
  assert.ok(solo.some((x) => x !== 0))
  assert.ok(right.every((x) => x === 0))
  clip.notes.push({ ...clip.notes[0], pitch: 38, id: 'snare' })
  print()
  assert.ok(right.some((x) => x !== 0))
  bus.solo = true
  print()
  assert.deepEqual(left, solo)
  assert.ok(right.every((x) => x === 0))
  bus.muted = true
  print()
  assert.ok(left.every((x) => x === 0))
  track.instrument!.outputs = { '36': track.id }
  assert.throws(() => new Renderer(song, sources), /feedback/)
})

test('stopped previews survive a graph edit, held notes sustain, note-off and panic release cleanly', () => {
  const { song, track, clip, sources } = instrument()
  clip.notes = []
  const deck = new Deck(song, sources, 48000)
  const l = new Float32Array(1024),
    r = new Float32Array(1024)
  deck.note(track.id, 69, 127)
  deck.render(l, r)
  assert.ok(l.some((x) => x > 0.9))
  track.name = 'Renamed'
  deck.update(song, sources)
  deck.control(track.id, 64, 127)
  deck.note(track.id, 69, 0)
  deck.render(l, r)
  assert.ok(l.subarray(800).some((x) => x > 0.9))
  assert.equal(deck.frame, 0)
  deck.control(track.id, 64, 0)
  deck.render(l, r)
  assert.ok(l.subarray(480).every((x) => x === 0))
  deck.note(track.id, 60, 127)
  deck.note(track.id, 60, 0)
  deck.render(l, r)
  assert.ok(l.some((x) => x > 0.7))
  deck.note(track.id, 61, 77)
  deck.panic()
  deck.render(l, r)
  assert.ok(l.subarray(300).every((x) => x === 0))
})

test('cutting a selection releases held voices and excludes attacks beyond the cut', () => {
  const { song, clip, sources } = instrument()
  clip.notes.push({ ...clip.notes[0], id: 'late', tick: 100 })
  const renderer = new Renderer(song, sources)
  const l = new Float32Array(4800),
    r = new Float32Array(4800)
  renderer.render(l, r, 0, 2500)
  renderer.releaseSources()
  renderer.render(l, r, 2500)
  assert.ok(l.subarray(2500, 2600).some((x) => Math.abs(x) > 0.5))
  assert.ok(l.subarray(2980).every((x) => x === 0))
})

test('instrument and MIDI clip gain lanes combine at the note and strip boundaries', () => {
  const { track, clip, left, print } = instrument()
  print()
  const original = left.slice()
  clip.automation = [{ param: 'gainDb', points: [{ frame: 0, value: -3, curve: 0 }] }]
  track.automation = [{ param: 'instrument:gainDb', points: [{ frame: 0, value: 3, curve: 0 }] }]
  print()
  for (let i = 0; i < left.length; i++) assert.ok(Math.abs(left[i] - original[i]) < 1e-7)
  track.automation.push({ param: 'instrument:cutoff', points: [{ frame: 0, value: 40, curve: 0 }] })
  print()
  assert.ok(left.subarray(1800, 8000).every((v) => Math.abs(v) < 0.12))
})

test('sample pitch correction combines tune cents with fractional roots and honors zone balance', () => {
  const { print, sources, left, right } = instrument({
    type: 'sampler',
    params: { attack: 0, gainDb: 0 },
    zones: [{ assetId: 'tone', root: 69.5, tune: 50, low: 69, high: 69, pan: -1 }],
  })
  const sample = Float32Array.from({ length: 500 }, (_, i) => Math.cos(i / 12))
  sources.tone = { rate: 48000, channels: [sample] }
  print()
  assert.deepEqual(left.subarray(0, sample.length), sample)
  assert.ok(right.every((v) => v === 0))
})

test('prepared voice filters match the independent Blackman-sinc equation across phases and rates', () => {
  const taps = PREVIEW_TAPS,
    phases = PREVIEW_PHASES
  for (const bin of [0, 1 / 3, 1, 4, 8, 16, 26, 32]) {
    const filter = bank(bin)
    const cutoff = 0.9 / 2 ** (bin / 4)
    for (let p = 0; p <= phases; p++) {
      const row = Float64Array.from({ length: taps }, (_, k) => {
        const x = Math.PI * (k - taps / 2 + 1 - p / phases)
        const w = 0.42 + 0.5 * Math.cos((2 * x) / taps) + 0.08 * Math.cos((4 * x) / taps)
        return x === 0 ? cutoff : (Math.sin(cutoff * x) / x) * w
      })
      const sum = row.reduce((a, b) => a + b, 0)
      for (let k = 0; k < taps; k++) assert.ok(Math.abs(filter[p * taps + k] - row[k] / sum) < 1e-7)
    }
  }
})

test('sample-rate filtering follows pitch changes and restores the unity waveform on release and seek', () => {
  const { print, sources, left, right, clip, song } = instrument({
    type: 'sampler',
    params: { attack: 0, gainDb: 0, bendRange: 24 },
    zones: [{ assetId: 'probe', root: 69, low: 69, high: 69 }],
  })
  const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((i * 15000 * 2 * Math.PI) / 48000))
  const low = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((i * 5000 * 2 * Math.PI) / 48000))
  sources.probe = { rate: 48000, channels: [tone, low] }
  clip.controllers = [
    { tick: 160, cc: -1, value: 4096, channel: 0 },
    { tick: 640, cc: -1, value: 0, channel: 0 },
  ]
  print()
  let alias = 0,
    pass = 0
  for (let i = 4000; i < 16000; i++) {
    alias += left[i] ** 2
    pass += right[i] ** 2
  }
  assert.ok(10 * Math.log10(alias / 6000) < -65)
  assert.ok(Math.abs(10 * Math.log10(pass / 6000)) < 0.01)
  for (let i = 16000; i < 24000; i++) assert.equal(left[i], tone[i + 12000])
  const engine = new Renderer(song, sources)
  const l = new Float32Array(5000),
    r = new Float32Array(l.length)
  engine.seek(13411)
  engine.render(l, r)
  assert.deepEqual(l, left.slice(13411, 18411))
  assert.deepEqual(r, right.slice(13411, 18411))
})

test('Cascade ladder attenuates closed-filter harmonics and remains stable during a high-resonance sweep', () => {
  const synth = makeInstrument('analog')
  synth.params.wave = 0
  synth.params.filterEnv = synth.params.keyTrack = synth.params.sub = synth.params.detune = 0
  synth.params.drive = 0
  synth.params.cutoff = 30
  const { track, left, print } = instrument(synth)
  print()
  assert.ok(left.subarray(10000, 20000).every((sample) => Math.abs(sample) < 0.0001))
  track.automation = [
    { param: 'instrument:drive', points: [{ frame: 0, value: 24, curve: 0 }] },
    { param: 'instrument:resonance', points: [{ frame: 0, value: 1, curve: 0 }] },
    {
      param: 'instrument:cutoff',
      points: [
        { frame: 0, value: 30, curve: 1 },
        { frame: 12000, value: 20000, curve: -0.5 },
        { frame: 24000, value: 30, curve: 0 },
      ],
    },
  ]
  print()
  assert.ok(left.every((sample) => Number.isFinite(sample) && Math.abs(sample) < 12))
  assert.ok(left.subarray(10000, 12500).some((sample) => Math.abs(sample) > 0.05))
})

test('registered pitch sensitivity and coarse/fine tuning change channel pitch without moving the prior phase', () => {
  const x = new Expression()
  x.apply(0, 101, 0)
  x.apply(0, 100, 0)
  x.apply(0, 6, 12)
  x.apply(0, 38, 50)
  x.apply(0, -1, -8192)
  assert.ok(Math.abs(x.pitch - 2 ** (-12.5 / 12)) < 1e-14)
  const first = x.at(128)
  x.apply(128, 100, 1)
  x.apply(128, 6, 96)
  assert.equal(x.at(128), first)
  assert.equal(x.pitch, 0.5)
  const second = x.at(256)
  x.apply(256, 100, 2)
  x.apply(256, 6, 76)
  assert.equal(x.at(256), second)
  assert.equal(x.pitch, 1)
  x.apply(256, 101, 127)
  x.apply(256, 100, 127)
  x.apply(256, 6, 1)
  assert.equal(x.pitch, 1)
  x.apply(256, 0, 2)
  x.apply(256, 32, 7)
  x.apply(256, -2, 61)
  assert.equal(x.bank, 263)
  assert.equal(x.program, 61)
})

test('monophonic analog glide starts near the prior pitch and converges to the new one without unstable output', () => {
  const synth = makeInstrument('analog')
  Object.assign(synth.params, {
    voices: 1,
    glide: 0.08,
    wave: 0,
    drive: 0,
    sub: 0,
    detune: 0,
    keyTrack: 0,
    attack: 0.0001,
    cutoff: 20000,
    filterEnv: 0,
    resonance: 0,
  })
  const { clip, left, print } = instrument(synth)
  const first = clip.notes[0]
  first.pitch = 57
  clip.notes.push({ ...first, id: 'legato', pitch: 69, tick: 480, duration: 1400 })
  print()
  function crossings(from: number, to: number) {
    let count = 0
    for (let i = from; i < to; i++) if (left[i] > 0 && left[i - 1] <= 0) count++
    return count
  }
  assert.ok(left.every(Number.isFinite))
  const early = crossings(12200, 14600) * 20
  const settled = crossings(35000, 44600) * 5
  assert.ok(early > 240 && early < 340)
  assert.ok(Math.abs(settled - 440) <= 5)
})

test('a simultaneous event burst never exceeds the configured polyphony by overlapping stolen tails', () => {
  const { clip, left, print } = instrument({
    type: 'synth',
    params: { voices: 2, attack: 0, release: 0.1, gainDb: 0 },
  })
  const original = clip.notes[0]
  clip.notes = Array.from({ length: 256 }, (_, i) => ({ ...original, id: 'burst-' + i }))
  print()
  assert.ok(left.some((x) => x > 1.9))
  assert.ok(left.every((x) => Math.abs(x) <= 2))
})
