import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PPQ, RATE } from '../src/model'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import { clipFade, SegmentList, sliceFades } from '../src/engine/math'
import { MeterMap, TempoMap, frameToTick, projectFrame, projectPass, tickToFrame } from '../src/engine/time'
import { testClip, testEffect, testSession } from '../scripts/engine-fixtures'

test('clock has exact quarter, 16 bar, step tempo and multi-hour positions', () => {
  const fixed = [{ tick: 0, bpm: 120 }]
  const bars = 4 * PPQ
  assert.equal(tickToFrame(fixed, PPQ), 24000)
  assert.equal(tickToFrame(fixed, bars * 16), 1536000)
  const map = new TempoMap([...fixed, { tick: bars * 8, bpm: 90 }])
  assert.equal(map.tickToFrame(16 * bars), 1792000)
  assert.equal(map.frameToTick(1792000), 16 * bars)
  for (const frame of [-1, 0, 1, 127, 128, 129, 768000, 768001, 2 ** 32 + 139743, 24 * 3600 * RATE]) {
    assert.equal(map.tickToFrame(map.frameToTick(frame)), frame)
    assert.equal(tickToFrame(fixed, frameToTick(fixed, frame)), frame)
  }
})

test('ramp integral matches independent numerical quadrature and inverse across breakpoints', () => {
  const map = new TempoMap([
    { tick: 0, bpm: 88, ramp: true },
    { tick: 10000, bpm: 144, ramp: true },
    { tick: 30000, bpm: 60 },
    { tick: 52000, bpm: 130 },
  ])
  let samples = 0
  for (let i = 0; i < 300000; i++) {
    const t = (i + 0.5) / 10
    const bpm = t < 10000 ? 88 + (t * 56) / 10000 : 144 - ((t - 10000) * 84) / 20000
    samples += (RATE * 60) / (bpm * PPQ * 10)
  }
  assert.ok(Math.abs(samples - map.exactFrame(30000)) < 0.00001)
  for (const tick of [-PPQ, 0, 0.5, 4000, 9999.999, 10000, 10001, 29999.9, 30000, 52000, 52000.5, 1000000]) {
    assert.ok(Math.abs(map.frameToTick(map.exactFrame(tick)) - tick) < 1e-8)
  }
  assert.equal(map.bpmAt(5000), 116)
  assert.equal(map.bpmAt(-480), 88)
  assert.throws(() => new TempoMap([{ tick: 0, bpm: 0 }]))
  assert.throws(
    () =>
      new TempoMap([
        { tick: 0, bpm: 120 },
        { tick: 0, bpm: 100 },
      ]),
  )
})

test('a ramp may finish at one rate and step to another on the same tick, with a continuous inverse', () => {
  const boundary = PPQ * 4
  const points = [
    { tick: 0, bpm: 120, endBpm: 60, ramp: true },
    { tick: boundary, bpm: 180 },
  ]
  const map = new TempoMap(points)
  const elapsed = 4 * RATE * Math.log(2)
  assert.ok(Math.abs(map.exactFrame(boundary) - elapsed) < 1e-9)
  assert.equal(map.bpmAt(boundary / 2), 90)
  assert.ok(Math.abs(map.bpmAt(boundary - 1e-6) - 60) < 1e-6)
  assert.equal(map.bpmAt(boundary), 180)
  assert.equal(map.bpmAt(boundary + 1), 180)
  assert.ok(Math.abs(map.exactFrame(boundary + PPQ) - elapsed - 16000) < 1e-9)
  for (const tick of [0, 1, boundary - 0.001, boundary, boundary + 0.001, boundary + PPQ, 1e7]) {
    const position = map.exactFrame(tick)
    assert.ok(Math.abs(map.frameToTick(position) - tick) < 1e-8)
    assert.equal(tickToFrame(points, tick), Math.round(position))
    assert.ok(Math.abs(frameToTick(points, position) - tick) < 1e-8)
  }
  for (const endBpm of [0, -1, Infinity, NaN]) {
    assert.throws(() => new TempoMap([{ tick: 0, bpm: 120, ramp: true, endBpm }, points[1]]), /positive/)
    assert.throws(() => tickToFrame([{ tick: 0, bpm: 120, endBpm }], 30), /positive/)
  }
})

