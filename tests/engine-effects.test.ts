import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectSpecs } from '../src/engine/effects'
import { Renderer, tailFrames, tailSamples } from '../src/engine/render'
import { testClip, testEffect, testSession, testTrack } from '../scripts/engine-fixtures'
import { tune } from '../src/engine/tuner'
import { mixerMoves } from '../src/engine/edits'
import { Deck } from '../src/engine/deck'
import { copyIR, installIR, prepareIR } from '../src/engine/convolution'

function rms(x: Float32Array, start = 0, end = x.length) {
  let total = 0
  for (let i = start; i < end; i++) total += x[i] * x[i]
  return Math.sqrt(total / (end - start))
}
function response(type: string, params: Record<string, number>, frequency: number, amp = 0.4) {
  const { song, track, left, right, sources } = testSession(24000)
  for (let i = 0; i < left.length; i++)
    left[i] = right[i] = amp * Math.sin((i * 2 * Math.PI * frequency) / 48000)
  track.effects = [testEffect(type, params)]
  const engine = new Renderer(song, sources)
  const out = new Float32Array(left.length)
  engine.render(out, new Float32Array(left.length))
  assert.equal(engine.faults, 0)
  return 20 * Math.log10(rms(out, 12000) / rms(left, 12000))
}

test('parametric EQ matches target center gain and filter cutoffs measure -3 dB', () => {
  for (const db of [-18, -4, 0, 3, 12]) {
    assert.ok(Math.abs(response('eq', { gain: db, freq: 2000, q: 3 }, 2000) - db) < 0.00001)
  }
  for (const type of ['lowpass', 'highpass']) {
    assert.ok(Math.abs(response(type, { freq: 1000, q: Math.SQRT1_2 }, 1000) + 3.01029995664) < 0.00001)
  }
  assert.ok(response('lowpass', { freq: 800 }, 8000) < -40)
  assert.ok(response('highpass', { freq: 2500 }, 100) < -45)
})

test('shelf endpoints, midpoint gain and notch depth match their filter contracts', () => {
  for (const type of ['lowShelf', 'highShelf']) {
    for (const db of [-12, 6, 15]) {
      const p = { gain: db, freq: 2000, q: Math.SQRT1_2 }
      assert.ok(Math.abs(response(type, p, 80) - (type === 'lowShelf' ? db : 0)) < 0.01)
      assert.ok(Math.abs(response(type, p, 2000) - db * 0.5) < 0.00001)
      assert.ok(Math.abs(response(type, p, 16000) - (type === 'highShelf' ? db : 0)) < 0.01)
    }
  }
  assert.ok(response('notch', { freq: 2000, q: 3 }, 2000) < -110)
  assert.ok(Math.abs(response('notch', { freq: 2000, q: 3 }, 80)) < 0.005)
})

test('moving filters equal static responses at constant control and remain bounded under rapid full-range modulation', () => {
  for (const type of ['eq', 'lowpass', 'highpass', 'lowShelf', 'highShelf', 'notch']) {
    const { song, track, sources } = testSession(24000)
    const a = new Float32Array(24000),
      b = new Float32Array(24000),
      r = new Float32Array(a.length)
    track.effects = [testEffect(type, { freq: 2100, q: 1.1, gain: 12 })]
    new Renderer(song, sources).render(a, r)
    const param = 'fx:test-' + type + ':freq'
    track.automation = [{ param, points: [{ frame: 0, value: 2100, curve: 0 }] }]
    new Renderer(song, sources).render(b, r)
    for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-7)
    track.effects[0].params = { freq: 10000, q: 20, gain: 18 }
    for (const halfPeriod of [2, 7, 53, 150]) {
      track.automation = [
        { param, points: [], lfo: { shape: 'square', periodTicks: (halfPeriod * 2) / 25, depth: 9980 } },
      ]
      const e = new Renderer(song, sources)
      e.render(a, r)
      assert.equal(e.faults, 0, type)
      assert.ok(
        a.every((x) => Number.isFinite(x) && Math.abs(x) < 100),
        type,
      )
      assert.ok(rms(a) > 0.001)
    }
  }
})

