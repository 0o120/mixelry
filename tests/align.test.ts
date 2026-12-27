import assert from 'node:assert/strict'
import test from 'node:test'
import { audioClip, mapSource, sourceFrame } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { RATE, type Asset, type PCM } from '../src/model'
import { align, applyAlignment } from '../src/analysis/align'
import { anchored, lagAt, place, referenceTime } from '../src/analysis/sync/mapping'
import { dryWindow } from '../src/analysis/sync/verify'
import { inspectPcm, waveHeader } from '../src/media/pcm'

function noise(n: number, seed = 1303) {
  let s = 0,
    y = 0
  return Float32Array.from({ length: n }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    s = 0.55 * s + 0.45 * (seed / 2147483648 - 1)
    y = 0.65 * y + 0.35 * s
    return y * (0.6 + 0.32 * Math.sin(i * 0.0012))
  })
}
function file(data: Float32Array, rate = RATE, at = 0) {
  const asset: Asset = {
    id: 'a'.repeat(64),
    size: data.byteLength,
    channels: 1,
    codec: 'test',
    rate,
    name: 'fixture',
    frames: data.length,
  }
  return { asset, pcm: { rate, channels: [data] } as PCM, clip: audioClip(asset, at) }
}
const map = new TempoMap([{ tick: 0, bpm: 120 }])
function warp(data: Float32Array, sourceAt: (t: number) => number, rate = RATE, gain = 1) {
  return Float32Array.from({ length: Math.round((data.length * rate) / RATE) }, (_, i) => {
    const t = sourceAt((i * RATE) / rate),
      j = Math.floor(t),
      x = t - j
    return gain * ((data[j] ?? 0) * (1 - x) + (data[j + 1] ?? 0) * x)
  })
}
function near(actual: number, expected: number, max: number) {
  assert.ok(Math.abs(actual - expected) <= max, actual + ' should be within ' + max + ' of ' + expected)
}

test('a signed unity copy nulls at the exact placement without changing the source', async () => {
  const raw = noise(4 * RATE)
  const ref = file(raw, RATE, 6123)
  const target = file(
    warp(raw, (y) => y - 3217, RATE, -0.5),
    RATE,
    100000,
  )
  const snapshot = structuredClone(target.clip)
  const match = await align(ref, target, { analysisRate: 12000, maxLag: 0.25 })
  assert.ok(match.match, match.reason)
  near(match.offset, 3217, 1e-5)
  near(match.slope, 0, 1e-10)
  near(match.gainDb, 20 * Math.log10(2), 1e-5)
  assert.equal(match.polarity, -1)
  assert.ok(match.nullDb <= -150, 'Residual ' + match.nullDb)
  assert.ok((match.rawNullDb ?? 0) > 3)
  const adjusted = applyAlignment(
    ref.clip,
    target.clip,
    match,
    map,
    { [target.asset.id]: target.asset },
    true,
    true,
  )
  assert.equal(adjusted.start, 6123 - 3217)
  assert.equal(adjusted.offset, 0)
  assert.deepEqual(snapshot, target.clip)
  assert.ok((match.checks?.filter((p) => p.accepted).length ?? 0) >= 4)
  const xy = await dryWindow({ pcm: target.pcm, clip: adjusted }, ref.clip.start + 5000, 512)
  for (let i = 0; i < 512; i++) near(-2 * xy[0][i], raw[i + 5000], 1e-7)
})

test('fractional placement remains available through native source phase', async () => {
  const raw = noise(4 * RATE)
  const ref = file(raw, RATE, 12000),
    target = file(warp(raw, (y) => y - 1123.35))
  const result = await align(ref, target, { maxLag: 0.25 })
  assert.ok(result.match, result.reason)
  near(result.offset, 1123.35, 0.2)
  const edit = applyAlignment(ref.clip, target.clip, result, map, { [target.asset.id]: target.asset }, true)
  assert.ok(edit.offset > 0 && edit.offset < 1)
  near(mapSource(edit, RATE, ref.clip.start - edit.start), 1123.35, 0.2)
})

