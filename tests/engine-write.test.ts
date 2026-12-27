import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import { type WriteMonitorEntry, validateWrite } from '../src/engine/write-monitor'
import { testEffect, testSession, testTrack, testClip } from '../scripts/engine-fixtures'
import type { Sources, Song } from '../src/model'

const base: WriteMonitorEntry = {
  trackId: 'audio',
  param: 'gainDb',
  value: -12,
  trim: false,
  start: 0,
  end: 12000,
  pass: 0,
  min: -60,
  max: 12,
}
const amplitude = (db: number) => 10 ** (db / 20)
function constant() {
  const fixture = testSession(24000)
  fixture.left.fill(0.25)
  fixture.right.fill(-0.125)
  return fixture
}
function render(deck: Deck, n: number, size = 131) {
  const l = new Float32Array(n),
    r = l.slice()
  for (let i = 0; i < n; i += size) deck.render(l.subarray(i, i + size), r.subarray(i, i + size))
  return [l, r]
}
function start(song: Song, sources: Sources, entries: WriteMonitorEntry[], frame = 0, rate = 48000) {
  const deck = new Deck(song, sources, rate)
  deck.play(frame, false, 0, true)
  deck.writeMonitor(entries, 44, 0, sources, song)
  return deck
}
function close(x: number, y: number, message = '') {
  assert.ok(Math.abs(x - y) < 1e-7, message + ' ' + x + ' vs ' + y)
}

test('a held latch stays audible ahead of the editor, scalar moves retain the graph and the print stays original', () => {
  const { song, sources } = constant()
  const original = structuredClone(song)
  const deck = start(song, sources, [{ ...base, value: -60, end: 22000 }])
  const renderer = deck.renderer
  const [l] = render(deck, 6900)
  assert.equal(l[0], 0.25)
  for (let i = 300; i < l.length; i++) close(l[i], 0.00025)
  for (let k = 0; k < 150; k++) {
    deck.writeMonitor([{ ...base, value: -k / 5, end: 22000 }], 44, 0, sources)
    assert.equal(deck.renderer, renderer)
    render(deck, 37)
  }
  const [held] = render(deck, 480)
  close(held[479], 0.25 * amplitude(-149 / 5))
  deck.writeMonitor([], 44, 0, sources)
  const [released] = render(deck, 600)
  close(released[0], held[479])
  assert.equal(released[240], 0.25)
  const clean = new Renderer(song, sources)
  const a = new Float32Array(16000)
  clean.render(a, new Float32Array(a.length))
  assert.ok(a.every((x) => x === 0.25))
  assert.deepEqual(song, original)
})

test('absolute punch and clip-local gain are half-open, including a compensated loop wrap and stale control packets', () => {
  const { song, sources, clip } = constant()
  clip.start = 1000
  clip.length = 18000
  song.loopEnabled = true
  song.loop = { start: 1000, end: 5000 }
  song.master.effects = [testEffect('limiter', { lookahead: 12, threshold: 0 })]
  const entry = { ...base, clipId: clip.id, value: -9, start: 1711, end: 5000 }
  const deck = start(song, sources, [entry], 1000)
  const [l] = render(deck, 4500)
  assert.ok(l.slice(0, 711).every((v) => v === 0.25))
  close(l[1800], 0.25 * amplitude(-9))
  assert.ok(l.slice(4000).every((v) => v === 0.25))
  assert.equal(deck.wraps, 1)
  deck.writeMonitor([entry], 44, 0, sources)
  deck.writeMonitor([entry], 45, 0, sources, song)
  assert.ok(render(deck, 2200)[0].every((v) => v === 0.25))
})

test('trim applies to each original curved lane before LFO, macro, controller and follower destinations', () => {
  const { song, sources, track } = constant()
  const key = testTrack('key')
  key.clips = [testClip('detector', 24000)]
  sources.detector = { rate: 48000, channels: [new Float32Array(24000).fill(0.25)] }
  track.solo = true
  track.macros = [{ id: 'm', name: 'Level', value: 0.5, targets: [{ param: 'gainDb', amount: 4 }] }]
  track.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -4, curve: 1 },
        { frame: 8000, value: 4, curve: 0 },
      ],
      lfo: { shape: 'square', periodTicks: 960, depth: 3 },
      mod: { source: 'follower', depth: -4, trackId: 'key', attack: 0, release: 0 },
    },
  ]
  song.tracks.push(key)
  const d = start(song, sources, [
    { ...base, value: -7, trim: true },
    { ...base, trackId: 'master', value: -6 },
  ])
  const [l] = render(d, 8000)
  for (let i = 400; i < l.length; i++)
    close(l[i], 0.25 * amplitude(-4 + 8 * (i / 8000) ** 4 - 7 + 3 + 2 - 1 - 6))
  close(d.meters()['mod:audio:gainDb'][0], -4 + 8 * (7999 / 8000) ** 4 - 7 + 3 + 2 - 1)
})