test('repeated high-Q live frequency moves retain integrator state without rebuilding buses or adding step impulses', () => {
  for (const type of ['eq', 'lowpass', 'highpass', 'lowShelf', 'highShelf', 'notch']) {
    const { song, sources, track, left, right } = testSession(96000)
    left.fill(0.1)
    right.fill(-0.1)
    track.effects = [testEffect(type, { freq: 1000, q: 18, gain: 6 })]
    const deck = new Deck(song, sources, 48000)
    deck.play(0)
    let current = song,
      peak = 0,
      largestChange = 0,
      prior = 0
    const l = new Float32Array(800),
      r = new Float32Array(800)
    const original = deck.renderer
    for (let i = 0; i < 100; i++) {
      const fx = track.effects[0]
      const next = {
        ...song,
        tracks: [{ ...track, effects: [{ ...fx, params: { ...fx.params, freq: i % 2 ? 19900 : 20 } }] }],
      }
      const moves = mixerMoves(current, next)
      assert.equal(moves?.[0].effects?.[0].type, type)
      deck.mix(moves!)
      deck.render(l, r)
      current = next
      for (let j = 0; j < l.length; j++) {
        assert.equal(l[j] + r[j], 0)
        peak = Math.max(peak, Math.abs(l[j]))
        if (i || j) largestChange = Math.max(largestChange, Math.abs(l[j] - prior))
        prior = l[j]
      }
    }
    assert.equal(deck.renderer, original)
    assert.equal(deck.renderer.faults, 0)
    assert.ok(peak < 0.32, type + ' peak ' + peak)
    assert.ok(largestChange < 0.08, type + ' largest step ' + largestChange)
  }
})

test('each bundled insert bypasses exactly and remains finite at parameter extremes', () => {
  for (const [type, spec] of Object.entries(effectSpecs)) {
    const { song, track, sources, left, right } = testSession(4096)
    const fx = testEffect(type)
    track.effects = [fx]
    fx.enabled = false
    const l = new Float32Array(left.length),
      r = new Float32Array(l.length)
    new Renderer(song, sources).render(l, r)
    assert.deepEqual(l, left)
    assert.deepEqual(r, right)
    fx.enabled = true
    fx.wet = 0
    new Renderer(song, sources).render(l, r)
    assert.deepEqual(l, left)
    for (const extreme of ['min', 'default', 'max'] as const) {
      fx.params = Object.fromEntries(Object.entries(spec.params).map(([key, p]) => [key, p[extreme]]))
      fx.wet = 1
      const engine = new Renderer(song, sources)
      engine.render(l, r)
      assert.equal(engine.faults, 0, type)
      assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite), type)
      for (let i = 0; i < 8; i++) engine.render(l, r)
      assert.equal(engine.faults, 0, type)
      assert.ok(rms(l) < 100 && rms(r) < 100, type + ' unstable at ' + extreme)
    }
  }
})

test('compressor reaches its static ratio, gate closes and expander reduces signals below threshold', () => {
  const { song, track, sources, left, right } = testSession(96000)
  left.fill(1)
  right.fill(0.5)
  track.effects = [testEffect('compressor', { threshold: -24, ratio: 4, attack: 0.01, release: 0.1 })]
  const e = new Renderer(song, sources)
  const l = new Float32Array(left.length),
    r = new Float32Array(l.length)
  e.render(l, r)
  assert.ok(Math.abs(l[30000] - 10 ** (-18 / 20)) < 2e-8)
  assert.equal(l[30000] * 0.5, r[30000])
  assert.ok(Math.abs(e.meters()['gr:test-compressor'][0] - 18) < 0.00001)
  left.fill(0.001, 12000)
  right.fill(0.001, 12000)
  for (const type of ['gate', 'expander']) {
    track.effects = [testEffect(type, { threshold: -30, attack: 0.001, release: 0.02, range: 50, ratio: 2 })]
    new Renderer(song, sources).render(l, r)
    assert.ok(l[11000] > 0.99, type)
    const db = 20 * Math.log10(l[95000] / 0.001)
    assert.ok(Math.abs(db + (type === 'gate' ? 50 : 30)) < 0.001, type)
  }
})

test('limiter ceiling applies to both channels, wet dry and lookahead preserve impulse timing', () => {
  const { song, track, sources, left, right } = testSession(1024)
  left.fill(0)
  right.fill(0)
  left[127] = 3
  right[127] = -1.5
  right[128] = 5
  for (const lookahead of [0, 1.1, 10, 20]) {
    track.effects = [testEffect('limiter', { threshold: -3, lookahead })]
    const engine = new Renderer(song, sources)
    const l = new Float32Array(left.length),
      r = new Float32Array(l.length)
    engine.render(l, r)
    const ceiling = 10 ** (-3 / 20)
    assert.ok(l.every((x) => Math.abs(x) <= ceiling + 1e-7))
    assert.ok(r.every((x) => Math.abs(x) <= ceiling + 1e-7))
    assert.equal(l[126], 0)
    assert.ok(l[127] > 0.2)
    assert.equal(r[127], -0.5 * l[127])
    assert.ok(r[128] > 0.6)
  }
})

