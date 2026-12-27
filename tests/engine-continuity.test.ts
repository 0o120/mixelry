import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import type { Song } from '../src/model'
import { makeInstrument } from '../src/engine/instruments'
import { testSession, testEffect, testSong, testTrack } from '../scripts/engine-fixtures'

function lookahead(song: Song, milliseconds: number) {
  const next = structuredClone(song)
  next.master.effects = milliseconds ? [testEffect('limiter', { threshold: 0, lookahead: milliseconds })] : []
  return next
}
function peakError(a: Float32Array, b: Float32Array | number[]) {
  let peak = 0
  for (let i = 0; i < a.length; i++) peak = Math.max(peak, Math.abs(a[i] - b[i]))
  return peak
}
function play(deck: Deck, frames: number) {
  const l = new Float32Array(frames),
    r = new Float32Array(frames)
  for (let i = 0; i < frames; i += 137) deck.render(l.subarray(i, i + 137), r.subarray(i, i + 137))
  return l
}

test('a neutral lookahead toggle preserves actual delay and room history as well as the single recording tap', () => {
  for (const rate of [44100, 48000, 96000])
    for (const [before, after] of [
      [0, 5],
      [5, 0],
      [20, 2],
      [1, 15],
    ]) {
      const { song, sources, track } = testSession(24000)
      track.effects = [
        testEffect('delay', { time: 0.027, feedback: 0.57 }),
        testEffect('reverb', { decay: 0.75, preDelay: 0 }, 0.32),
      ]
      const a = lookahead(song, before),
        b = lookahead(song, after)
      const deck = new Deck(a, sources, rate)
      deck.play(0, true)
      const captured: number[] = []
      deck.capture('audio', (x, _y, n) => {
        for (let i = 0; i < n; i++) captured.push(x[i])
      })
      const offset = 8301,
        length = 8201
      play(deck, offset)
      deck.update(b, sources)
      const live = play(deck, length)
      const original = new Float32Array(length + offset)
      new Renderer(a, sources, rate).render(original, new Float32Array(original.length))
      const delta = peakError(original.subarray(offset), live)
      const message = rate + ' Hz ' + before + '→' + after + ' ms'
      assert.ok(delta < 1e-6, message + ' maximum deviation ' + delta)
      assert.equal(captured.length, original.length)
      assert.ok(peakError(original, captured) < 1e-6, message + ' capture mismatch')
      assert.ok(Math.abs(deck.frame - (original.length * 48000) / rate) < 1e-7)
      assert.equal(deck.transitioning, false)
    }
})

test('a held live key survives compensation changes whether the transport is parked or rolling', () => {
  for (const running of [false, true])
    for (const [before, after] of [
      [0, 9],
      [5, 0],
      [15, 2],
    ]) {
      const song = testSong()
      const strip = testTrack('key', 'instrument')
      strip.instrument = { type: 'synth', params: { attack: 0, release: 0.004, gainDb: -6 } }
      song.tracks.push(strip)
      const deck = new Deck(lookahead(song, before), {}, 48000)
      if (running) deck.play(0, false, 0, true)
      deck.note(strip.id, 69, 127)
      play(deck, 4151)
      deck.update(lookahead(song, after), {})
      const out = play(deck, 5000)
      assert.ok(
        out.subarray(-500).some((x) => Math.abs(x) > 0.49),
        'A held key disappeared',
      )
      let step = 0
      for (let i = 1; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - out[i - 1]))
      assert.ok(step < 0.04, 'Abrupt held oscillator step ' + step)
      assert.equal(deck.frame, running ? 9151 : 0)
      deck.note(strip.id, 69, 0)
      assert.ok(
        play(deck, 2048)
          .subarray(-500)
          .every((x) => x === 0),
      )
    }
})

