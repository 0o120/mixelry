import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Deck } from '../src/engine/deck'
import { Renderer, routing, tailFrames, endFrame } from '../src/engine/render'
import { defaultPicture } from '../src/media/video/types'
import { Envelope, gain, shape, segmentShape } from '../src/engine/math'
import { mixerMoves } from '../src/engine/edits'
import { testClip, testEffect, testSession, testTrack } from '../scripts/engine-fixtures'

function render(engine: Renderer, n: number) {
  const a = new Float32Array(n),
    b = new Float32Array(n)
  engine.render(a, b)
  return { a, b }
}
function peak(x: Float32Array) {
  let top = 0
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i]))
  return top
}

test('the transport ends at the later of the linked picture edge and audio tail, honoring signed sync', () => {
  const { song, track, clip } = testSession(48000)
  track.effects = [testEffect('delay', { time: 0.1, feedback: 0 })]
  clip.start = 24000
  clip.picture = { ...defaultPicture, sync: -4000, durationOffset: 12000 }
  assert.equal(endFrame(song), 80000)
  clip.picture.durationOffset = -2000
  clip.picture.sync = 3000
  assert.equal(endFrame(song), 76800)
  clip.picture.sync = 14000
  assert.equal(endFrame(song), 84000)
  clip.picture.durationOffset = -clip.length
  clip.picture.sync = 120000
  assert.equal(endFrame(song), 76800)
  song.picture = [
    {
      ...defaultPicture,
      kind: 'still',
      id: 'still',
      name: 'Still',
      assetId: 'still',
      offset: 0,
      start: 0,
      length: 96000,
      sync: 500,
    },
  ]
  assert.equal(endFrame(song), 96500)
})

test('optimized gain and curve paths match the direct analytic formulas to double precision tolerances', () => {
  let maximum = 0
  for (let i = 1; i < 100000; i++) {
    const db = -120 + (i * 168) / 100000
    const expected = 10 ** (db / 20)
    maximum = Math.max(maximum, Math.abs(gain(db) / expected - 1))
  }
  assert.ok(maximum < 4e-15, 'Maximum relative gain error ' + maximum)
  for (const curve of [-1, -0.88, -0.57, -0.2, -0.0001, 0, 0.001, 0.13, 0.4, 0.75, 0.999, 1]) {
    const env = new Envelope([
      { frame: 0, value: 0, curve },
      { frame: 10000, value: 1, curve: 0 },
    ])
    let error = 0
    for (let i = 0; i <= 10000; i++) error = Math.max(error, Math.abs(env.at(i) - shape(i / 10000, curve)))
    assert.ok(error < 1e-13, 'Maximum absolute curve error ' + error)
    for (const [a, b] of [
      [-24, 0],
      [24, 0],
      [-100, -80],
      [-18, 12],
    ]) {
      const points = [
        { frame: 0, value: a, curve },
        { frame: 10000, value: b, curve: 0 },
      ]
      const volume = new Envelope(points, undefined, undefined, 0, true)
      let amplitudeError = 0
      for (let i = 0; i <= 10000; i++) {
        const direct = 10 ** ((a + (b - a) * shape(i / 10000, curve)) / 20)
        amplitudeError = Math.max(amplitudeError, Math.abs(volume.amplitude(i) / direct - 1))
      }
      assert.ok(amplitudeError < 1e-9, 'Maximum relative envelope error ' + amplitudeError)
    }
  }
})

test('partial curved envelopes retain the original signal trajectory through interior cuts and repeated trims', () => {
  const duration = 64000
  for (const curve of [-1, -0.74, -0.1, 0, 0.1, 0.66, 1]) {
    const original = (x: number) => -16 + 23 * shape(x, curve)
    for (const [lo, hi] of [
      [0, 0.75],
      [0.1875, 0.75],
      [0.375, 0.625],
      [0.125, 1],
    ]) {
      const length = (hi - lo) * duration
      const a = { frame: 0, value: original(lo), curve, phaseStart: lo, phaseEnd: hi }
      const env = new Envelope(
        [a, { frame: length, value: original(hi), curve: 0 }],
        undefined,
        undefined,
        0,
        true,
      )
      for (let i = 0; i < length; i += 17) {
        const expected = original(lo + i / duration)
        assert.ok(Math.abs(env.at(i) - expected) < 1e-12)
        assert.ok(Math.abs(env.amplitude(i) - gain(expected)) < 1e-12)
      }
      assert.equal(segmentShape(0, a), 0)
      assert.equal(segmentShape(1, a), 1)
    }
  }
})