test('a quiet limiter sidechain cannot waive the ceiling, including sample-specific automation and high input levels', () => {
  const { song, sources, track, left, right } = testSession(4096)
  const detector = testTrack('key')
  detector.clips = [testClip('silent', left.length)]
  sources.silent = { rate: 48000, channels: [new Float32Array(left.length)] }
  song.tracks.push(detector)
  track.solo = true
  left.fill(1.5)
  right.fill(-0.75)
  for (const lookahead of [0, 1.5, 10, 20]) {
    track.effects = [{ ...testEffect('limiter', { threshold: -6, lookahead }), sidechain: detector.id }]
    track.automation = [
      {
        param: 'fx:test-limiter:threshold',
        points: [
          { frame: 133, value: -6, curve: 0 },
          { frame: 134, value: -24, curve: 0 },
          { frame: 135, value: -6, curve: 0 },
        ],
      },
    ]
    const a = new Float32Array(left.length),
      b = new Float32Array(a.length)
    new Renderer(song, sources).render(a, b)
    assert.ok(a.every((x) => x > 0 && x <= 10 ** (-6 / 20) + 1e-7))
    assert.ok(a[134] <= 10 ** (-24 / 20) + 1e-7)
    assert.equal(b[134], -a[134] / 2)
    left[2048] = 1e20
    new Renderer(song, sources).render(a, b)
    assert.ok(Math.abs(a[2048] - 10 ** (-6 / 20)) < 1e-6)
    left[2048] = 1.5
    track.effects[0].enabled = false
    new Renderer(song, sources).render(a, b)
    assert.equal(a[2048], 1.5)
  }
})

test('de-esser and dynamic EQ attenuate the sibilance band and preserve distant bass', () => {
  const p = { threshold: -32, gain: -12, q: 1, attack: 0.0002, freq: 5000 }
  assert.ok(response('deesser', p, 9500) < -5)
  assert.ok(Math.abs(response('deesser', p, 200)) < 0.01)
  assert.ok(response('dynamicEq', p, 5000) < -8)
  assert.ok(Math.abs(response('dynamicEq', p, 200)) < 0.05)
  assert.ok(Math.abs(response('multiband', { ratio: 1 }, 4300)) < 0.00001)
})

test('wet room has a delayed decorrelated impulse response and decays before the reported tail', () => {
  const { song, track, sources, left, right } = testSession(1)
  left[0] = 1
  right[0] = 0
  track.effects = [testEffect('reverb', { decay: 0.7, preDelay: 23, damping: 0.12, size: 0.8 })]
  const n = tailFrames(song) + 1
  const l = new Float32Array(n),
    r = new Float32Array(n)
  new Renderer(song, sources).render(l, r)
  assert.equal(rms(l, 0, 1104), 0)
  assert.ok(rms(l, 1104, 10000) > 0.001)
  assert.ok(rms(r, 1104, 10000) > 0.001)
  assert.ok(l.some((value, i) => Math.abs(value - r[i]) > 0.01))
  assert.ok(rms(l, n - 2000) < 1e-6 && rms(r, n - 2000) < 1e-6)
})

test('room returns preserve mono compatibility per side and fit the decay setting by reverse-integrated energy', () => {
  for (const size of [0.35, 1, 1.45]) {
    for (const [a, b] of [
      [1, 0],
      [0, 1],
      [0.5, 0.5],
    ]) {
      const { song, sources, track, left, right } = testSession(1)
      left[0] = a
      right[0] = b
      track.effects = [testEffect('reverb', { decay: 0.85, size, damping: 0, preDelay: 0 })]
      const length = tailFrames(song) + 1
      const l = new Float32Array(length),
        r = new Float32Array(length)
      new Renderer(song, sources).render(l, r)
      const energy = new Float64Array(length)
      let ll = 0,
        rr = 0,
        lr = 0,
        early = 0,
        mono = 0
      for (let i = length - 1; i >= 0; i--) {
        ll += l[i] * l[i]
        rr += r[i] * r[i]
        lr += l[i] * r[i]
        energy[i] = ll + rr
        if (i < size * 0.06 * 48000) {
          early += l[i] ** 2 + r[i] ** 2
          mono += (l[i] + r[i]) ** 2
        }
      }
      assert.ok(Math.abs(lr / Math.sqrt(ll * rr)) < 0.12)
      assert.ok(mono / early > 0.8 && mono / early < 1.2)
      let sumT = 0,
        sumD = 0,
        sumTD = 0,
        sumT2 = 0,
        count = 0
      for (let i = 0; i < length; i++) {
        const db = 10 * Math.log10(energy[i] / energy[0])
        if (db > -5 || db < -35) continue
        const t = i / 48000
        sumT += t
        sumD += db
        sumTD += t * db
        sumT2 += t * t
        count++
      }
      const slope = (count * sumTD - sumT * sumD) / (count * sumT2 - sumT * sumT)
      assert.ok(Math.abs(-60 / slope - 0.85) < 0.03)
      assert.ok(energy[length - 1024] < 1e-10)
    }
  }
})