test('the loop fade does not introduce a full-scale dip on an uninterrupted intro', () => {
  const { song, sources, left, right } = testSession(4800)
  left.fill(0.5)
  right.fill(-0.5)
  song.loopEnabled = true
  song.loop = { start: 512, end: 1500 }
  song.loopFade = 128
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const a = play(deck, 2550)
  assert.ok(a.slice(0, 1372).every((x) => x === 0.5))
  assert.equal(a[1500], 0)
  assert.equal(a[1628], 0.5)
  for (let i = 1; i < a.length; i++) assert.ok(Math.abs(a[i] - a[i - 1]) < 0.007)
})

test('a graph refresh leaves an active click and its phase intact', () => {
  const { song, sources, left, right } = testSession(24000)
  left.fill(0)
  right.fill(0)
  const clean = new Deck(song, sources, 48000),
    adjusted = new Deck(song, sources, 48000)
  for (const deck of [clean, adjusted]) {
    deck.click = true
    deck.play(0)
    play(deck, 207)
  }
  adjusted.update(structuredClone(song), sources)
  assert.equal(peakError(play(adjusted, 1800), play(clean, 1800)), 0)
})

test('active seeks from digital silence suppress a hard destination step without changing either timeline', () => {
  const { song, sources, left, right, track } = testSession(12000)
  left.fill(0, 0, 4000)
  right.fill(0, 0, 4000)
  left.fill(0.75, 4000)
  right.fill(-0.25, 4000)
  song.cue = { gainDb: 0, tracks: { [track.id]: { db: 0, pre: true } } }
  const deck = new Deck(song, sources, 48000)
  const a = new Float32Array(512),
    b = a.slice(),
    x = a.slice(),
    y = a.slice()
  deck.play(0)
  deck.render(a, b, x, y)
  deck.seek(5120)
  deck.render(a, b, x, y)
  assert.equal(a[0], 0)
  assert.equal(a[288], 0.75)
  assert.deepEqual(a, x)
  assert.deepEqual(b, y)
  assert.equal(deck.frame, 5632)
  for (let i = 1; i < a.length; i++) assert.ok(Math.abs(a[i] - a[i - 1]) < 0.005)
})

test('interrupting a bypass fade repeatedly keeps the main and cue monitor paths continuous', () => {
  const { song, sources, left, right, track } = testSession(20000)
  left.fill(0.125)
  right.fill(0.125)
  song.cue = { gainDb: 0, tracks: { [track.id]: { db: 0, pre: true } } }
  const wet = structuredClone(song)
  wet.tracks[0].effects = [testEffect('imaging', { mid: 12 })]
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  let peak = 0,
    last = 0.125,
    lastCue = 0.125,
    worstCue = 0
  function block(n: number) {
    const a = new Float32Array(n),
      b = a.slice(),
      x = a.slice(),
      y = a.slice()
    deck.render(a, b, x, y)
    for (let i = 0; i < n; i++) {
      peak = Math.max(peak, Math.abs(a[i] - last))
      worstCue = Math.max(worstCue, Math.abs(x[i] - lastCue))
      last = a[i]
      lastCue = x[i]
    }
  }
  block(500)
  for (let i = 0; i < 49; i++) {
    deck.update(i % 2 ? song : wet, sources)
    block([64, 1, 128, 197, 31, 137, 287][i % 7])
  }
  block(700)
  assert.ok(peak < 0.01, 'main step ' + peak)
  assert.ok(worstCue < 0.01, 'cue step ' + worstCue)
  assert.ok(Math.abs(last - 0.125 * 10 ** 0.6) < 1e-7)
  assert.equal(last, lastCue)
  assert.equal(deck.transitioning, false)
})

test('rapid identical graph changes preserve the evolving source exactly during loop wraps', () => {
  const { song, sources } = testSession(8000)
  song.loopEnabled = true
  song.loop = { start: 178, end: 729 }
  const clean = new Deck(song, sources, 48000),
    changed = new Deck(song, sources, 48000)
  clean.play(0)
  changed.play(0)
  for (let i = 0; i < 52; i++) {
    changed.update(structuredClone(song), sources)
    const n = [151, 37, 29, 73][i % 4]
    assert.equal(peakError(play(clean, n), play(changed, n)), 0)
    assert.equal(changed.frame, clean.frame)
  }
})