for (const [drift, rate] of [
  [0.0018, 44100],
  [-0.0032, 48000],
  [0.008, 96000],
  [0.012, 48000],
  [-0.025, 48000],
]) {
  test('linear time fit at ' + rate + ' Hz, drift ' + drift, async () => {
    const data = noise(5 * RATE)
    const target = file(
      warp(data, (t) => (t - 1874) / (1 + drift), rate),
      rate,
    )
    const result = await align(file(data), target, { analysisRate: 8000, maxLag: 0.22 })
    assert.ok(
      result.match,
      result.reason + ' ' + JSON.stringify(result.probes.map((p) => [p.at, p.score, p.lag, p.reason])),
    )
    near(result.offset, 1874, 0.8)
    near(result.slope, drift, 1 / (5 * RATE))
    assert.ok((result.peakError ?? 10) < 1.5)
  })
}

function changedTiming() {
  const n = 8 * RATE
  const points = [
    [0, 4000],
    [2.3 * RATE, 4055],
    [4.8 * RATE, 4267],
    [6.1 * RATE, 3990],
    [n, 4180],
  ]
  const lag = (t: number) => {
    const i = Math.max(
      1,
      points.findIndex((p) => p[0] >= t),
    )
    const [x, a] = points[i - 1],
      [y, b] = points[i]
    return a + ((t - x) * (b - a)) / (y - x)
  }
  const inverse = (t: number) => {
    let at = t - 4000
    for (let i = 0; i < 6; i++) at = t - lag(Math.min(n, at))
    return at
  }
  return { n, lag, inverse }
}

test('several local speed changes produce independently checked monotone reversible anchors', async () => {
  const { n, lag, inverse } = changedTiming(),
    source = noise(n)
  const ref = file(source, RATE, 0),
    target = file(warp(source, inverse, 44100, 0.7), 44100)
  const result = await align(ref, target, { maxLag: 0.3, analysisRate: 8000 })
  assert.ok(
    result.match,
    result.reason + ' ' + JSON.stringify(result.probes.map((p) => [p.at, p.lag, p.score, p.reason])),
  )
  assert.ok(result.anchors && result.anchors.length >= 4)
  const original = structuredClone(target.clip)
  const output = applyAlignment(ref.clip, target.clip, result, map, { [target.asset.id]: target.asset }, true)
  assert.deepEqual(target.clip, original)
  assert.ok(output.warp)
  let peak = 0
  for (let t = 6000; t < n - 6000; t += 137) {
    const error = Math.abs(lagAt(result, t) - lag(t))
    peak = Math.max(peak, error)
    near(referenceTime(result, t + lagAt(result, t)), t, 1e-6)
    near((mapSource(output, 44100, t) * RATE) / 44100, t + lag(t), 0.1)
  }
  console.log(
    'Local drift anchors',
    result.anchors.length,
    'dense peak frames',
    peak,
    'held-out RMS',
    result.rmsError,
    'dry residual dB',
    result.nullDb,
  )
  assert.ok(peak < 0.1)
  assert.ok((result.rmsError ?? 10) < 0.1)
  assert.ok(result.nullDb < -15)
  for (let i = 1; i < output.warp.length; i++) {
    assert.ok(output.warp[i].frame > output.warp[i - 1].frame)
    assert.ok(output.warp[i].source > output.warp[i - 1].source)
  }
})

test('smooth tempo variation remains nonlinear and stays within the measured residual', async () => {
  const n = 8 * RATE,
    source = noise(n)
  const start = -0.001,
    q = 0.003 / (2 * n),
    delay = 2600
  const target = file(
    warp(source, (t) => (2 * (t - delay)) / (1 + start + Math.sqrt((1 + start) ** 2 + 4 * q * (t - delay)))),
  )
  const report = await align(file(source), target, { maxLag: 0.2 })
  assert.ok(report.match, report.reason)
  assert.ok(report.anchors)
  for (let i = Math.round(0.1 * n); i < 0.9 * n; i += 1234)
    near(lagAt(report, i), delay + start * i + q * i * i, 1)
})