test('all modulated delays, filter automation, nonlinear color, image and transient processing change the signal', () => {
  for (const type of ['chorus', 'flanger', 'phaser', 'saturation', 'imaging', 'transient', 'lowpass']) {
    const { song, sources, track, left } = testSession(16384)
    track.effects = [testEffect(type)]
    if (type === 'lowpass')
      track.automation = [
        {
          param: 'fx:test-lowpass:freq',
          points: [
            { frame: 0, value: 120, curve: 0 },
            { frame: 16383, value: 18000, curve: 0.6 },
          ],
        },
      ]
    const out = new Float32Array(left.length),
      tmp = new Float32Array(left.length)
    const engine = new Renderer(song, sources)
    engine.render(out, tmp)
    assert.ok(rms(out) > 0.001, type)
    assert.ok(
      out.some((x, i) => Math.abs(x - left[i]) > 0.001),
      type,
    )
    engine.seek(0)
    const second = new Float32Array(left.length)
    for (let i = 0; i < out.length; i += 127) engine.render(second, tmp, i, Math.min(127, out.length - i))
    assert.deepEqual(second, out)
  }
})

test('constant-rate effect oscillators recover their project phase after nonzero seeks and host-rate changes', () => {
  for (const rate of [44100, 48000]) {
    const { song, sources, track, left, right } = testSession(rate, rate)
    const start = rate * 0.25
    left.fill(0, 0, start)
    right.fill(0, 0, start)
    for (const type of ['tremolo', 'chorus', 'flanger', 'phaser', 'pitch', 'vocoder']) {
      track.effects = [
        testEffect(type, { rate: 3.31, feedback: 0.25, spread: 0.3, carrierHz: 177, bands: 8 }),
      ]
      const renderer = new Renderer(song, sources, rate)
      const l = new Float32Array(rate),
        r = new Float32Array(rate)
      renderer.render(l, r)
      renderer.seek(12000)
      const a = new Float32Array(rate - start),
        b = new Float32Array(a.length)
      renderer.render(a, b)
      let peak = 0
      // A vocoder's internal carrier runs before the input starts. Unlike
      // the oscillator phase, its filter memories need time to converge.
      for (let i = type === 'vocoder' ? 12000 : 0; i < a.length; i++) {
        peak = Math.max(peak, Math.abs(l[start + i] - a[i]), Math.abs(r[start + i] - b[i]))
      }
      assert.ok(peak < 2e-6, type + '/' + rate + ' error ' + peak)
      assert.equal(renderer.faults, 0)
    }
  }
})

test('feedback and filter memories settle to exact silence instead of retaining subnormal echoes', () => {
  const { song, sources, track, left, right } = testSession(1)
  left[0] = 0.5
  right[0] = -0.25
  for (const type of ['delay', 'phaser', 'flanger', 'chorus', 'amp', 'multiband']) {
    track.effects = [
      testEffect(type, {
        time: 0.001,
        feedback: type === 'delay' ? 0.95 : 0.2,
        oversample: 1,
        lowHz: 40,
        lowGain: 24,
      }),
    ]
    const renderer = new Renderer(song, sources)
    const a = new Float32Array(96000),
      b = new Float32Array(a.length)
    renderer.render(a, b)
    assert.ok(
      a.some((value) => Math.abs(value) > 0.001),
      type,
    )
    assert.ok(
      a.subarray(-2048).every((v) => v === 0),
      type,
    )
    assert.ok(
      b.subarray(-2048).every((v) => v === 0),
      type,
    )
    assert.equal(renderer.faults, 0)
  }
  left[0] = 1e-37
  track.effects[0].enabled = false
  const bypass = new Float32Array(1)
  new Renderer(song, sources).render(bypass, new Float32Array(1))
  assert.deepEqual(bypass, left)
})