test('a disabled metronome finishes a short ramp on both routes without re-triggering', () => {
  const { song, sources, left, right } = testSession(48000)
  left.fill(0)
  right.fill(0)
  song.cue = { gainDb: 0, click: true, tracks: {} }
  song.clickSettings = { accent: -6, level: -12, highHz: 500, lowHz: 400, subdivisions: 2 }
  const deck = new Deck(song, sources, 48000)
  deck.click = true
  deck.play(0)
  const start = play(deck, 25)
  assert.ok(start[24] > 0.4)
  deck.click = false
  deck.setCue({ ...song.cue, click: false })
  const a = new Float32Array(24000),
    b = a.slice(),
    x = a.slice(),
    y = a.slice()
  deck.render(a, b, x, y)
  let prior = start[24]
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(prior - a[i]) < 0.04)
    prior = a[i]
  }
  assert.deepEqual(a, x)
  assert.ok(a.slice(144).every((v) => v === 0))
})

test('removing a delayed cue send or the whole cue finishes the fader move before silence', () => {
  for (const all of [false, true]) {
    const { song, track, sources, left, right } = testSession(8192)
    left.fill(0.75)
    right.fill(-0.75)
    track.gainDb = -120
    song.master.effects = [testEffect('limiter', { lookahead: 12 })]
    song.cue = { gainDb: 0, tracks: { [track.id]: { db: 0, pre: true } } }
    const deck = new Deck(song, sources, 48000)
    deck.play(0)
    const a = new Float32Array(1024),
      b = a.slice(),
      x = a.slice(),
      y = a.slice()
    deck.render(a, b, x, y)
    assert.equal(x[1023], 0.75)
    deck.setCue(all ? undefined : { gainDb: 0, tracks: {} })
    deck.render(a, b, x, y)
    const wait = all ? 0 : 576
    assert.equal(x[wait + 119], 0.375)
    assert.ok(x.slice(wait + 239).every((v) => v === 0))
    assert.ok(a.every((v) => v === 0))
    for (let i = 1; i < x.length; i++) {
      assert.ok(Math.abs(x[i] - x[i - 1]) < 0.004)
      assert.equal(x[i] + y[i], 0)
    }
    deck.setCue(song.cue)
    deck.render(a, b, x, y)
    assert.equal(x[1023], 0.75)
  }
})

test('an unrelated graph swap preserves the warm low-frequency integrators of an active scheduled key', () => {
  const song = testSong(),
    voice = testTrack('lead', 'instrument')
  voice.instrument = makeInstrument('analog')
  Object.assign(voice.instrument.params, {
    attack: 0,
    cutoff: 90,
    resonance: 0.83,
    gainDb: -8,
    filterEnv: 0,
    keyTrack: 0,
  })
  voice.clips = [
    {
      id: 'held',
      kind: 'midi',
      name: 'Reference',
      start: 0,
      length: 96000,
      startTick: 0,
      lengthTicks: 3840,
      gainDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      controllers: [],
      notes: [{ id: 'n', tick: 0, duration: 2400, pitch: 38, velocity: 100 }],
    },
  ]
  song.tracks.push(voice)
  const clean = new Deck(song, {}, 48000),
    changed = new Deck(song, {}, 48000)
  for (const engine of [clean, changed]) {
    engine.play(0)
    play(engine, 13547)
  }
  const edited = structuredClone(song)
  edited.tracks.push(testTrack('unrelated', 'bus'))
  changed.update(edited, {})
  const delta = peakError(play(clean, 5000), play(changed, 5000))
  assert.ok(delta < 1e-7, 'filter memory error ' + delta)
})

