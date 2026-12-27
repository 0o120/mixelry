import test from 'node:test'
import assert from 'node:assert/strict'
import { audioClip, sourceFrame } from '../src/domain'
import { RATE, type Asset, type AudioClip, type PCM } from '../src/model'
import { broadcastFrame, clipMarkers } from '../src/source'
import { inspectPcm, waveHeader } from '../src/media/pcm'
import { defaults, hzAt, modes, repairPlane, repair, type Repair } from '../src/analysis/spectrum'
import { printRepair } from '../src/analysis/spectral/engine'
import { comparePair, previewSlice, recipe } from '../src/analysis/spectral/recipe'
import { checkPrintedTags, printMetadata, sourceTags } from '../src/analysis/spectral/metadata'
import { frequencyZoom, localSelection, rectangle, restored } from '../src/analysis/spectral/viewport'
import { views } from '../src/analysis/read'

function options(length: number, update: Partial<Repair> = {}): Repair {
  return {
    mode: 'cut',
    from: 0,
    to: length,
    selection: { start: 0, end: length },
    fft: 1024,
    minHz: 500,
    maxHz: 1000,
    strength: 1,
    removed: false,
    ...update,
  }
}

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected)
}

function noise(length: number, seed = 19) {
  return Float32Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed / 2147483648 - 1) * 0.03
  })
}
const sine = (i: number, hz: number, rate = RATE) => Math.sin((2 * Math.PI * i * hz) / rate)

test('weighted overlap/add uses correct phase normalization, including both edges and all display windows', () => {
  const data = noise(29857)
  for (const window of modes) {
    const all = options(data.length, { minHz: 0, maxHz: 24000, window })
    const passed = repairPlane(data, RATE, { ...all, mode: 'keep' })
    const zero = repairPlane(data, RATE, { ...all, strength: 0 })
    assert.deepEqual(passed, data)
    assert.deepEqual(zero, data)
    const output = repairPlane(data, RATE, {
      ...all,
      selection: { start: 401, end: 28998 },
      edgeMs: 0.5,
      strength: 0.8,
    })
    let peak = 0
    for (let i = 0; i < data.length; i++) {
      if (i < 401 || i >= 28998) assert.equal(output[i], data[i])
      if (i >= 425 && i < 28974) peak = Math.max(peak, Math.abs(output[i] - 0.2 * data[i]))
    }
    assert.ok(peak < 1e-8, window + ' reconstruction error ' + peak)
    const inside = repairPlane(data, RATE, options(data.length, { window }))
    const outside = repairPlane(data, RATE, options(data.length, { mode: 'keep', window }))
    for (let i = 0; i < data.length; i++) near(inside[i] + outside[i], data[i], 1e-7)
  }
})

test('band suppression preserves an independent tone, the selection exterior and the complementary residual', () => {
  const length = 48000
  const data = Float32Array.from({ length }, (_, i) => 0.21 * sine(i, 750) + 0.14 * sine(i, 4500))
  for (const window of modes) {
    const edit = options(length, { window, selection: { start: 4000, end: 42000 }, transitionHz: 20 })
    const clean = repairPlane(data, RATE, edit),
      removed = repairPlane(data, RATE, { ...edit, removed: true })
    let pass = 0,
      error = 0,
      residue = 0
    for (let i = 0; i < length; i++) {
      if (i < 4000 || i >= 42000) {
        assert.equal(clean[i], data[i])
        assert.equal(removed[i], 0)
      }
      if (i >= 5500 && i < 40500) {
        pass = Math.max(pass, Math.abs(clean[i] - 0.14 * sine(i, 4500)))
        error = Math.max(error, Math.abs(removed[i] - 0.21 * sine(i, 750)))
      }
      residue = Math.max(residue, Math.abs(removed[i] + clean[i] - data[i]))
    }
    assert.ok(
      pass < 1e-6 && error < 1e-6 && residue < 4e-8,
      window + ' ' + JSON.stringify({ pass, error, residue }),
    )
  }
})