test('polyphase conversion passes 18 kHz and suppresses a 30 kHz alias on 96 to 48 kHz conversion', () => {
  function convert(hz: number) {
    const { song, sources, left, right } = testSession(48000, 96000)
    for (let i = 0; i < left.length; i++) left[i] = right[i] = Math.sin((2 * Math.PI * hz * i) / 96000)
    const out = new Float32Array(24000)
    new Renderer(song, sources).render(out, new Float32Array(out.length))
    return 20 * Math.log10(rms(out, 128, out.length - 128) * Math.SQRT2)
  }
  assert.ok(Math.abs(convert(18000)) < 0.001)
  assert.ok(convert(30000) < -90)
})

test('oversampling preserves peak placement and attenuates a nonlinear alias by 40 dB or more', () => {
  const { song, track, sources, left, right } = testSession(48000)
  for (let i = 0; i < left.length; i++)
    left[i] = right[i] = 0.83 * Math.sin((2 * Math.PI * i * 10000) / 48000)
  function alias(oversample: number) {
    track.effects = [testEffect('saturation', { drive: 12, oversample })]
    const e = new Renderer(song, sources)
    assert.equal(e.latency, oversample === 1 ? 0 : 56)
    const out = new Float32Array(48000)
    e.render(out, new Float32Array(out.length))
    let a = 0,
      b = 0
    for (let i = 2400; i < 45600; i++) {
      a += out[i] * Math.cos((2 * Math.PI * i * 18000) / 48000)
      b += out[i] * Math.sin((2 * Math.PI * i * 18000) / 48000)
    }
    return Math.hypot(a, b)
  }
  const plain = alias(1)
  assert.ok(plain > 100)
  assert.ok(20 * Math.log10(alias(4) / plain) < -40)
  left.fill(0)
  left[140] = 0.15
  for (const factor of [2, 3, 4]) {
    track.effects = [testEffect('amp', { drive: 6, oversample: factor }, 0.05)]
    const out = new Float32Array(512)
    new Renderer(song, sources).render(out, new Float32Array(out.length))
    assert.equal(out.indexOf(Math.max(...out)), 140)
  }
})

test('nonlinear oversampling preserves 20 kHz low-level content and reports tails in actual host samples', () => {
  for (const rate of [44100, 48000, 96000]) {
    const { song, track, sources, left, right } = testSession(rate / 4, rate)
    for (let i = 0; i < left.length; i++)
      left[i] = right[i] = 0.0001 * Math.sin((2 * Math.PI * i * 20000) / rate)
    for (const factor of [2, 3, 4]) {
      track.effects = [testEffect('saturation', { drive: 0, oversample: factor })]
      const engine = new Renderer(song, sources, rate)
      assert.equal(engine.latency, rate === 44100 ? 96 : 56)
      assert.equal(tailSamples(song, sources, rate), engine.latency)
      const a = new Float32Array(left.length),
        b = new Float32Array(left.length)
      engine.render(a, b)
      let peakError = 0
      for (let i = 256; i < left.length - 256; i++) peakError = Math.max(peakError, Math.abs(a[i] - left[i]))
      assert.ok(peakError < 1e-9, 'Loss at 20 kHz: ' + rate + '/' + factor + ' ' + peakError)
      assert.deepEqual(a, b)
      track.effects[0].enabled = false
      const bypass = new Renderer(song, sources, rate)
      assert.equal(tailSamples(song, sources, rate), 0)
      assert.equal(bypass.latency, 0)
      bypass.render(a, b)
      assert.deepEqual(a, left)
    }
  }
})

test('drive and output automation follow the processed sample through both resampling filters and convolution', () => {
  for (const rate of [44100, 48000, 96000]) {
    const { song, track, sources, left, right } = testSession(4096, rate)
    left.fill(0.125)
    right.fill(-0.125)
    sources.ir = { rate, channels: [Float32Array.of(1)] }
    const step = 48000 / rate,
      frame = 1600,
      index = Math.round(frame / step)
    const l = new Float32Array(4096),
      r = new Float32Array(l.length)
    for (const [type, parameter] of [
      ['distortion', 'output'],
      ['saturation', 'drive'],
      ['convolution', 'gain'],
    ]) {
      for (const oversample of type === 'convolution' ? [1] : [2, 3, 4]) {
        const fx = testEffect(type, { drive: 0, oversample, output: 0 })
        if (type === 'convolution') fx.assetId = 'ir'
        track.effects = [fx]
        track.automation = [
          {
            param: 'fx:' + fx.id + ':' + parameter,
            points: [
              { frame: frame - 1, value: 0, curve: 0 },
              { frame, value: 6, curve: 0 },
              { frame: frame + 1, value: 0, curve: 0 },
            ],
          },
        ]
        const renderer = new Renderer(song, sources, rate)
        renderer.render(l, r)
        assert.equal(l.indexOf(Math.max(...l)), index, type + '/' + rate)
        assert.equal(l[index], -r[index])
        if (parameter !== 'drive') assert.ok(Math.abs(l[index] - 0.125 * 10 ** 0.3) < 1e-7)
        renderer.seek(0)
        const split = new Float32Array(l.length)
        for (let j = 0; j < l.length; j += 13) renderer.render(split, r, j, Math.min(13, split.length - j))
        assert.deepEqual(split, l)
      }
    }
  }
})