test('partial normalization stays finite near either endpoint even for tiny subintervals', () => {
  for (const curve of [-1, -0.6, 0.6, 1]) {
    for (const [phaseStart, phaseEnd] of [
      [1 - 1e-12, 1],
      [0.85, 0.85 + 1e-14],
      [0, 1e-290],
      [1e-310, 0.5],
    ]) {
      const p = { value: 1, frame: 0, curve, phaseStart, phaseEnd }
      let last = 0
      for (let i = 0; i <= 100; i++) {
        const value = segmentShape(i / 100, p)
        assert.ok(Number.isFinite(value) && value >= last && value <= 1)
        last = value
      }
    }
  }
})

test('unity, polarity null and floating headroom survive nested buses', () => {
  const { song, sources, track, left, right } = testSession(800)
  left[495] = 4.2
  right[584] = -5.6
  const bus = testTrack('bus', 'bus')
  const second = testTrack('parallel')
  second.clips = [testClip('fixture', 800)]
  second.polarity = true
  track.output = bus.id
  song.tracks.push(second, bus)
  const nulls = render(new Renderer(song, sources), 800)
  assert.equal(peak(nulls.a), 0)
  assert.equal(peak(nulls.b), 0)
  second.muted = true
  const unity = render(new Renderer(song, sources), 800)
  assert.deepEqual(unity.a, left)
  assert.deepEqual(unity.b, right)
})

test('balance, width, mono, dual pan and metering use channel-specific levels', () => {
  const { song, sources, track, left, right } = testSession(8)
  left.fill(0.8)
  right.fill(-0.4)
  track.pan = -1
  track.gainDb = -6
  const engine = new Renderer(song, sources)
  const { a, b } = render(engine, 8)
  assert.ok(Math.abs(a[0] - 0.8 * 10 ** (-6 / 20)) < 5e-8)
  assert.equal(peak(b), 0)
  const meters = engine.meters()
  assert.equal(meters['pre:' + track.id][0], left[0])
  assert.equal(meters[track.id][1], 0)
  assert.equal(engine.meters()[track.id][0], 0)
  track.pan = 0
  track.width = 0
  track.gainDb = 0
  const mono = render(new Renderer(song, sources), 8)
  assert.ok(Math.abs(mono.a[0] - 0.2) < 5e-8)
  assert.deepEqual(mono.a, mono.b)
  track.width = 1
  track.panMode = 'mono'
  const constantPower = render(new Renderer(song, sources), 8)
  assert.ok(Math.abs(constantPower.a[0] - Math.SQRT1_2 * 0.2) < 5e-8)
  track.panMode = 'dual'
  track.pan = 1
  track.panRight = -1
  const swap = render(new Renderer(song, sources), 8)
  assert.deepEqual(swap.a, right)
  assert.deepEqual(swap.b, left)
})