test('meter changes truncate partial bars without losing fractional ticks', () => {
  const m = new MeterMap([
    { tick: 0, beats: 4, unit: 4 },
    { tick: PPQ * 8, beats: 7, unit: 8 },
    { tick: PPQ * 13, beats: 3, unit: 4 },
  ])
  assert.deepEqual(m.position(8 * PPQ), { bar: 3, beat: 1, tick: 0 })
  assert.deepEqual(m.position(8 * PPQ + PPQ / 2 + 0.5), { bar: 3, beat: 2, tick: 0.5 })
  assert.equal(m.nextBeat(8 * PPQ), 8.5 * PPQ)
  assert.deepEqual(m.position(13 * PPQ), { bar: 5, beat: 1, tick: 0 })
  for (const x of [-1, 0, 1, 480, 7200, 8200.124, 9643, 12000, 16000, 2 ** 34]) {
    const p = m.position(x)
    assert.ok(Math.abs(m.tickAt(p.bar, p.beat, p.tick) - x) < 1e-9)
  }
})

test('render-to-speaker projection across a wrap points into the previous audible iteration', () => {
  const loop = { start: 12000, end: 36000 }
  assert.equal(projectFrame(12100, -0.05, RATE, 0, 1, loop), 33700)
  assert.equal(projectFrame(12100, -0.05, RATE, 12000, 0, loop), 12000)
  assert.equal(projectFrame(35900, 0.05, RATE, 12000, 0, loop), 14300)
  assert.equal(projectFrame(12100, -0.55, RATE, 12000, 2, loop), 33700)
  assert.equal(projectFrame(60100, -0.05, RATE, 60000, 0), 60000)
  assert.equal(projectPass(12100, -0.05, RATE, 0, 1, loop), 0)
  assert.equal(projectPass(35900, 0.05, RATE, 12000, 0, loop), 1)
  assert.equal(projectPass(12100, -0.55, RATE, 12000, 2, loop), 0)
  assert.equal(projectPass(12000, 0, RATE, 12000, 19, loop), 19)
  assert.equal(projectPass(12100, 0, RATE, 0, 19), 0)
})

test('same-rate split, slip and channel-coded impulses are exact on variable block edges', () => {
  const { song, sources, track, left, right } = testSession(4821)
  for (const i of [127, 128, 129, 1023, 1024, 1025, 2031, 2032, 2033]) {
    left[i] = i * 0.001
    right[i] = -i * 0.002
  }
  const cuts = [0, 1, 127, 128, 129, 1023, 1024, 1025, 2031, 2032, 2033, left.length]
  track.clips = cuts.slice(1).map((next, i) => testClip('fixture', next - cuts[i], cuts[i], cuts[i]))
  const engine = new Renderer(song, sources)
  const l = new Float32Array(left.length),
    r = new Float32Array(l.length)
  let offset = 0
  for (const n of [0, 1, 127, 128, 129, 3, 1920, 77]) {
    engine.render(l, r, offset, n)
    offset += n
  }
  engine.render(l, r, offset)
  assert.deepEqual(l, left)
  assert.deepEqual(r, right)
  engine.seek(127)
  engine.render(l, r, 0, 3)
  assert.deepEqual(l.subarray(0, 3), left.subarray(127, 130))
  assert.equal(engine.frame, 130)
})

test('loop wraps 1,000 times without missed or duplicated source samples or phase drift', () => {
  const { song, sources, left, right } = testSession(1024)
  song.loopEnabled = true
  song.loop = { start: 35, end: 172 }
  const deck = new Deck(song, sources, RATE)
  deck.play(35)
  let offset = 0
  const count = 137 * 1000
  for (let n = 0; offset < count; n++) {
    const size = Math.min(count - offset, [128, 13, 961, 1, 3, 291, 1025, 1951][n % 8])
    const a = new Float32Array(size),
      b = new Float32Array(size)
    deck.render(a, b)
    for (let j = 0; j < size; j++) {
      const source = 35 + ((offset + j) % 137)
      assert.equal(a[j], left[source])
      assert.equal(b[j], right[source])
    }
    offset += size
  }
  const next = new Float32Array(1)
  deck.render(next, new Float32Array(1))
  assert.equal(next[0], left[35])
  assert.equal(deck.frame, 36)
})