test('isolated positive, negative and alternating short bursts are bridged while clean attacks and steps remain intact', () => {
  const length = 50000
  const clean = Float32Array.from(
    { length },
    (_, i) => 0.13 * sine(i, 215) + (i >= 32000 ? 0.43 * Math.exp(-(i - 32000) / 520) : 0),
  )
  const data = clean.slice()
  data[10010] += 0.75
  data[18317] -= 0.9
  for (let i = 0; i < 5; i++) data[24500 + i] += i % 2 ? -0.71 : 0.72
  data[40115] += 0.85
  const settings = options(length, { mode: 'click', selection: { start: 10010, end: 39110 } })
  const output = repairPlane(data, RATE, settings)
  let peak = 0,
    changed = 0
  for (let i = 0; i < length; i++) {
    const touched = i === 10010 || i === 18317 || (i >= 24500 && i < 24505)
    if (output[i] !== data[i]) changed++
    if (touched) peak = Math.max(peak, Math.abs(output[i] - clean[i]))
    else assert.equal(output[i], data[i])
  }
  assert.equal(changed, 7)
  assert.ok(peak < 0.0001, 'Bridge error ' + peak)
  assert.deepEqual(repairPlane(clean, RATE, settings), clean)
  console.log('Repaired click samples', changed, 'peak error', peak)
})

test('noise print is independent from target selection and preserves tone and transient energy', () => {
  const n = 96000
  const data = noise(n)
  data[17500] += 0.9
  for (let i = 37000; i < n; i++) data[i] += 0.2 * sine(i, 1500)
  data[52000] += 0.85
  const settings = options(n, {
    mode: 'denoise',
    minHz: 0,
    maxHz: 24000,
    profile: { start: 0, end: 32000 },
    selection: { start: 35000, end: 82000 },
    protect: 1,
  })
  const output = repairPlane(data, RATE, settings)
  const removed = repairPlane(data, RATE, { ...settings, removed: true })
  let before = 0,
    after = 0,
    amplitude = 0,
    peak = 0
  for (let i = 0; i < n; i++) {
    if (i < 35000 || i >= 82000) assert.equal(output[i], data[i])
    near(output[i] + removed[i], data[i], 5e-8)
    if (i >= 56000 && i < 80000) {
      const tone = sine(i, 1500)
      before += (data[i] - 0.2 * tone) ** 2
      after += (output[i] - 0.2 * tone) ** 2
      amplitude += (output[i] * tone * 2) / 24000
    }
    if (i === 52000) peak = Math.abs(output[i])
  }
  const improvement = 10 * Math.log10(before / after)
  assert.ok(improvement > 6, 'Noise reduction ' + improvement)
  near(amplitude, 0.2, 0.002)
  assert.ok(peak > 0.78, 'Peak ' + peak)
  console.log('Noise rejection dB', improvement, 'probe amplitude', amplitude, 'transient', peak)
})

test('left, right, mid and side operate on selected channels without changing complementary planes', async () => {
  const n = 16401,
    rate = 44100
  const left = Float32Array.from(
    { length: n },
    (_, i) => 0.11 * sine(i, 422, rate) + 0.07 * sine(i, 1700, rate),
  )
  const right = Float32Array.from(
    { length: n },
    (_, i) => 0.11 * sine(i, 422, rate) - 0.07 * sine(i, 1700, rate),
  )
  const pcm = { rate, channels: [left, right] }
  for (const channel of ['left', 'right', 'mid', 'side'] as const) {
    const cfg = options(n, { channel, minHz: 0, maxHz: 24000 })
    const clean = await repair(pcm, cfg)
    const removed = await repair(pcm, { ...cfg, removed: true })
    if (channel === 'left') assert.deepEqual(clean.channels[1], right)
    if (channel === 'right') assert.deepEqual(clean.channels[0], left)
    for (let i = 0; i < n; i++) {
      if (channel === 'mid') near(clean.channels[0][i], 0.07 * sine(i, 1700, rate), 3e-8)
      if (channel === 'side') near(clean.channels[1][i], 0.11 * sine(i, 422, rate), 3e-8)
      for (let c = 0; c < 2; c++)
        near(clean.channels[c][i] + removed.channels[c][i], pcm.channels[c][i], 3e-8)
    }
  }
  await assert.rejects(repair({ rate, channels: [left] }, options(n, { channel: 'side' })), /stereo/)
})