test('insert output controls retain follower timing over loop boundaries shorter than processing latency', () => {
  const { song, track, sources, left, right } = testSession(512)
  left.fill(0.125)
  right.fill(0.125)
  sources.ir = { rate: 48000, channels: [Float32Array.of(1)] }
  const key = testTrack('key')
  key.clips.push(testClip('key', 512))
  const pulse = new Float32Array(512)
  pulse[26] = 1
  sources.key = { rate: 48000, channels: [pulse] }
  song.tracks.push(key)
  track.solo = true
  track.effects = [{ ...testEffect('convolution'), assetId: 'ir' }]
  track.automation = [
    {
      param: 'fx:test-convolution:gain',
      points: [],
      mod: { source: 'follower', trackId: key.id, depth: 6, attack: 0, release: 0 },
    },
  ]
  const renderer = new Renderer(song, sources)
  renderer.setLoop({ start: 0, end: 73 })
  const out = new Float32Array(512)
  renderer.render(out, new Float32Array(out.length))
  for (let i = 0; i < out.length; i++) {
    const expected = 0.125 * (i % 73 === 26 ? 10 ** 0.3 : 1)
    assert.ok(Math.abs(out[i] - expected) < 1e-7, 'Incorrect follower gain at ' + i)
  }
})

test('partitioned convolution aligns a user stereo impulse and matches direct convolution across block edges', () => {
  const { song, sources, left, right, track } = testSession(2104)
  const a = new Float32Array(693),
    b = new Float32Array(a.length)
  const indices = [0, 1, 127, 128, 129, 511, 512, a.length - 1]
  for (const t of indices) {
    a[t] = Math.sin(3 * t + 0.51) * 0.5
    b[t] = Math.cos(0.7 * t - 0.23) * 0.36
  }
  sources.response = { channels: [a, b], rate: 48000 }
  track.effects = [{ ...testEffect('convolution'), assetId: 'response' }]
  const length = left.length + a.length - 1
  assert.equal(tailFrames(song, sources), a.length - 1)
  const e = new Renderer(song, sources)
  assert.equal(e.latency, 128)
  const x = new Float32Array(length),
    y = new Float32Array(length)
  for (let i = 0; i < length; i += 149) e.render(x, y, i, Math.min(149, length - i))
  for (let i = 0; i < length; i++) {
    let l = 0,
      r = 0
    for (const k of indices) {
      l += a[k] * (left[i - k] ?? 0)
      r += b[k] * (right[i - k] ?? 0)
    }
    assert.ok(Math.abs(l - x[i]) < 3e-8, 'Convolution L at ' + i)
    assert.ok(Math.abs(r - y[i]) < 3e-8, 'Convolution R at ' + i)
  }
  assert.ok(Math.abs(x[length - 1]) > 0.001)
  e.seek(0)
  const output = new Float32Array(length)
  e.render(output, y)
  assert.deepEqual(output, x)
})

test('short and long insert windows reuse their independent prepared spectra after transfer and live toggles', () => {
  const { sources } = testSession(90000)
  const original = sources.fixture,
    receiver = structuredClone(original)
  const limits = [0.04, 0.56, 0.83]
  const control = limits.map((limit) => prepareIR(44100, limit, original))
  const worklet = control.map((kernel) => copyIR(kernel, []))
  for (const kernel of worklet) installIR(receiver, kernel)
  for (let j = 0; j < 15; j++) {
    const index = j % limits.length
    assert.equal(prepareIR(44100, limits[index], original), control[index])
    assert.equal(prepareIR(44100, limits[index], receiver), worklet[index])
    assert.notEqual(control[index].l.re.buffer, worklet[index].l.re.buffer)
  }
})