test('reject sparse clicks, loops even outside the lag search, splices, conflicting channels and independent performances', async () => {
  const n = 4 * RATE,
    base = noise(n)
  const clicks = Float32Array.from(base, (_, i) => (i % 14639 === 21 ? 0.8 : 0))
  const repeat = Float32Array.from(base, (_, i) => base[i % 18971])
  const splice = warp(base, (t) => t - (t > 98000 ? 1020 : 820))
  const other = noise(n, 1733)
  const mixed = file(base)
  mixed.pcm.channels.push(base)
  const opposite = file(base)
  opposite.pcm.channels.push(Float32Array.from(base, (x) => -x))
  for (const [a, b, label] of [
    [file(clicks), file(clicks), 'sparse'],
    [file(repeat), file(repeat), 'repeated'],
    [file(base), file(warp(base, (t) => t - (t > 98000 ? 828 : 820))), 'eight-frame splice'],
    [file(base), file(warp(base, (t) => t - (t > 98000 ? 816 : 820))), 'four-frame splice'],
    [file(base), file(splice), 'splice'],
    [mixed, opposite, 'mixed polarity'],
    [file(base), file(other), 'unrelated'],
  ] as const) {
    const result = await align(a, b, { maxLag: 0.05 })
    assert.equal(result.match, false, label + ' was accepted. ' + result.reason)
    assert.throws(
      () => applyAlignment(a.clip, b.clip, result, map, { [b.asset.id]: b.asset }, true),
      /not reliable/,
    )
  }
})

test('a streamed target ignores its lossy preview, honors cancellation and returns a truthful residual', async () => {
  const source = noise(RATE * 2),
    shifted = warp(source, (t) => t + 123)
  const target = file(shifted)
  const blob = new Blob([
    waveHeader({ rate: RATE, channels: 1, frames: source.length, bits: 32 }),
    shifted.slice(),
  ])
  target.pcm = {
    rate: RATE,
    channels: [new Float32Array(1)],
    stream: {
      id: 'fixture',
      frames: shifted.length,
      blockSize: 16384,
      channels: 1,
      blob,
      layout: await inspectPcm(blob),
      previewStride: 128,
    },
  }
  const controller = new AbortController()
  await assert.rejects(
    align(
      file(source),
      target,
      { maxLag: 0.1 },
      { signal: controller.signal, progress: () => controller.abort() },
    ),
    { name: 'AbortError' },
  )
  const result = await align(file(source), target, { maxLag: 0.1, analysisRate: 4000 })
  assert.ok(result.match, result.reason)
  near(result.offset, -123, 0.001)
  assert.ok(result.nullDb < -150)
})

test('anchor mapping refuses crossing pins and preserves clip envelopes during a trimmed correction', () => {
  assert.throws(
    () =>
      anchored([
        { at: 0, lag: 0 },
        { at: 100, lag: -101 },
      ]),
    /cross/,
  )
  const ref = file(noise(20000)),
    target = file(noise(20000))
  target.clip.fadeIn = 1000
  target.clip.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -2, curve: 0 },
        { frame: 1000, value: -6, curve: 0 },
      ],
    },
  ]
  target.clip.startTick = 0
  target.clip.lengthTicks = 800
  const next = place(ref.clip, target.clip, { offset: 250, slope: 0 }, target.asset)
  assert.equal(next.offset, 250)
  assert.equal(next.startTick, undefined)
  assert.equal(next.fadeIn, 750)
  assert.equal(next.automation?.[0].points[1].frame, 750)
  near(next.automation![0].points[0].value, -3, 1e-6)
  assert.equal(target.clip.automation[0].points[0].value, -2)
})