test('streamed print and bounded preview agree exactly across chunk seams, including denoise and a crossing click', async () => {
  const n = 275991,
    rate = 48000
  const plane = noise(n)
  for (let i = 0; i < n; i++) plane[i] += 0.16 * sine(i, 2283)
  for (let i = 262142; i < 262147; i++) plane[i] += 0.86
  const file = new Blob([waveHeader({ rate, frames: n, channels: 1, bits: 32 }), plane])
  const pcm: PCM = {
    rate,
    channels: [new Float32Array([NaN])],
    stream: {
      id: 'stream',
      frames: n,
      channels: 1,
      blockSize: 16384,
      previewStride: 256,
      blob: file,
      layout: await inspectPcm(file),
    },
  }
  for (const mode of ['cut', 'denoise', 'click'] as const) {
    const cfg = options(n, {
      mode,
      fft: 2048,
      window: 'Blackman',
      maxHz: 5000,
      profile: mode === 'denoise' ? { start: 1000, end: 80000 } : undefined,
    })
    const progress: number[] = []
    const full = await printRepair(pcm, cfg, { progress: (f) => progress.push(f) })
    assert.equal(full.stats.frames, n)
    assert.equal(full.blob.size, n * 4 + 56)
    assert.ok(progress.every((value, i) => i === 0 || progress[i - 1] <= value))
    assert.equal(progress.at(-1), 1)
    if (mode === 'click') assert.equal(full.stats.clicks, 1)
    const render = { start: 253000, end: 274999 }
    const excerpt = await repair(pcm, { ...cfg, render })
    const bytes = await full.blob.slice(56 + 4 * render.start, 56 + 4 * render.end).arrayBuffer()
    assert.deepEqual(new Float32Array(bytes), excerpt.channels[0])
    const reference = repairPlane(plane, rate, cfg)
    assert.deepEqual(reference.subarray(render.start, render.end), excerpt.channels[0])
  }
})

test('clip preview translates varispeed time and frequency, retaining source phase and arrangement start', () => {
  const asset: Asset = {
    id: 'orig',
    name: 'probe',
    codec: 'float',
    size: 4000000,
    channels: 1,
    rate: 44100,
    frames: 1000000,
  }
  const clip = audioClip(asset, 1437)
  clip.offset = 500.375
  clip.speed = 1.5
  clip.length = 280000
  const plan = recipe(clip, asset, { start: 30000, end: 90000 }, options(1, { minHz: 1200, maxHz: 3400 }))
  assert.equal(plan.offset, 256.375)
  assert.equal(plan.settings.edgeMs, 4.5)
  near(plan.settings.minHz, 800, 1e-10)
  const span = previewSlice(clip, asset, plan, clip.start + 50000, 2)
  const first = span.range.start - clip.start
  near(
    span.offset + span.settings.render!.start + plan.settings.from,
    clip.offset + (first * clip.speed * asset.rate) / RATE,
    1e-7,
  )
  const pair = comparePair(clip, span, { rate: asset.rate, channels: [new Float32Array(1000)] })
  assert.equal(pair.a.tracks[0].clips[0].start, clip.start)
  assert.equal(pair.b.tracks[0].clips[0].start, span.range.start)
  assert.ok(!Object.hasOwn(pair.additional, clip.assetId))
  assert.equal(clip.offset, 500.375)
})