test('live mixer gestures ramp over 5 ms without reinitializing effects or changing the offline snapshot', () => {
  const { song, sources, track, left, right } = testSession(4096)
  left.fill(1)
  right.fill(1)
  const fx = testTrack('echo', 'return')
  track.sends = [{ to: fx.id, pre: false, db: -120 }]
  fx.effects = [testEffect('delay', { time: 0.01, feedback: 0 })]
  song.tracks.push(fx)
  const next = {
    ...song,
    tracks: [{ ...track, gainDb: -120, pan: -1, sends: [{ ...track.sends[0], db: 0 }] }, fx],
  }
  const moves = mixerMoves(song, next)
  assert.equal(moves?.length, 1)
  const engine = new Renderer(song, sources)
  render(engine, 64)
  engine.mix(moves!)
  const { a, b } = render(engine, 1000)
  assert.ok(a[0] > 0.99 && a[0] < 1)
  assert.ok(Math.abs(a[119] - 0.5) < 1e-6)
  assert.ok(Math.abs(b[119] - 0.25) < 1e-6)
  assert.equal(a[239], 0)
  assert.equal(b[239], 0)
  assert.ok(Math.abs(a[599] - 0.25) < 1e-6)
  assert.equal(render(new Renderer(song, sources), 1).a[0], 1)
  assert.equal(render(new Renderer(next, sources), 1).a[0], 0)
  assert.equal(mixerMoves(song, { ...next, tracks: [{ ...track, muted: true }, fx] }), undefined)
  assert.equal(
    mixerMoves(song, { ...next, tracks: [{ ...track, effects: [testEffect('gate')] }, fx] }),
    undefined,
  )
  const adjusted = {
    ...song,
    tracks: [{ ...track, clips: track.clips.map((c) => ({ ...c, gainDb: -12 })) }, fx],
  }
  const clipLevel = mixerMoves(song, adjusted)!
  assert.equal(clipLevel[0].levels[0].gainDb, -12)
  const fader = new Renderer(song, sources)
  fader.mix(clipLevel)
  const changed = render(fader, 1024)
  assert.ok(changed.a[0] > 0.99 && changed.a[0] < 1)
  assert.ok(Math.abs(changed.a[239] - 10 ** (-12 / 20)) < 1e-7)
})

test('live base edits remain audible under LFOs and macros while authored automation stays absolute', () => {
  const { song, sources, track, left, right, clip } = testSession(4096)
  left.fill(0.22)
  right.fill(-0.13)
  const bus = testTrack('return', 'return')
  track.sends.push({ to: bus.id, db: -12, pre: true })
  track.panMode = 'dual'
  track.pan = -0.9
  track.panRight = 0.8
  const params = ['trimDb', 'gainDb', 'pan', 'panRight', 'width', 'send:return:db']
  const amounts = [3, -4, 0.1, 0.1, 0.3, -4]
  track.macros = [
    {
      id: 'control',
      name: 'Adjust',
      value: 0.5,
      targets: params.map((param, i) => ({ param, amount: amounts[i] })),
    },
  ]
  clip.automation = [{ param: 'gainDb', points: [], lfo: { shape: 'sine', periodTicks: 480, depth: 1 } }]
  song.tracks.push(bus)
  for (const fixed of [false, true]) {
    if (fixed) track.automation = [{ param: 'gainDb', points: [{ frame: 0, value: 2, curve: 0 }] }]
    const target = {
      ...track,
      trimDb: -3,
      gainDb: -6,
      pan: -0.4,
      panRight: 0.35,
      width: 0.67,
      clips: [{ ...clip, gainDb: -3 }],
      sends: [{ ...track.sends[0], db: -20 }],
    }
    const next = { ...song, tracks: [target, bus] }
    const moves = mixerMoves(song, next)!
    const e = new Renderer(song, sources)
    const before = render(e, 300)
    e.mix(moves)
    const direct = new Renderer(next, sources)
    direct.seek(300)
    const result = render(e, 1000),
      expected = render(direct, 1000)
    assert.ok(Math.abs(result.a[0] - before.a[299]) < 0.003)
    assert.deepEqual(result.a.slice(240), expected.a.slice(240))
    assert.deepEqual(result.b.slice(240), expected.b.slice(240))
    e.seek(300)
    assert.deepEqual(render(e, 1000), expected)
  }
})

test('polarity moves slew under trim automation and an inactive clip starts at its new gain', () => {
  const { song, sources, track, left, right, clip } = testSession(2048)
  left.fill(1)
  right.fill(1)
  track.automation = [{ param: 'trimDb', points: [{ frame: 0, value: 0, curve: 0 }] }]
  const next = { ...song, tracks: [{ ...track, polarity: true }] }
  const e = new Renderer(song, sources)
  render(e, 8)
  e.mix(mixerMoves(song, next)!)
  const a = render(e, 512).a
  assert.ok(a[0] > 0.99 && a[0] < 1)
  assert.ok(Math.abs(a[119]) < 1e-7)
  assert.equal(a[239], -1)
  clip.start = 512
  const newLevel = { ...song, tracks: [{ ...track, clips: [{ ...clip, gainDb: -12 }] }] }
  const silent = new Renderer(song, sources)
  silent.mix(mixerMoves(song, newLevel)!)
  assert.ok(Math.abs(render(silent, 1024).a[512] - 10 ** (-12 / 20)) < 1e-7)
})