test('count-in consumes whole musical beats, preserves first source frame and stays out of offline render', () => {
  const { song, sources, left } = testSession(1200)
  const deck = new Deck(song, sources, RATE)
  deck.play(101, true, 2)
  assert.equal(deck.count, 48000)
  const a = new Float32Array(48032),
    b = new Float32Array(48032)
  deck.render(a, b)
  assert.ok(a.subarray(0, 1000).some((x) => Math.abs(x) > 0.05))
  assert.ok(a.subarray(24000, 25000).some((x) => Math.abs(x) > 0.05))
  assert.deepEqual(a.subarray(48000), left.subarray(101, 133))
  assert.equal(deck.frame, 133)
  const offline = new Renderer(song, sources)
  offline.render(a, b)
  assert.deepEqual(a.subarray(0, 1200), left)
  assert.ok(a.subarray(1200).every((x) => x === 0))
})

test('synchronized A/B difference cancels identical renders, switching preserves the clock', () => {
  const { song, sources, left } = testSession()
  const deck = new Deck(song, sources, RATE)
  deck.setReference(song, sources, 'difference', 0)
  deck.play(731)
  const l = new Float32Array(1024),
    r = new Float32Array(1024)
  deck.render(l, r)
  assert.ok(l.every((x) => x === 0) && r.every((x) => x === 0))
  deck.switch('a', 0)
  deck.render(l, r)
  assert.deepEqual(l.subarray(288), left.subarray(731 + 1024 + 288, 731 + 2 * 1024))
  assert.equal(deck.frame, 731 + 2 * 1024)
})

test('continuous MIDI overdub ignores clip end, honors loops and resets on stop', () => {
  const { song, sources } = testSession(257)
  const deck = new Deck(song, sources, RATE)
  const a = new Float32Array(1024),
    b = new Float32Array(1024)
  deck.play(0, false, 0, true)
  deck.render(a, b)
  assert.equal(deck.frame, 1024)
  assert.ok(deck.playing && !deck.recording && !deck.ended)
  deck.seek(13)
  deck.render(a, b)
  assert.equal(deck.frame, 1037)
  deck.stop()
  deck.play(0)
  deck.render(a, b)
  assert.ok(!deck.playing && deck.ended)
  assert.equal(deck.frame, 257)
  song.loopEnabled = true
  song.loop = { start: 50, end: 200 }
  const loop = new Deck(song, sources, RATE)
  loop.play(0, false, 0, true)
  loop.render(a, b)
  assert.ok(loop.playing && !loop.ended)
  assert.equal(loop.frame, 50 + ((1024 - 50) % 150))
})

test('scheduled graph starts at its exact frame through tempo ramps, including cancellation and late refusal', () => {
  for (const boundary of [127, 128, 129, 1027]) {
    const { song, sources, left, right } = testSession(2048)
    song.tempo = [
      { tick: 0, bpm: 98, ramp: true },
      { tick: 48, bpm: 160 },
    ]
    const b = structuredClone(song)
    b.tracks[0].polarity = true
    b.tempo[1].bpm = 91
    const deck = new Deck(song, sources, 48000)
    const launches: { token: number; frame: number; error?: string }[] = []
    deck.onlaunch = (token, frame, error) => launches.push({ token, frame, error })
    deck.play(0, false, 0, true)
    deck.schedule(b, sources, boundary, 1)
    deck.cancel(1)
    assert.ok(launches[0].error)
    deck.schedule(b, sources, boundary, 2)
    const a = new Float32Array(2048),
      c = new Float32Array(2048)
    deck.render(a, c)
    assert.equal(deck.frame, 2048)
    assert.deepEqual(launches[1], { token: 2, frame: boundary, error: undefined })
    assert.equal(deck.queued, undefined)
    assert.throws(() => deck.schedule(song, sources, 1024, 3), /passed/)
    for (let i = 0; i < 2048; i++) {
      assert.equal(a[i], i < boundary ? left[i] : -left[i])
      assert.equal(c[i], i < boundary ? right[i] : -right[i])
    }
  }
})