test('the preview contains its playhead even when 32 channels at high speed leave less than 150 ms of memory', () => {
  const frames = 768000 * 60
  const asset: Asset = {
    id: 'wide',
    name: 'wide',
    rate: 768000,
    channels: 32,
    frames,
    codec: 'float',
    size: frames * 128,
  }
  const clip = audioClip(asset, 12345)
  clip.speed = 16
  clip.length = Math.floor(clip.length / clip.speed)
  const plan = recipe(clip, asset, { start: 0, end: clip.length }, options(1, { edgeMs: 200 }))
  assert.equal(plan.settings.edgeMs, 3200)
  const playhead = clip.start + 70000
  const slice = previewSlice(clip, asset, plan, playhead, 12)
  assert.ok(slice.range.start <= playhead && playhead < slice.range.end)
  assert.ok(
    (slice.settings.render!.end - slice.settings.render!.start) * asset.channels * 4 <= 24 * 1024 ** 2,
  )
})

test('adaptive stereo analysis splits fast multichannel reads without a second decode or a sub-sample discontinuity', async () => {
  const rate = 96000,
    channels = 4,
    frames = 4500000,
    stride = channels * 4
  let maximum = 0,
    total = 0
  class VirtualQuad extends Blob {
    override get size() {
      return frames * stride
    }
    override slice(start = 0, end = this.size) {
      maximum = Math.max(maximum, end - start)
      total += end - start
      const samples = new Float32Array((end - start) / 4)
      for (let i = 0; i < samples.length; i += channels) {
        const at = (start / stride + i / channels) / 2 ** 23
        samples[i + 3] = at
        samples[i + 2] = -at
      }
      return new Blob([samples])
    }
  }
  const asset: Asset = {
    id: 'generated',
    name: 'quad',
    codec: 'float',
    size: frames * stride,
    channels,
    frames,
    rate,
  }
  const blob = new VirtualQuad()
  const pcm: PCM = {
    rate,
    channels: [],
    stream: {
      id: 'virtual',
      frames,
      channels,
      blockSize: 16384,
      previewStride: 256,
      blob,
      layout: {
        codec: 'float',
        rate,
        channels,
        frames,
        bits: 32,
        float: true,
        little: true,
        unsigned: false,
        stride,
        metadata: {},
        offset: 0,
      },
    },
  }
  const clip = audioClip(asset)
  clip.speed = 16
  clip.length = 136000
  clip.offset = 503.375
  clip.channel = 3
  clip.channelRight = 2
  const [a, b] = await views({ clip, pcm }, 0, clip.length, RATE, [0, 1])
  assert.ok(maximum <= 12 * 1024 ** 2)
  assert.ok(total <= frames * stride, 'Both planes should share one source read per chunk.')
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i], Math.fround((clip.offset + 32 * i) / 2 ** 23))
    assert.equal(b[i], -a[i])
  }
})

test('viewport and preferences remain bounded and frequency zoom preserves the cursor anchor', () => {
  const restoredState = restored({
    display: { fft: 7, minHz: Infinity, maxHz: -100, window: 'unknown' },
    floor: -1,
    mode: 'oops',
    strength: NaN,
  })
  assert.equal(restoredState.display.fft, defaults.fft)
  assert.equal(restoredState.display.window, 'Hann')
  assert.ok(restoredState.display.maxHz > restoredState.display.minHz)
  assert.equal(restoredState.floor, -20)
  assert.equal(restoredState.mode, 'cut')
  for (const log of [false, true]) {
    const display = { ...defaults, log }
    const updated = frequencyZoom(display, 0.46, 2)
    near(hzAt(updated, 0.46), hzAt(display, 0.46), 1)
  }
  assert.deepEqual(localSelection({ start: 48000, end: 96000 }, { start: 12000, end: 72000 }), {
    start: 0,
    end: 24000,
  })
  assert.equal(rectangle(defaults, 0, 1000, { start: 1300, end: 1800 }, { lo: 15, hi: 16000 }), undefined)
})