test('pre and post sends obey fader automation and solo-safe return paths once', () => {
  const { song, sources, track, left, right } = testSession(512)
  const ret = testTrack('ret', 'return')
  ret.soloSafe = true
  const other = testTrack('other')
  other.clips = [testClip('fixture', 512)]
  song.tracks.push(ret, other)
  track.solo = true
  track.gainDb = -120
  track.sends = [{ to: ret.id, pre: true, db: 0 }]
  const pre = render(new Renderer(song, sources), 512)
  assert.deepEqual(pre.a, left)
  assert.deepEqual(pre.b, right)
  track.sends[0].pre = false
  const post = render(new Renderer(song, sources), 512)
  assert.equal(peak(post.a), 0)
  assert.equal(peak(post.b), 0)
  track.automation.push({
    param: 'gainDb',
    points: [
      { frame: 127, value: 0, curve: 0 },
      { frame: 128, value: -120, curve: 0 },
    ],
  })
  const automated = render(new Renderer(song, sources), 512)
  assert.equal(automated.a[127], left[127] * 2)
  assert.equal(automated.a[128], 0)
  track.automation.push({ param: 'send:ret:db', points: [{ frame: 0, value: -120, curve: 0 }] })
  assert.equal(render(new Renderer(song, sources), 128).a[127], left[127])
})

test('master-input stems keep sidechains, direct master sends and return latency while excluding inaudible keys', () => {
  const { song, track, sources, left, right } = testSession(8192)
  left.fill(0.125)
  right.fill(-0.25)
  const key = testTrack('key'),
    aux = testTrack('aux', 'return')
  key.clips = [testClip('detector', left.length)]
  key.effects = [testEffect('limiter', { threshold: 0, lookahead: 7 })]
  sources.detector = { rate: 48000, channels: [new Float32Array(left.length).fill(1)] }
  aux.effects = [testEffect('delay', { feedback: 0.2, time: 0.02 }), testEffect('limiter', { lookahead: 5 })]
  track.effects = [
    { ...testEffect('compressor', { threshold: -18, ratio: 4, attack: 0.0001 }), sidechain: key.id },
  ]
  track.gainDb = -6
  track.sends = [
    { to: 'master', db: -6, pre: true },
    { to: aux.id, db: -3, pre: false },
  ]
  track.solo = true
  song.tracks.push(aux, key)
  const full = new Renderer(song, sources)
  const reference = render(full, left.length)
  const parts = song.tracks.map((t) => {
    const engine = new Renderer(song, sources)
    engine.isolateMasterInput(t.id)
    assert.equal(engine.latency, full.latency)
    assert.throws(() => engine.isolateMasterInput(key.id), /fresh/)
    return render(engine, left.length)
  })
  assert.ok(parts[0].a[900] < 0.05 && parts[0].a[900] > 0.02)
  assert.equal(parts[1].a[959], 0)
  assert.ok(parts[1].a[960] > 0)
  assert.equal(peak(parts[2].a), 0)
  assert.equal(peak(parts[2].b), 0)
  for (let i = 0; i < left.length; i++)
    for (const side of ['a', 'b'] as const) {
      assert.ok(Math.abs(reference[side][i] - parts.reduce((sum, part) => sum + part[side][i], 0)) < 2e-8)
    }
  assert.throws(() => new Renderer(song, sources).isolateMasterInput('master'), /non-master/)
  assert.throws(() => new Renderer(song, sources).isolateMasterInput('absent'), /non-master/)
})