test('a cancellation crossing a scene activation restores the prior graph before pruning and keeps a single tap', () => {
  const { song, sources, left, right } = testSession(8192)
  song.master.effects = [testEffect('limiter', { lookahead: 5 })]
  const next = structuredClone(song)
  next.tracks[0].polarity = true
  const deck = new Deck(song, sources, RATE)
  deck.play(0, true)
  const captured: number[] = []
  deck.capture('audio', (l, _r, n) => {
    for (let i = 0; i < n; i++) captured.push(l[i])
  })
  deck.schedule(next, sources, 157, 61)
  const a = new Float32Array(512),
    b = new Float32Array(512)
  deck.render(a, b)
  assert.equal(a[300], -left[300])
  deck.cancel(61)
  assert.equal(deck.renderer.song, song)
  assert.ok(deck.transitioning)
  deck.render(a, b)
  assert.equal(deck.frame, 1024)
  assert.deepEqual(a.slice(288), left.slice(800, 1024))
  assert.deepEqual(b.slice(288), right.slice(800, 1024))
  assert.equal(captured.length, 1024)
  for (let i = 0; i < captured.length; i++)
    assert.equal(captured[i], i >= 157 && i < 512 ? -left[i] : left[i])
  deck.schedule(next, sources, 1100, 62)
  deck.render(a, b)
  deck.accept(62)
  deck.cancel(62)
  assert.equal(deck.renderer.song, next)
  assert.equal(deck.frame, 1536)
})

test('scheduled sources replace old events without losing existing tails under a compensated master', () => {
  for (const outputRate of [44100, 48000, 96000]) {
    const { song, track, sources, left, right } = testSession(7200)
    left.fill(0)
    right.fill(0)
    const boundary = 2147
    left[boundary - 91] = 0.75
    right[boundary - 97] = -0.5
    left[boundary + 17] = 0.5
    const a = new Float32Array(left.length),
      b = new Float32Array(left.length)
    a[boundary - 17] = -0.4
    a[boundary + 11] = -0.5
    b[boundary + 1] = 0.25
    sources.second = { rate: 48000, channels: [a, b] }
    track.effects = [testEffect('delay', { time: 0.01, feedback: 0.5 }, 0.65)]
    song.master.effects = [testEffect('limiter', { threshold: 0, lookahead: 6 })]
    const scene = structuredClone(song)
    scene.tracks[0].clips = [testClip('second', 7200)]
    const expected = structuredClone(song)
    expected.tracks[0].clips = [
      testClip('fixture', boundary),
      testClip('second', 7200 - boundary, boundary, boundary),
    ]
    const count = Math.floor((6200 * outputRate) / RATE)
    const l = new Float32Array(count),
      r = new Float32Array(count)
    const oracle = new Renderer(expected, sources, outputRate)
    oracle.render(l, r)
    const deck = new Deck(song, sources, outputRate)
    deck.play(0, true)
    const printed: number[] = []
    deck.capture(track.id, (left, _right, n) => {
      for (let i = 0; i < n; i++) printed.push(left[i])
    })
    deck.schedule(scene, sources, boundary, 41)
    const actualL = new Float32Array(count),
      actualR = new Float32Array(count)
    for (let i = 0; i < count; i += 137) {
      deck.render(actualL.subarray(i, i + 137), actualR.subarray(i, i + 137))
    }
    assert.equal(printed.length, count)
    let maximum = 0
    for (let i = 0; i < count; i++) {
      maximum = Math.max(
        maximum,
        Math.abs(l[i] - actualL[i]),
        Math.abs(r[i] - actualR[i]),
        Math.abs(l[i] - printed[i]),
      )
    }
    assert.ok(maximum < 1e-6, outputRate + ' scene error ' + maximum)
  }
})

test('cuts through linear, equal-power, smooth and overlapping fades preserve the original gain at every sample', () => {
  for (const fadeShape of ['linear', 'power', 'smooth'] as const) {
    const c = { ...testClip('fade', 2000), fadeIn: 1400, fadeOut: 1100, fadeShape }
    const points = [0, 13, 459, 899, 900, 970, 1152, 1500, 1999, 2000]
    for (let k = 1; k < points.length; k++) {
      const from = points[k - 1],
        length = points[k] - from
      const trim = { ...c, ...sliceFades(c, from, length), length }
      for (let i = 0; i < length; i++) {
        assert.ok(Math.abs(clipFade(c, from + i) - clipFade(trim, i)) < 2e-15)
      }
    }
  }
  const plain = testClip('plain', 100)
  assert.equal(sliceFades(plain, -100, 400).fadeIn, 0)
  assert.equal(sliceFades(plain, -100, 400).fadeOut, 0)
})