test('cancel and malformed DSP inputs return explicit errors and leave original data intact', async () => {
  const data = noise(64000)
  const raw = data.slice()
  const controller = new AbortController()
  const pcm = { rate: 48000, channels: [data] }
  await assert.rejects(
    printRepair(pcm, options(data.length), { signal: controller.signal, progress: () => controller.abort() }),
    { name: 'AbortError' },
  )
  assert.deepEqual(data, raw)
  assert.throws(() => repairPlane(data, RATE, options(data.length, { fft: 255 })), /FFT/)
  assert.throws(
    () => repairPlane(data, RATE, options(data.length, { minHz: 26000, maxHz: 28000 })),
    /frequency/,
  )
  assert.throws(() => repairPlane(data, RATE, options(data.length, { strength: NaN })), /strength/)
  await assert.rejects(
    repair({ rate: RATE, channels: [new Float32Array(2000)] }, options(2000, { mode: 'denoise' })),
    /silent/,
  )
})

test('mapped stereo affects only the selected native pair, including one-sided and mid/side edits', async () => {
  const length = 10001
  const channels = [noise(length, 37), noise(length, 95), noise(length, 121), noise(length, 33)]
  const asset: Asset = {
    id: 'multi',
    rate: RATE,
    channels: 4,
    frames: length,
    size: length * 16,
    name: 'quad',
    codec: 'fixture',
  }
  const clip = audioClip(asset)
  clip.channel = 3
  clip.channelRight = 2
  for (const mode of ['left', 'right', 'mid', 'side', 'all'] as const) {
    const selection = options(length, { minHz: 0, maxHz: 24000, channel: mode })
    const plan = recipe(clip, asset, { start: 0, end: clip.length }, selection)
    const actual = await repair({ rate: RATE, channels }, plan.settings)
    const expected = await repair({ rate: RATE, channels: [channels[3], channels[2]] }, selection)
    assert.deepEqual(actual.channels[0], channels[0])
    assert.deepEqual(actual.channels[1], channels[1])
    assert.deepEqual(actual.channels[3], expected.channels[0])
    assert.deepEqual(actual.channels[2], expected.channels[1])
  }
  delete clip.channelRight
  const single = recipe(
    clip,
    asset,
    { start: 0, end: clip.length },
    options(length, { minHz: 0, maxHz: 24000, channel: 'all' }),
  )
  const result = await repair({ rate: RATE, channels }, single.settings)
  assert.deepEqual(result.channels[3], new Float32Array(length))
  assert.deepEqual(result.channels.slice(0, 3), channels.slice(0, 3))
})

if (process.env.MX_SPECTRAL_SCALE === '1')
  test('three minute stereo repair exceeds resident PCM budget with a bounded read size', async () => {
    const rate = 48000,
      channels = 2,
      frames = 180 * rate,
      stride = channels * 4
    let maximum = 0,
      total = 0
    const cycle = Float32Array.from({ length: 128 }, (_, index) => {
      const i = Math.floor(index / 2)
      return 0.21 * sine(i, 750) + (index % 2 ? -0.14 : 0.14) * sine(i, 4500)
    })
    class Generated extends Blob {
      override get size() {
        return frames * stride
      }
      override slice(start = 0, end = this.size) {
        total += end - start
        maximum = Math.max(maximum, end - start)
        const samples = new Float32Array((end - start) / 4)
        for (let i = 0; i < samples.length; i++) samples[i] = cycle[(start / 4 + i) % 128]
        return new Blob([samples])
      }
    }
    const blob = new Generated()
    const pcm: PCM = {
      rate,
      channels: [],
      stream: {
        id: 'long',
        frames,
        channels,
        blockSize: 16384,
        previewStride: 256,
        blob,
        layout: {
          codec: 'float',
          rate,
          channels,
          frames,
          bits: 32,
          float: true,
          little: true,
          unsigned: false,
          stride,
          metadata: {},
          offset: 0,
        },
      },
    }
    const settings = options(frames, { window: 'Blackman', fft: 2048 })
    const t = performance.now()
    const printed = await printRepair(pcm, settings)
    const elapsed = (performance.now() - t) / 1000
    assert.equal(printed.blob.size, frames * stride + 56)
    assert.ok(maximum < 3 * 1024 ** 2)
    assert.ok(total < frames * stride * 1.04)
    let peak = 0
    for (const at of [254001, frames / 2 - 5000, frames - 22000]) {
      const end = at + 12000
      const excerpt = await repair(pcm, { ...settings, render: { start: at, end } })
      const actual = new Float32Array(
        await printed.blob.slice(56 + at * stride, 56 + end * stride).arrayBuffer(),
      )
      for (let i = 0; i < end - at; i++) {
        for (let ch = 0; ch < 2; ch++) {
          const value = actual[i * 2 + ch]
          assert.equal(value, excerpt.channels[ch][i])
          peak = Math.max(peak, Math.abs(value - (ch ? -0.14 : 0.14) * sine(i + at, 4500)))
        }
      }
    }
    assert.ok(peak < 1e-6)
    console.log('Long repair', {
      seconds: elapsed,
      realtime: 180 / elapsed,
      output: printed.blob.size,
      largestSlice: maximum,
      peak,
    })
  })