test('compensation changes crossing short loop seams preserve the running delay line and wrap count', () => {
  const { song, track, sources } = testSession(4096)
  song.loopEnabled = true
  song.loop = { start: 127, end: 531 }
  track.effects = [testEffect('delay', { time: 0.013, feedback: 0.48 }, 0.5)]
  const clean = new Deck(song, sources, 48000),
    changed = new Deck(song, sources, 48000)
  for (const deck of [clean, changed]) {
    deck.play(0)
    play(deck, 5033)
  }
  for (const latency of [12, 2, 18, 0]) {
    changed.update(lookahead(song, latency), sources)
    const delta = peakError(play(clean, 2359), play(changed, 2359))
    assert.equal(changed.wraps, clean.wraps)
    assert.equal(changed.frame, clean.frame)
    assert.ok(delta < 1e-6, 'latency ' + latency + ' ms, maximum error ' + delta)
  }
})

test('a held filtered key nine hours into a 44.1 kHz output does not reset at round-off boundaries', () => {
  const song = testSong(),
    track = testTrack('late', 'instrument')
  track.instrument = makeInstrument('analog')
  Object.assign(track.instrument.params, { cutoff: 170, resonance: 0.92, filterEnv: 0 })
  song.tracks = [track]
  function at(position: number) {
    track.clips = [
      {
        id: 'probe',
        kind: 'midi',
        startTick: position / 25,
        start: position,
        lengthTicks: 1920,
        length: 48000,
        name: 'test',
        fadeIn: 0,
        fadeOut: 0,
        gainDb: 0,
        controllers: [],
        notes: [{ id: 'held', tick: 0, duration: 960, pitch: 45, velocity: 110 }],
      },
    ]
    const e = new Renderer(song, {}, 44100)
    e.seek(position)
    const l = new Float32Array(12000),
      r = l.slice()
    for (let i = 0; i < l.length; i += 137) e.render(l, r, i, Math.min(137, l.length - i))
    return l
  }
  assert.ok(peakError(at(0), at(9 * 3600 * 48000)) < 1e-6)
})

test('changes before an echo retain its own processing timeline and the following return state', () => {
  for (const [before, after] of [
    [0, 5],
    [5, 0],
    [15, 2],
    [2, 15],
  ]) {
    const { song, sources, track } = testSession(32000)
    const bus = testTrack('bus', 'bus')
    bus.effects = [testEffect('reverb', { decay: 1, preDelay: 0 }, 0.25)]
    track.output = bus.id
    song.tracks.push(bus)
    const version = (latency: number) => {
      const copy = structuredClone(song)
      copy.tracks[0].effects = [
        ...(latency ? [testEffect('limiter', { threshold: 0, lookahead: latency })] : []),
        testEffect('delay', { time: 0.027, feedback: 0.67 }, 0.8),
      ]
      return copy
    }
    const a = version(before),
      b = version(after)
    const deck = new Deck(a, sources, 48000),
      reference = new Deck(a, sources, 48000)
    for (const e of [deck, reference]) {
      e.play(0)
      play(e, 9911)
    }
    deck.update(b, sources)
    const error = peakError(play(deck, 4096), play(reference, 4096))
    assert.ok(error < 1e-6, before + '→' + after + ' error ' + error)
  }
})

test('parallel branch changes preserve path-specific history even when global latency is constant', () => {
  const { song, sources, track } = testSession(40000)
  const anchor = testTrack('anchor')
  anchor.effects = [testEffect('limiter', { threshold: 0, lookahead: 20 })]
  song.tracks.push(anchor)
  track.effects = [testEffect('delay', { time: 0.017, feedback: 0.32 }, 0.5)]
  song.master.effects = [testEffect('reverb', { decay: 0.62, preDelay: 0 }, 0.32)]
  const clean = new Deck(song, sources, 48000),
    changed = new Deck(song, sources, 48000)
  for (const deck of [clean, changed]) {
    deck.play(0)
    play(deck, 8600)
  }
  for (const time of [7, 2, 15, 0]) {
    const next = structuredClone(song)
    if (time)
      next.tracks[0].effects.unshift({
        ...testEffect('limiter', { threshold: 0, lookahead: time }),
        id: 'changed',
      })
    changed.update(next, sources)
    assert.equal(changed.renderer.latency, 960)
    const delta = peakError(play(clean, 3800), play(changed, 3800))
    assert.ok(delta < 1e-6, time + ' ms, parallel error ' + delta)
  }
})