test('mixed-rate convolution retains signed direct taps and physical delays without renormalizing the user IR', () => {
  for (const rate of [44100, 48000, 88200, 96000]) {
    const { song, track, sources, left, right } = testSession(1)
    left[0] = right[0] = 1
    const irL = new Float32Array(rate / 50 + 1),
      irR = new Float32Array(irL.length)
    irL[0] = 1.5
    irR[0] = -0.25
    irL[rate / 100] = -0.125
    irR[rate / 50] = 0.0625
    sources.ir = { rate, channels: [irL, irR] }
    track.effects = [{ ...testEffect('convolution'), assetId: 'ir' }]
    const engine = new Renderer(song, sources)
    const a = new Float32Array(961),
      b = new Float32Array(961)
    engine.render(a, b)
    assert.equal(tailFrames(song, sources), 960)
    assert.equal(a[0], 1.5)
    assert.equal(b[0], -0.25)
    assert.equal(a[480], -0.125)
    assert.equal(b[960], 0.0625)
    assert.ok(Math.abs(a.reduce((s, x) => s + x, 0) - 1.375) < 1e-8)
    assert.ok(Math.abs(b.reduce((s, x) => s + x, 0) + 0.1875) < 1e-8)
  }
})

test('a fractional impulse delay preserves DC and phase between sample grids', () => {
  const { song, track, sources, left } = testSession(1)
  left[0] = 1
  const ir = new Float32Array(460)
  ir[143] = 1
  sources.ir = { rate: 44100, channels: [ir] }
  track.effects = [{ ...testEffect('convolution'), assetId: 'ir' }]
  const out = new Float32Array(512)
  new Renderer(song, sources).render(out, new Float32Array(out.length))
  const delay = (143 * 48000) / 44100
  assert.ok(Math.abs(out.reduce((s, x) => s + x, 0) - 1) < 1e-6)
  for (const frequency of [100, 2000, 10000, 18000]) {
    let real = 0,
      imaginary = 0
    const omega = (2 * Math.PI * frequency) / 48000
    for (let i = 0; i < out.length; i++) {
      real += out[i] * Math.cos(omega * i)
      imaginary -= out[i] * Math.sin(omega * i)
    }
    assert.ok(Math.hypot(real - Math.cos(omega * delay), imaginary + Math.sin(omega * delay)) < 1e-5)
  }
})

test('pitch echo shifts an octave in both directions and the vocoder requires a driven carrier when sidechained', () => {
  const { song, track, sources, left, right } = testSession(24000)
  for (let i = 0; i < left.length; i++) left[i] = right[i] = Math.sin((2 * Math.PI * i * 400) / 48000) * 0.3
  const l = new Float32Array(24000),
    r = new Float32Array(24000)
  for (const semitones of [-12, 12]) {
    track.effects = [testEffect('pitch', { window: 50, semitones, feedback: 0, spread: 0 })]
    new Renderer(song, sources).render(l, r)
    const pitch = tune(l, 48000)
    assert.ok(pitch && Math.abs(pitch.hz - (semitones < 0 ? 200 : 800)) < 1)
    assert.deepEqual(l, r)
  }
  track.effects = [testEffect('vocoder')]
  new Renderer(song, sources).render(l, r)
  assert.ok(rms(l) > 0.01)
  const first = l.slice()
  for (let i = 0; i < right.length; i++) right[i] *= -1
  new Renderer(song, sources).render(l, r)
  assert.deepEqual(l, first)
  const provider = testTrack('carrier')
  provider.clips.push(testClip('carrier', l.length))
  sources.carrier = { rate: 48000, channels: [new Float32Array(l.length)] }
  song.tracks.push(provider)
  track.solo = true
  track.effects[0].sidechain = provider.id
  new Renderer(song, sources).render(l, r)
  assert.equal(rms(l), 0)
  sources.carrier.channels[0].set(left)
  new Renderer(song, sources).render(l, r)
  assert.ok(rms(l) > 0.01)
})

test('fractional delay automation interpolates the moving read head and accounts for tails when initially dry', () => {
  const { song, sources, track, left, right } = testSession(1)
  left[0] = 1
  right[0] = -1
  track.effects = [testEffect('delay', { time: 0.01, feedback: 0 }, 0)]
  track.automation = [
    { param: 'fx:test-delay:wet', points: [{ frame: 0, value: 1, curve: 0 }] },
    { param: 'fx:test-delay:time', points: [{ frame: 0, value: 720.5 / 48000, curve: 0 }] },
  ]
  const tail = tailFrames(song)
  assert.equal(tail, 721)
  const a = new Float32Array(1 + tail),
    b = new Float32Array(a.length)
  new Renderer(song, sources).render(a, b)
  assert.equal(a[720], 0.5)
  assert.equal(a[721], 0.5)
  assert.equal(b[721], -0.5)
})