test('writes reach pan, width, input trim, master, pre-sends, macros and dry insert controls', () => {
  for (const key of [
    'pan',
    'width',
    'trimDb',
    'master',
    'send:fx:db',
    'macro:m',
    'fx:test-imaging:mid',
    'fx:test-imaging:wet',
  ]) {
    const { song, sources, track } = constant()
    const entry = { ...base, param: key }
    switch (key) {
      case 'pan':
        Object.assign(entry, { min: -1, max: 1, value: 0.8 })
        break
      case 'width':
        Object.assign(entry, { min: 0, max: 2, value: 0 })
        break
      case 'master':
        Object.assign(entry, { trackId: 'master', param: 'gainDb' })
        break
      case 'send:fx:db':
        track.sends = [{ to: 'fx', pre: true, db: -60 }]
        track.gainDb = -120
        song.tracks.push(testTrack('fx', 'return'))
        break
      case 'macro:m':
        track.macros = [{ id: 'm', value: 0.25, name: 'Test', targets: [{ param: 'gainDb', amount: -12 }] }]
        Object.assign(entry, { value: 1, min: 0, max: 1 })
        break
      case 'fx:test-imaging:mid':
        track.effects = [testEffect('imaging', { width: 1 })]
        break
      case 'fx:test-imaging:wet':
        track.effects = [testEffect('imaging', { width: 1, mid: -12 }, 0)]
        Object.assign(entry, { min: 0, max: 1, value: 1 })
        break
    }
    const deck = start(song, sources, [entry])
    const [a, b] = render(deck, 3200)
    const written = structuredClone(song)
    const target = entry.trackId === 'master' ? written.master : written.tracks[0]
    target.automation.push({ param: entry.param, points: [{ frame: 0, value: entry.value, curve: 0 }] })
    const x = new Float32Array(3200),
      y = new Float32Array(3200)
    new Renderer(written, sources).render(x, y)
    close(a[1000], x[1000], key)
    close(b[1000], y[1000], key)
  }
})

test('instrument, MIDI clip, linked clip and group lanes hear the held override once per voice', () => {
  const { song, sources, track } = constant()
  track.kind = 'instrument'
  track.instrument = { type: 'synth', params: { attack: 0, gainDb: 0 } }
  track.clips = [
    {
      id: 'n',
      kind: 'midi',
      startTick: 0,
      lengthTicks: 960,
      name: 'Probe',
      gainDb: 0,
      start: 0,
      length: 24000,
      fadeIn: 0,
      fadeOut: 0,
      notes: [{ id: 'k', pitch: 69, velocity: 127, tick: 0, duration: 960 }],
      controllers: [],
    },
  ]
  const destination = testTrack('dest', 'instrument')
  destination.midiInput = { trackId: track.id, transpose: 0, velocity: 1 }
  destination.instrument = structuredClone(track.instrument)
  song.tracks.push(destination)
  const entries = [
    { ...base, clipId: 'n', value: -6 },
    { ...base, param: 'instrument:gainDb', value: -6 },
    { ...base, trackId: 'dest', param: 'instrument:gainDb', value: -6, trim: true },
  ]
  const d = start(song, sources, entries)
  const [l] = render(d, 6000)
  for (let i = 350; i < l.length; i++)
    close(l[i], 2 * amplitude(-12) * Math.sin((i * 440 * Math.PI * 2) / 48000))
})

test('stop, seek, project replacement and token changes release the transient state', () => {
  for (const action of ['stop', 'seek', 'edit']) {
    const { song, sources } = constant()
    const deck = start(song, sources, [base])
    render(deck, 2000)
    if (action === 'stop') {
      deck.stop()
      deck.play(1000)
    }
    if (action === 'seek') deck.seek(1000)
    if (action === 'edit') deck.update(structuredClone(song), sources)
    deck.writeMonitor([base], 44, 0, sources)
    assert.ok(
      render(deck, 800)[0]
        .slice(300)
        .every((x) => x === 0.25),
      action,
    )
  }
  for (const bad of [{ value: NaN }, { end: 0 }, { pass: -1 }, { min: 22 }]) {
    assert.throws(() => validateWrite([{ ...base, ...bad }]), RangeError)
  }
})

test('a monitor release followed immediately by a backward seek cannot resurrect the held value', () => {
  const { song, sources } = constant()
  const d = start(song, sources, [base])
  render(d, 3100)
  d.writeMonitor([], 44, 0, sources)
  d.seek(1500)
  assert.ok(
    render(d, 1400)[0]
      .slice(300)
      .every((x) => x === 0.25),
  )
})