test('hour-long lazy PCM windows follow cumulative drift beyond the initial lag range with bounded reads', async () => {
  const frames = 3600 * RATE
  const lag = 1024,
    drift = 0.00032
  let maximum = 0,
    total = 0
  function generated(i: number) {
    let x = Math.imul(i ^ 0x527165, 1664525)
    x ^= x >>> 16
    x = Math.imul(x, 0x45d9f3b)
    return (x ^ (x >>> 16)) / 2147483648
  }
  const sample = (i: number) => 0.25 * generated(i - 1) + 0.5 * generated(i) + 0.25 * generated(i + 1)
  function lazy(shifted: boolean) {
    class VirtualPcm extends Blob {
      override get size() {
        return frames * 4
      }
      override slice(start = 0, end = this.size) {
        const length = Math.max(0, Math.min(end, this.size) - start)
        maximum = Math.max(maximum, length)
        total += length
        const plane = new Float32Array(length / 4)
        for (let i = 0; i < plane.length; i++) {
          const t = shifted ? (start / 4 + i - lag) / (1 + drift) : start / 4 + i
          const p = Math.floor(t),
            f = t - p
          plane[i] = sample(p) * (1 - f) + sample(p + 1) * f
        }
        return new Blob([plane])
      }
    }
    const region = file(new Float32Array(1))
    region.clip.length = frames
    region.pcm.stream = {
      id: 'lazy-' + String(shifted),
      blob: new VirtualPcm(),
      frames,
      channels: 1,
      blockSize: 16384,
      previewStride: 2048,
      layout: {
        codec: 'WAV float',
        offset: 0,
        rate: RATE,
        channels: 1,
        frames,
        stride: 4,
        bits: 32,
        float: true,
        little: true,
        unsigned: false,
        metadata: {},
      },
    }
    return region
  }
  const result = await align(lazy(false), lazy(true), { maxLag: 0.125, analysisRate: 8000 })
  assert.ok(result.match, result.reason)
  near(result.offset, lag, 0.5)
  near((result.slope - drift) * frames, 0, 0.75)
  assert.ok(maximum <= 8 * 1024 ** 2)
  assert.ok(total < (frames * 4) / 4)
  console.log(
    'Hour alignment',
    result.offset,
    result.slope * 1e6,
    'ppm, bytes read',
    total,
    'peak slice',
    maximum,
  )
})

test('reject a long repeated block even when the configured lag range is narrow', async () => {
  const period = 4 * RATE + 5
  const loop = noise(period)
  const repeated = Float32Array.from({ length: period * 3 }, (_, i) => loop[i % period])
  const match = await align(file(repeated), file(repeated), { maxLag: 0.02, analysisRate: 8000 })
  assert.equal(match.match, false)
  assert.match(match.reason, /repetitive/i)
})

test('alignment follows the audible right channel of a mapped pair while unused source channels disagree', async () => {
  const frames = RATE * 3
  const dry = noise(frames)
  const ref = file(noise(frames, 5))
  const target = file(noise(frames, 7))
  ref.pcm.channels.push(noise(frames, 9), new Float32Array(frames), dry)
  target.pcm.channels.push(
    warp(dry, (t) => t - 127),
    new Float32Array(frames),
    noise(frames, 11),
  )
  ref.clip.channel = 2
  ref.clip.channelRight = 3
  target.clip.channel = 2
  target.clip.channelRight = 1
  const report = await align(ref, target, { maxLag: 0.15 })
  assert.ok(report.match, report.reason)
  assert.equal(report.channel, 1)
  assert.equal(report.offset, 127)
  assert.ok(report.nullDb < -150)
})