test('a moving detector path cannot advance a follower through synthetic silence during graph warm-up', () => {
  const { song, sources, track, left, right } = testSession(42000)
  left.fill(0.43)
  right.fill(0.37)
  const key = testTrack('key')
  key.clips = [{ ...track.clips[0], id: 'trigger' }]
  song.tracks.push(key)
  track.solo = true
  track.automation = [
    {
      param: 'gainDb',
      points: [],
      mod: { source: 'follower', trackId: key.id, depth: -24, attack: 0.21, release: 0.12 },
    },
  ]
  const clean = new Deck(song, sources, 48000),
    changed = new Deck(song, sources, 48000)
  for (const deck of [clean, changed]) {
    deck.play(0)
    play(deck, 13540)
  }
  for (const time of [18, 1, 5, 0]) {
    const next = structuredClone(song)
    if (time) next.tracks[1].effects = [testEffect('limiter', { threshold: 0, lookahead: time })]
    changed.update(next, sources)
    const error = peakError(play(clean, 4300), play(changed, 4300))
    assert.ok(error < 1e-6, time + ' ms, follower drift ' + error)
  }
})

test('the current recording owner stamps each MIDI-split fragment while a latency change waits', () => {
  const { song, sources, track, left } = testSession(8192)
  const keys = testTrack('keys', 'instrument'),
    output = testTrack('out', 'instrument')
  keys.muted = output.muted = true
  output.midiInput = {
    trackId: keys.id,
    transpose: 0,
    velocity: 1,
    generator: {
      mode: 'up',
      stepTicks: 2,
      gate: 0.4,
    },
  }
  song.tracks.push(keys, output)
  const deck = new Deck(lookahead(song, 12), sources, 48000)
  deck.play(0, true)
  deck.note(keys.id, 69, 121)
  let written = 0,
    packets = 0
  deck.capture(track.id, (l, _r, size, frame) => {
    assert.equal(frame, written)
    packets++
    for (let i = 0; i < size; i++) assert.equal(l[i], left[written++])
  })
  play(deck, 599)
  deck.update(song, sources)
  assert.equal(deck.tapDelay(track.id), 576)
  play(deck, 1521)
  assert.equal(written, 2120)
  assert.ok(packets > 60)
  assert.equal(deck.tapDelay(track.id), 0)
})

test('upstream mute and bypass changes reach the monitor fade after the master lookahead', () => {
  const { song, track, sources, left, right } = testSession(12000)
  left.fill(0.125)
  right.fill(0.125)
  track.effects = [testEffect('imaging', { mid: 12 })]
  song.master.effects = [testEffect('limiter', { threshold: 0, lookahead: 15 })]
  const muted = structuredClone(song),
    dry = structuredClone(song)
  muted.tracks[0].muted = true
  dry.tracks[0].effects[0].enabled = false
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  let prior = play(deck, 2000).at(-1)!
  for (const target of [muted, song, dry, song]) {
    deck.update(target, sources)
    const next = play(deck, 1300)
    let peak = 0
    for (const value of next) {
      peak = Math.max(peak, Math.abs(value - prior))
      prior = value
    }
    assert.ok(peak < 0.003, 'delayed mute/bypass jump ' + peak)
    const expected = target === muted ? 0 : target === dry ? 0.125 : 0.125 * 10 ** 0.6
    assert.ok(Math.abs(prior - expected) < 1e-7)
  }
})