test('selection playback cuts on the exact sample even during a loop, then normal looping resumes', () => {
  const { song, sources, left, right } = testSession(32768)
  song.loopEnabled = true
  song.loop = { start: 0, end: 32 }
  const deck = new Deck(song, sources, 48000)
  let stopped = 0
  deck.onstop = (_id, frame) => {
    stopped = frame
  }
  for (const until of [40, 128, 129, 1024, 1025]) {
    deck.play(32, false, 0, false, until)
    const l = new Float32Array(2048),
      r = new Float32Array(2048)
    deck.render(l, r)
    assert.equal(stopped, until)
    assert.equal(deck.frame, until)
    assert.ok(!deck.playing && deck.ended)
    assert.deepEqual(l.slice(0, until - 32), left.slice(32, until))
    assert.deepEqual(r.slice(0, until - 32), right.slice(32, until))
    assert.ok(l.subarray(until - 32).every((x) => x === 0))
    assert.ok(r.subarray(until - 32).every((x) => x === 0))
  }
  deck.play(0)
  const x = new Float32Array(103)
  deck.render(x, new Float32Array(x.length))
  assert.equal(deck.frame, 7)
  assert.equal(x[96], left[0])
})

test('configurable downbeat, regular click and subdivisions land at exact sample positions', () => {
  const { song, sources, left, right } = testSession(50000)
  left.fill(0)
  right.fill(0)
  song.clickSettings = { accent: -6, level: -12, highHz: 1000, lowHz: 500, subdivisions: 2 }
  const deck = new Deck(song, sources, 48000)
  deck.click = true
  deck.play(0)
  const x = new Float32Array(48000)
  deck.render(x, new Float32Array(x.length))
  const ideal = (db: number, age: number) => 10 ** (db / 20) * Math.exp((-age * 170) / 48000)
  assert.ok(Math.abs(x[12] - ideal(-6, 12)) < 1e-7)
  assert.ok(Math.abs(x[12024] - 0.5 * ideal(-12, 24)) < 1e-7)
  assert.ok(Math.abs(x[24024] - ideal(-12, 24)) < 1e-7)
  const count = new Float32Array(48000)
  deck.stop()
  deck.play(0, true, 2)
  deck.render(count, new Float32Array(count.length))
  assert.deepEqual(count, x)
})

test('optional monitoring seam softens the wrap without changing loop duration or exported samples', () => {
  const { song, sources, left } = testSession(4096)
  song.loopEnabled = true
  song.loop = { start: 128, end: 512 }
  song.loopFade = 64
  left.fill(1)
  const deck = new Deck(song, sources, 48000)
  deck.play(128)
  const x = new Float32Array(768),
    r = new Float32Array(768)
  deck.render(x, r)
  assert.equal(x[0], 0)
  assert.equal(x[64], 1)
  assert.ok(x[383] > 0 && x[383] < 0.03)
  assert.deepEqual(x.slice(0, 384), x.slice(384))
  const offline = new Renderer(song, sources)
  offline.render(x, r)
  assert.ok(x.every((v) => v === 1))
})

test('sparse interval index skips inactive regions behind a sustained layer at either side of block boundaries', () => {
  for (const size of [0, 1, 31, 32, 33, 64, 10031]) {
    const values = Array.from({ length: size }, (_, i) => ({
      start: i * 5,
      end: i * 5 + (i % 13 === 0 ? 703 : 3),
    }))
    if (values.length) values[0].end = size * 20
    const list = new SegmentList(values)
    for (const frame of [-1, 0, 3, 128, 152, 311, 320, size * 5 - 1, size * 5, size * 20]) {
      const expected = values.filter((item) => item.end > frame && item.start < frame + 127)
      const actual = []
      for (
        let i = list.first(frame);
        i < values.length && values[i].start < frame + 127;
        i = list.next(frame, i + 1)
      )
        actual.push(values[i])
      assert.deepEqual(actual, expected)
    }
  }
})

test('an export at the native source rate preserves PCM through a different project rate and identity warp', () => {
  for (const sourceRate of [44100, 48000, 88200, 96000]) {
    const { song, sources, left, right, clip } = testSession(sourceRate, sourceRate)
    for (const warp of [false, true]) {
      if (warp)
        clip.warp = [
          { frame: 0, source: 0 },
          { frame: 24000, source: sourceRate / 2 },
          { frame: 48000, source: sourceRate },
        ]
      const renderer = new Renderer(song, sources, sourceRate)
      const a = new Float32Array(sourceRate),
        b = new Float32Array(sourceRate)
      for (let i = 0; i < sourceRate; i += 231) renderer.render(a, b, i, Math.min(231, sourceRate - i))
      assert.deepEqual(a, left)
      assert.deepEqual(b, right)
    }
  }
})