test('master input isolation includes raw mapped voices and supported layers once without solo detector leakage', () => {
  const { song, track, sources, left, right } = testSession(2048)
  left.fill(0.35)
  right.fill(0.125)
  const instrument = testTrack('keys', 'instrument')
  instrument.instrument = {
    type: 'synth',
    params: { attack: 0, gainDb: -4 },
    outputs: { '69': 'master' },
    layers: [{ type: 'synth', params: { attack: 0, gainDb: -10 } }],
  }
  instrument.clips = [
    {
      kind: 'midi',
      id: 'notes',
      name: 'Direct probes',
      start: 0,
      length: 2048,
      startTick: 0,
      lengthTicks: 82,
      gainDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      controllers: [],
      notes: [{ id: 'pulse', tick: 0, duration: 81, pitch: 69, velocity: 127 }],
    },
  ]
  song.tracks.push(instrument)
  const engine = new Renderer(song, sources)
  engine.isolateMasterInput(track.id)
  assert.deepEqual(render(engine, 2048).a, left)
  const voices = new Renderer(song, sources)
  voices.isolateMasterInput(instrument.id)
  const only = render(voices, 2048)
  assert.ok(peak(only.a) > 0.9 && peak(only.a) < 1)
  const total = render(new Renderer(song, sources), 2048)
  for (let i = 0; i < left.length; i++) assert.ok(Math.abs(total.a[i] - only.a[i] - left[i]) < 1e-7)
  track.effects = [{ ...testEffect('compressor', { ratio: 1 }), sidechain: instrument.id }]
  track.solo = true
  assert.deepEqual(render(new Renderer(song, sources), 2048).a, left)
})

test('VCA faders multiply automated members without changing pre-fader sends, source gains or routing', () => {
  const { song, track, sources, left, right } = testSession(512)
  left.fill(1)
  right.fill(1)
  track.gainDb = -2
  song.vcas = [
    { id: 'v1', name: 'Band', gainDb: -4, members: [track.id], automation: [] },
    {
      id: 'v2',
      name: 'Trim',
      gainDb: 0,
      members: [track.id],
      automation: [
        {
          param: 'gainDb',
          points: [
            { frame: 127, value: 6, curve: 0 },
            { frame: 128, value: -12, curve: 0 },
          ],
        },
      ],
    },
  ]
  const engine = new Renderer(song, sources)
  const { a } = render(engine, 256)
  assert.equal(a[127], 1)
  assert.ok(Math.abs(a[128] - 10 ** (-18 / 20)) < 5e-8)
  assert.equal(engine.meters()['pre:' + track.id][0], 1)
  assert.equal(track.gainDb, -2)
  const ret = testTrack('cue', 'return')
  song.tracks.push(ret)
  track.sends = [{ to: ret.id, db: 0, pre: true }]
  song.vcas[0].muted = true
  assert.equal(render(new Renderer(song, sources), 1).a[0], 1)
  track.sends[0].pre = false
  assert.equal(render(new Renderer(song, sources), 1).a[0], 0)
})

test('delay tails survive a graph edit and emit exactly once at measured offsets', () => {
  const { song, sources, track, left, right } = testSession(128)
  left.fill(0)
  right.fill(0)
  left[1] = 0.75
  right[3] = -0.5
  track.effects.push(testEffect('delay', { time: 0.01, feedback: 0.5 }))
  assert.ok(tailFrames(song) >= 16 * 480)
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  deck.render(new Float32Array(128), new Float32Array(128))
  const next = structuredClone(song)
  next.tracks[0].name = 'Renamed'
  deck.update(next, sources)
  const l = new Float32Array(2000),
    r = new Float32Array(2000)
  deck.render(l, r)
  assert.equal(l[481 - 128], 0.75)
  assert.equal(r[483 - 128], -0.5)
  assert.equal(l[961 - 128], 0.375)
  assert.equal(l.filter((x) => x !== 0).length, 4)
})

test('curved automation responds inside a block, survives a seek and follows a tempo-synced LFO', () => {
  const { song, sources, track, left, right } = testSession(48000)
  left.fill(1)
  right.fill(1)
  track.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 3, value: -12, curve: 1 },
        { frame: 131, value: 0, curve: 0 },
      ],
    },
  ]
  const engine = new Renderer(song, sources)
  const { a } = render(engine, 256)
  assert.ok(Math.abs(a[67] - 10 ** ((-12 + 12 / 16) / 20)) < 5e-8)
  engine.seek(127)
  assert.deepEqual(render(engine, 16).a, a.subarray(127, 143))
  song.tempo = [
    { tick: 0, bpm: 120 },
    { tick: 960, bpm: 60 },
  ]
  track.automation = [{ param: 'gainDb', points: [], lfo: { shape: 'sine', depth: 6, periodTicks: 960 } }]
  const mod = render(new Renderer(song, sources), 48000).a
  assert.ok(Math.abs(mod[6000] - 10 ** (6 / 20)) < 6e-8)
  assert.equal(mod[24000], 1)
  assert.equal(mod[36000], mod[6000])
})