test('reverse varispeed preserves the global source phase for every preview boundary and maps the pinned profile separately', () => {
  const asset: Asset = {
    id: 'rev',
    name: 'phase',
    codec: 'float',
    size: 8000000,
    channels: 2,
    rate: 44100,
    frames: 1000000,
  }
  const clip = { ...audioClip(asset, 7211), offset: 35000.375, speed: 1.5, length: 260000, reverse: true }
  const time = { start: 32178, end: 94652 },
    profile = { start: 1000, end: 23000 }
  const edit = options(1, { mode: 'denoise', profile, minHz: 1200, maxHz: 12000 })
  const plan = recipe(clip, asset, time, edit)
  const mirror = (r: { start: number; end: number }) => ({
    start: clip.length - r.end,
    end: clip.length - r.start,
  })
  const forward = recipe({ ...clip, reverse: false }, asset, mirror(time), {
    ...edit,
    profile: mirror(profile),
  })
  assert.deepEqual(plan.settings, forward.settings)
  for (const playhead of [0, 40000, 78000, 259999]) {
    const span = previewSlice(clip, asset, plan, clip.start + playhead, 1)
    const output = comparePair(clip, span, { rate: asset.rate, channels: [new Float32Array(100)] })
    const b = output.b.tracks[0].clips[0] as AudioClip
    assert.equal(b.reverse, true)
    assert.ok(b.start <= clip.start + time.end && b.start + b.length > clip.start + time.start)
    for (const j of [0, 1, 20, 5000, b.length - 1]) {
      const original = sourceFrame(clip, asset.rate, b.start - clip.start + j)
      const preview = plan.settings.from + span.settings.render!.start + sourceFrame(b, asset.rate, j)
      near(preview, original, 1e-7)
    }
  }
})