test('feedback, time and wet targets on moving macros and followers cannot truncate a delay tail', () => {
  const { song, sources, track, left, right } = testSession(1)
  left[0] = 1
  right[0] = -1
  track.effects = [testEffect('delay', { time: 0.001, feedback: 0 }, 0)]
  track.macros = [
    {
      id: 'echo',
      name: 'Echo',
      value: 0,
      targets: [
        { param: 'fx:test-delay:wet', amount: 1 },
        { param: 'fx:test-delay:feedback', amount: 0.5 },
        { param: 'fx:test-delay:time', amount: 0.009 },
      ],
    },
  ]
  track.automation = [{ param: 'macro:echo', points: [{ frame: 0, value: 1, curve: 0 }] }]
  for (const rate of [44100, 48000, 96000]) {
    const interval = rate / 100
    const repeats = Math.ceil(Math.log(1e-5) / Math.log(0.5))
    const tail = tailSamples(song, sources, rate)
    assert.equal(tail, interval * repeats)
    if (rate === 48000) {
      const l = new Float32Array(tail + 1),
        r = new Float32Array(l.length)
      new Renderer(song, sources).render(l, r)
      assert.equal(l[interval], 1)
      assert.equal(l[tail], 0.5 ** (repeats - 1))
      assert.equal(r[tail], -l[tail])
    }
  }
  const key = testTrack('control')
  song.tracks.push(key)
  track.automation = [
    { param: 'macro:echo', points: [], mod: { trackId: key.id, source: 'follower', depth: 1 } },
    {
      param: 'fx:test-delay:feedback',
      points: [],
      mod: { trackId: key.id, source: 'cc', bipolar: true, depth: -0.125 },
    },
  ]
  assert.equal(tailFrames(song), 480 * Math.ceil(Math.log(1e-5) / Math.log(0.625)))
  track.automation[0].disabled = true
  assert.equal(tailFrames(song), 0)
})

test('resonance tail estimates include both sweep endpoints, gain automation and low multiband splits', () => {
  const { song, track, sources } = testSession(1)
  for (const type of ['eq', 'highShelf', 'lowShelf', 'dynamicEq']) {
    const fx = testEffect(type, { q: 2, freq: 1000, gain: 0 })
    track.effects = [fx]
    const corners = { freq: [350, 20000], q: [0.1, 20], gain: [-24, 24] }
    let exact = 0
    track.automation = []
    for (const freq of corners.freq)
      for (const q of corners.q)
        for (const gain of corners.gain) {
          fx.params = { freq, q, gain }
          exact = Math.max(exact, tailSamples(song, sources, 32000))
        }
    fx.params = { q: 2, freq: 1000, gain: 0 }
    track.automation = Object.entries(corners).map(([key, bounds]) => ({
      param: 'fx:' + fx.id + ':' + key,
      points: bounds.map((value, frame) => ({ value, frame, curve: 0 })),
    }))
    assert.equal(tailSamples(song, sources, 32000), exact, type)
  }
  track.effects = [testEffect('multiband', { lowGain: 24 })]
  track.automation = [{ param: 'fx:test-multiband:lowHz', points: [{ value: 40, frame: 0, curve: 0 }] }]
  assert.ok(tailFrames(song) >= 2600)
})

test('a malformed input cannot poison a feedback path or produce non-finite meters', () => {
  const { song, sources, track, left, right } = testSession(4096)
  left.fill(0)
  right.fill(0)
  left[0] = NaN
  right[1] = Infinity
  left[2] = -Infinity
  left[128] = 0.25
  right[128] = -0.5
  track.effects = [testEffect('delay', { time: 0.01, feedback: 0.5 })]
  const e = new Renderer(song, sources)
  const a = new Float32Array(4096),
    b = new Float32Array(4096)
  e.render(a, b)
  assert.equal(e.faults, 3)
  assert.equal(a[608], 0.25)
  assert.equal(b[608], -0.5)
  assert.ok(a.every(Number.isFinite) && b.every(Number.isFinite))
  for (const meter of Object.values(e.meters())) assert.ok(meter.every(Number.isFinite))
  for (let i = 0; i < 16; i++) e.render(a, b)
  assert.ok(a.every((v) => Math.abs(v) < 1e-24))
  assert.equal(e.faults, 3)
})