test('clip-relative gain automation and LFO restart at the clip start under a tempo change', () => {
  const { track, clip, sources, song, left } = testSession(50000)
  left.fill(1)
  clip.start = 24000
  clip.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -6, curve: 0 },
        { frame: 100, value: 0, curve: 0 },
      ],
      lfo: { shape: 'sine', periodTicks: 960, depth: 6 },
    },
  ]
  track.automation = [{ param: 'trimDb', points: [{ frame: 0, value: 3, curve: 0 }] }]
  song.tempo.push({ tick: 960, bpm: 60 })
  const { a } = render(new Renderer(song, sources), 50000)
  assert.equal(a[23999], 0)
  assert.ok(Math.abs(a[24000] - 10 ** (-3 / 20)) < 1e-7)
  assert.ok(Math.abs(a[36000] - 10 ** (9 / 20)) < 2e-7)
})

test('lookahead compensation nulls parallel tracks, nested bus sends and stem taps at physical sample boundaries', () => {
  const { song, sources, track, left, right } = testSession(4047)
  const dry = testTrack('dry')
  dry.clips = [testClip('fixture', 4047)]
  dry.polarity = true
  const sub = testTrack('sub', 'bus')
  const parallel = testTrack('parallel', 'return')
  const direct = testTrack('direct', 'bus')
  track.output = sub.id
  track.effects = [testEffect('limiter', { threshold: -1, lookahead: 4 })]
  sub.effects = [testEffect('limiter', { threshold: -1, lookahead: 7 })]
  sub.output = direct.id
  sub.sends = [{ to: parallel.id, db: 0, pre: false }]
  direct.gainDb = -120
  song.tracks = [parallel, dry, sub, direct, track]
  const engine = new Renderer(song, sources)
  assert.equal(engine.latency, 528)
  const result = render(engine, 4047)
  assert.equal(peak(result.a), 0)
  assert.equal(peak(result.b), 0)
  for (const id of [track.id, sub.id, parallel.id]) {
    const tap = new Renderer(song, sources)
    tap.tap(id)
    const { a, b } = render(tap, 4047)
    assert.deepEqual(a, left)
    assert.deepEqual(b, right)
  }
})

test('parallel insert wet/dry paths and range release are aligned through lookahead', () => {
  const { song, sources, track, left, right } = testSession(4096)
  track.effects = [
    { ...testEffect('limiter', { threshold: -1, lookahead: 8 }), parallel: 'pair' },
    { ...testEffect('eq', { gain: 0 }), parallel: 'pair' },
  ]
  track.automation = [
    {
      param: 'fx:test-limiter:wet',
      points: [
        { frame: 0, value: 0, curve: 0 },
        { frame: 800, value: 1, curve: 1 },
      ],
    },
  ]
  const engine = new Renderer(song, sources)
  assert.equal(engine.latency, 384)
  engine.releaseSources(1001)
  const { a, b } = render(engine, 2048)
  assert.deepEqual(a.subarray(0, 1001), left.subarray(0, 1001))
  assert.deepEqual(b.subarray(0, 1001), right.subarray(0, 1001))
  assert.equal(peak(a.subarray(1001)), 0)
  assert.equal(peak(b.subarray(1001)), 0)
})

test('lookahead and fader automation chase through 100 irregular loop wraps', () => {
  const { song, sources, track, left } = testSession(512)
  track.effects = [testEffect('limiter', { threshold: -1, lookahead: 5 })]
  track.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -6, curve: 0 },
        { frame: 512, value: 0, curve: 0 },
      ],
    },
  ]
  song.loopEnabled = true
  song.loop = { start: 70, end: 201 }
  const deck = new Deck(song, sources, 48000)
  deck.play(70)
  const l = new Float32Array(13100)
  deck.render(l, new Float32Array(l.length))
  for (let i = 0; i < l.length; i++) {
    const j = 70 + (i % 131)
    const expected = left[j] * 10 ** ((-6 + (j * 6) / 512) / 20)
    assert.ok(Math.abs(l[i] - expected) < 1e-8, 'Looped automation at ' + i)
  }
})