test('reversed mapped click repair and removed signal retain native order, exact speaker bits, cropped cues and a 64-bit BWF origin', async () => {
  const input: Asset = {
    id: 'quad',
    name: 'quad.wav',
    codec: 'WAV PCM',
    size: 1600000,
    channels: 4,
    rate: RATE,
    frames: 180000,
    metadata: {
      timeReference: String(2 ** 32 + 13),
      originator: 'Generated',
      originatorReference: 'UNIT001',
      description: 'Probe',
      originationDate: '2024-02-29',
      originationTime: '23:59:58',
      channelMask: '0x33',
      title: 'Title',
      artist: 'Lab',
      album: 'Set',
      track: '7',
      validBits: '16',
      containerBits: '24',
      umid: '0'.repeat(128),
      codingHistory: 'old',
      cues: JSON.stringify([
        { name: 'Before', frame: 2 },
        { name: 'Cross in', frame: 9000, end: 12000 },
        { name: 'Pulse', frame: 93999 },
        { name: 'Cross out', frame: 103000, end: 110000 },
        { name: 'After', frame: 106256 },
      ]),
    },
  }
  const clip = {
    ...audioClip(input, 5000),
    offset: 10000,
    length: 96000,
    reverse: true,
    channel: 3,
    channelRight: 2,
  }
  const time = { start: 12000, end: 12003 }
  const edit = options(1, { mode: 'click', channel: 'right' })
  const plan = recipe(clip, input, time, edit)
  const channels = Array.from({ length: 4 }, () => new Float32Array(input.frames))
  for (const ch of channels) {
    ch.fill(0.8, 93997, 94000)
    ch.fill(0.6, 22000, 22003)
  }
  assert.equal(plan.settings.from, 9744)
  assert.equal(plan.settings.to, 106256)
  assert.deepEqual(plan.settings.selection, { start: 93997 - 9744, end: 94000 - 9744 })
  const tags = sourceTags(input)
  assert.equal(tags.umid, undefined)
  assert.equal(tags.validBits, undefined)
  const dry = { rate: RATE, channels }
  const outputs = []
  for (const removed of [false, true]) {
    const printed = await printRepair(dry, { ...plan.settings, removed }, {}, tags)
    const layout = await inspectPcm(printed.blob)
    assert.equal(printed.stats.changed, 3)
    assert.equal(printed.stats.clicks, 1)
    const meta = layout.metadata
    assert.equal(meta.channelMask, '0x33')
    assert.equal(meta.validBits, '32')
    assert.equal(meta.timeReference, String(2 ** 32 + 13 + 9744))
    for (const field of [
      'description',
      'originator',
      'originatorReference',
      'originationDate',
      'originationTime',
      'title',
      'artist',
      'album',
      'track',
    ])
      assert.equal(meta[field], input.metadata![field])
    assert.deepEqual(JSON.parse(meta.cues), [
      { frame: 0, name: 'Cross in', end: 2256 },
      { frame: 84255, name: 'Pulse' },
      { frame: 93256, name: 'Cross out', end: 96512 },
    ])
    const asset = { ...input, frames: layout.frames, metadata: meta }
    checkPrintedTags(asset, printed.receipt)
    const finalClip = { ...clip, offset: plan.offset }
    assert.deepEqual(
      clipMarkers(clip, input).map(({ id: _id, ...m }) => m),
      clipMarkers(finalClip, asset).map(({ id: _id, ...m }) => m),
    )
    assert.equal(
      broadcastFrame({ ...clip, reverse: false }, input),
      broadcastFrame({ ...finalClip, reverse: false }, asset),
    )
    outputs.push(new Float32Array(await printed.blob.slice(layout.offset).arrayBuffer()))
  }
  const [fixed, removed] = outputs
  for (let i = 0; i < fixed.length; i++) {
    const frame: number = plan.settings.from + Math.floor(i / 4),
      ch: number = i % 4
    if (ch === 2 && frame >= 93997 && frame < 94000) assert.equal(fixed[i], 0)
    else assert.equal(fixed[i], channels[ch][frame])
    assert.equal(fixed[i] + removed[i], channels[ch][frame])
  }
})

test('unsupported WAVE fields are omitted explicitly and a safe empty speaker layout remains distinct', () => {
  const bad = printMetadata(
    { timeReference: '18446744073709551615', channelMask: '0x3f', cues: 'not valid' },
    RATE,
    4,
    1024,
    2048,
  )
  assert.equal(bad.fields.timeReference, undefined)
  assert.equal(bad.fields.channelMask, undefined)
  assert.equal(bad.fields.cues, undefined)
  assert.equal(bad.receipt.warnings.length, 2)
  const safe = printMetadata(
    { timeReference: '0', channelMask: '0x0', originationDate: '2023-02-29' },
    RATE,
    2,
    111,
    500,
  )
  assert.equal(safe.fields.channelMask, 0)
  assert.equal(safe.fields.timeReference, 111)
  assert.equal(safe.fields.broadcast?.originationDate, '')
})