test('a narrow protected punch reaches its intended value without changing either adjacent frame', () => {
  for (const length of [1, 2, 3, 19, 128, 400]) {
    const { song, sources } = constant()
    const d = start(song, sources, [{ ...base, start: 1300, end: 1300 + length }])
    const [a] = render(d, 2200)
    assert.equal(a[1299], 0.25)
    assert.equal(a[1300 + length], 0.25)
    close(a[1300 + Math.floor(length / 2)], 0.25 * amplitude(-12))
  }
})

test('a future time-control punch leaves the original integer delay untouched beforehand', () => {
  const { song, sources, track, left, right } = constant()
  left.fill(0)
  right.fill(0)
  left[100] = 0.75
  left[6400] = 0.5
  track.effects = [testEffect('delay', { feedback: 0, time: 373.5 / 48000 })]
  const d = start(song, sources, [
    { ...base, param: 'fx:test-delay:time', start: 5000, value: 0.01, min: 0.001, max: 2 },
  ])
  const [out] = render(d, 8200)
  assert.equal(out[473], 0)
  assert.equal(out[474], 0.75)
  assert.equal(out[6880], 0.5)
})

test('monitoring a dry parallel insert never dilutes the original path outside its active window', () => {
  const { song, sources, track } = constant()
  track.effects = [
    { ...testEffect('imaging', { mid: 6, side: 6, width: 1 }), id: 'loud', parallel: 'p' },
    { ...testEffect('imaging', { mid: -6, side: -6, width: 1 }, 0), id: 'soft', parallel: 'p' },
  ]
  const d = start(song, sources, [
    { ...base, param: 'fx:soft:wet', min: 0, max: 1, value: 1, start: 2000, end: 7500 },
  ])
  const [l] = render(d, 10000)
  close(l[1200], 0.25 * amplitude(6))
  close(l[4000], 0.125 * (amplitude(6) + amplitude(-6)))
  close(l[7500], 0.25 * amplitude(6))
  for (let i = 1; i < l.length; i++) assert.ok(Math.abs(l[i] - l[i - 1]) < 0.003)
})

test('the live sidechain detector follows a held threshold and returns to ordinary gain after its release', () => {
  const { song, sources, track } = constant()
  const key = testTrack('key')
  key.clips = [testClip('trigger', 24000)]
  sources.trigger = { rate: 48000, channels: [new Float32Array(24000).fill(1)] }
  key.effects = [testEffect('limiter', { threshold: 0, lookahead: 5 })]
  track.solo = true
  track.effects = [
    {
      ...testEffect('compressor', { threshold: 0, ratio: 4, release: 0.005, attack: 0.0001 }),
      sidechain: 'key',
    },
  ]
  song.tracks.push(key)
  const entry = {
    ...base,
    param: 'fx:test-compressor:threshold',
    value: -24,
    min: -80,
    max: 0,
    start: 1500,
    end: 10000,
  }
  const d = start(song, sources, [entry])
  const [first] = render(d, 4400)
  assert.ok(first.slice(0, 1500).every((x) => x === 0.25))
  close(first[3000], 0.25 * amplitude(-18))
  close(d.meters()['gr:test-compressor'][0], 18)
  d.writeMonitor([{ ...entry, value: -12 }], 44, 0, sources)
  const [second] = render(d, 11000)
  close(second[4600], 0.25 * amplitude(-9), 'detector release')
  close(second[10999], 0.25)
})

test('the live instrument uses the arrangement cursor for writes while note age stays on its private counter', () => {
  const { song, track, sources } = constant()
  track.kind = 'instrument'
  track.clips = []
  track.instrument = { type: 'synth', params: { attack: 0, gainDb: 0 } }
  const d = start(song, sources, [{ ...base, param: 'instrument:gainDb', start: 11800, end: 17200 }], 11900)
  d.note(track.id, 69, 127)
  const [l] = render(d, 6400)
  for (let i = 400; i < 5000; i++) close(l[i], Math.sin((i * 440 * Math.PI * 2) / 48000) * amplitude(-12))
  for (let i = 5300; i < l.length; i++) close(l[i], Math.sin((i * 440 * Math.PI * 2) / 48000))
})

test('group trim clamps each target independently and never replaces the member’s own envelope', () => {
  const { song, track, sources } = constant()
  const other = testTrack('other')
  track.pan = -1
  other.pan = 1
  other.clips = [testClip('fixture', 24000)]
  track.gainDb = -57
  other.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -2, curve: 0 },
        { frame: 3000, value: 5, curve: 0 },
      ],
    },
  ]
  song.tracks.push(other)
  const d = start(song, sources, [
    { ...base, trim: true },
    { ...base, trackId: 'other', trim: true },
  ])
  const [l, r] = render(d, 5500)
  close(l[2100], 0.25 * amplitude(-60))
  close(r[2100], -0.125 * amplitude(-2 + 7 * 0.7 - 12))
  close(r[4000], -0.125 * amplitude(-7))
})