test('sidechain triggers survive solo without leakage, including path latency before the detector', () => {
  const { song, sources, track, left, right } = testSession(2400)
  left.fill(0.125)
  right.fill(0.125)
  const trigger = testTrack('trigger')
  const input = new Float32Array(2400)
  input.fill(0.64, 500, 1000)
  sources.trigger = { rate: 48000, channels: [input] }
  trigger.clips = [testClip('trigger', 2400)]
  trigger.effects = [testEffect('limiter', { threshold: 0, lookahead: 4.5 })]
  song.tracks.push(trigger)
  track.solo = true
  track.effects = [
    {
      ...testEffect('compressor', { threshold: -20, ratio: 8, attack: 0.0001, release: 0.005 }),
      sidechain: trigger.id,
    },
  ]
  const engine = new Renderer(song, sources)
  const { a } = render(engine, 2400)
  assert.equal(a[499], 0.125)
  assert.ok(a[500] < 0.125)
  assert.ok(a[730] < 0.03)
  assert.ok(a[2200] > 0.124)
  assert.equal(peak(a), 0.125)
  trigger.output = track.id
  assert.doesNotThrow(() => routing(song))
  track.output = trigger.id
  assert.throws(() => routing(song), /feedback/)
})

test('dB automation agrees at the sharp endpoint, interior knots and reflected tails at fractional frames', () => {
  let deviation = 0,
    checked = 0
  for (const curve of [-1, -0.88, -0.6, -0.2, -0.019, -0.002, 0, 0.00001, 0.019, 0.11, 0.2, 0.56, 0.9, 1])
    for (const [lo, hi] of [
      [-119.99, -96],
      [-24, 0],
      [0, -24],
      [48, 24],
    ])
      for (const frames of [4096, 24000, 172800000, 1e10]) {
        const env = new Envelope(
          [
            { frame: 0, value: lo, curve },
            { frame: frames, value: hi, curve: 0 },
          ],
          undefined,
          undefined,
          0,
          true,
        )
        const verify = (t: number) => {
          const at = t * frames
          const actual = env.amplitude(at)
          const x = at / frames
          const v = curve < 0 ? 1 - (1 - x) ** (1 - 3 * curve) : x ** (1 + 3 * curve)
          const reference = 10 ** ((lo + (hi - lo) * v) / 20)
          deviation = Math.max(deviation, Math.abs(actual / reference - 1))
          checked++
        }
        for (let k = 0; k <= 768; k++) {
          const u = (k / 768) ** 4 / 16
          verify(curve < 0 ? 1 - u : u)
        }
        for (const d of [-1e-12, 0, 1e-12]) {
          const u = 1 / 16 + d
          verify(curve < 0 ? 1 - u : u)
        }
        verify(0)
        verify(1)
      }
  assert.ok(
    deviation < 1e-11,
    'Relative endpoint gain error ' + deviation + ' across ' + checked + ' positions',
  )
})
test('silent graph preparation preserves the first sample, every gain change and later seeks', () => {
  const { song, sources, track } = testSession(48000)
  track.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -14, curve: 0.2 },
        { frame: 24000, value: -8, curve: -0.6 },
        { frame: 48000, value: -14, curve: 0 },
      ],
    },
    {
      param: 'trimDb',
      points: [
        { frame: 0, value: -2, curve: -0.08 },
        { frame: 8192, value: 1, curve: 0.81 },
        { frame: 30000, value: 0, curve: 0 },
      ],
    },
  ]
  track.effects = [
    testEffect('eq', { freq: 800, q: 1, gain: -3 }),
    testEffect('delay', { time: 0.08, feedback: 0.1 }),
  ]
  const fresh = new Renderer(song, sources),
    warmed = new Renderer(song, sources)
  warmed.warm()
  assert.equal(warmed.frame, 0)
  const expected = render(fresh, 48000)
  assert.ok(peak(expected.a) > 0.01)
  assert.deepEqual(render(warmed, 48000), expected)
  for (const f of [28401, 23999, 0, 6700]) {
    fresh.seek(f)
    warmed.seek(f)
    assert.deepEqual(render(warmed, 3111), render(fresh, 3111))
  }
})