test('reverse alignment keeps the last-sample phase and perfectly nulls a clipped delayed copy', async () => {
  const raw = noise(5 * RATE)
  const ref = file(raw)
  const delayed = warp(raw, (t) => t - 4321).reverse()
  const target = file(delayed)
  target.clip.reverse = true
  target.clip.hits = [1321, 4321, 8200]
  const initial = structuredClone(target.clip)
  const result = await align(ref, target, { maxLag: 0.2, analysisRate: 12000 })
  assert.ok(result.match, result.reason)
  assert.equal(result.offset, 4321)
  assert.ok(result.nullDb <= -150)
  const next = applyAlignment(ref.clip, target.clip, result, map, { [target.asset.id]: target.asset }, true)
  assert.equal(next.reverse, true)
  assert.equal(next.offset, 0)
  assert.equal(next.start, 0)
  assert.equal(next.length, raw.length - 4321)
  assert.deepEqual(next.hits, [0, 3879])
  assert.deepEqual(initial, target.clip)
  for (const from of [0, RATE, next.length - 300]) {
    const data = await dryWindow({ clip: next, pcm: target.pcm }, from, 300)
    for (let k = 0; k < 300; k++) near(data[0][k], raw[from + k], 1e-7)
  }
})

test('fractional positive and negative reversed clock edits preserve source positions through rate conversion', () => {
  const ref = file(noise(RATE), RATE, 800)
  const target = file(noise(RATE * 2), 96000)
  target.clip.reverse = true
  target.clip.offset = 130.125
  target.clip.length = 45000
  target.clip.fadeIn = 500
  target.clip.fadeOut = 700
  for (const offset of [-3400.37, -1.125, 0, 0.495, 791.26, 1260.53]) {
    for (const slope of [-0.0181, 0.0, 0.0017, 0.025]) {
      const model = { offset, slope }
      const next = place(ref.clip, target.clip, model, target.asset)
      assert.equal(next.reverse, true)
      assert.ok(next.offset >= target.clip.offset - 1e-6)
      for (const frame of [0, 0.5, 1, 202.1, next.length / 2, next.length - 2, next.length - 1]) {
        const t = next.start + frame - ref.clip.start
        const prior = t + lagAt(model, t)
        assert.ok(prior >= -1e-6 && prior <= target.clip.length - 1 + 1e-6)
        near(sourceFrame(next, 96000, frame), sourceFrame(target.clip, 96000, prior), 1e-6)
      }
    }
  }
})

test('a reversed nonlinear correction composes original warp points without reversing their stored order', () => {
  const ref = file(noise(100000), RATE, 3000)
  const original = file(noise(100000))
  const target = original.clip
  target.reverse = true
  target.offset = 400
  target.length = 96000
  target.warp = [
    { frame: 0, source: 400 },
    { frame: 18000, source: 16840 },
    { frame: 69222, source: 71515 },
    { frame: 96000, source: 96599 },
  ]
  const relation = anchored([
    { at: 0, lag: 300.14 },
    { at: 23111, lag: 692.45 },
    { at: 74123, lag: 81.77 },
    { at: 96000, lag: 318.22 },
  ])
  const next = place(ref.clip, target, relation, original.asset)
  assert.ok(next.warp && next.warp.length >= 6)
  assert.equal(next.reverse, true)
  for (let i = 1; i < next.warp.length; i++) {
    assert.ok(next.warp[i].frame > next.warp[i - 1].frame)
    assert.ok(next.warp[i].source > next.warp[i - 1].source)
  }
  for (let i = 0; i < next.length; i += 13) {
    const t = next.start + i - ref.clip.start
    near(sourceFrame(next, RATE, i), sourceFrame(target, RATE, t + lagAt(relation, t)), 1e-6)
  }
})

test('reversed detector recovers real nonlinear timing and remains conservative on different signals', async () => {
  const { n, inverse } = changedTiming()
  const raw = noise(n)
  const target = file(warp(raw, inverse).reverse())
  target.clip.reverse = true
  const report = await align(file(raw), target, { maxLag: 0.3, analysisRate: 8000 })
  assert.ok(report.match, report.reason)
  assert.ok(report.anchors && report.anchors.length >= 4)
  assert.ok((report.rmsError ?? 100) < 0.35)
  const unrelated = file(noise(n, 123765))
  const reject = await align(unrelated, target, { maxLag: 0.2 })
  assert.equal(reject.match, false)
})
