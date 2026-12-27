import assert from 'node:assert/strict'
import test from 'node:test'
import { audioClip, newTrack, songTemplate, update } from '../src/domain'
import { inspectPcm, waveHeader } from '../src/media/pcm'
import type { MediaFile, PCM } from '../src/model'
import { addSources } from '../src/separation/project'
import { ELEMENTS, FFT_SIZE, HOP, type Predictor, selectModels, sourceShape } from '../src/separation/model'
import { convert, separatePCM, tiles } from '../src/separation/pipeline'
import { Transform } from '../src/separation/spectrum'

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected)
}

test('separation FFT agrees with direct complex sums and inverts without changing phase', () => {
  const fft = new Transform()
  const source = Float64Array.from(
    { length: FFT_SIZE },
    (_, i) => 0.3 * Math.sin(0.009 * i * i) + (i === 819 ? 0.5 : 0),
  )
  fft.real.set(source)
  fft.run(false)
  for (const k of [0, 1, 255, 512, 1023, 2047, 4095]) {
    let r = 0,
      q = 0
    for (let i = 0; i < FFT_SIZE; i++) {
      const phase = (2 * Math.PI * i * k) / FFT_SIZE
      r += source[i] * Math.cos(phase)
      q -= source[i] * Math.sin(phase)
    }
    near(fft.real[k], r, 1e-9)
    near(fft.imag[k], q, 1e-9)
  }
  fft.run(true)
  for (let i = 0; i < FFT_SIZE; i++) {
    near(fft.real[i], source[i], 2e-12)
    near(fft.imag[i], 0, 2e-12)
  }
})

test('absolute sample windows cover every frame once at all supported rates up to four hours', () => {
  for (const rate of [8000, 32000, 44100, 48000, 88200, 96000, 192000]) {
    const edge = Math.ceil((509 * HOP * rate) / 44100)
    for (const frames of [1, 1003, edge - 1, edge, edge + 1, rate * 14400 + 137]) {
      let written = 0
      for (const tile of tiles(frames, rate)) {
        assert.equal(tile.start, written)
        assert.ok(tile.writeEnd > tile.start && tile.writeEnd <= tile.end)
        assert.ok(tile.first <= tile.start && tile.last >= tile.end && tile.last <= frames)
        assert.ok(tile.count >= 4 && tile.count <= 512)
        assert.ok(tile.last - tile.first <= (527360 * rate) / 44100 + 514)
        written = tile.writeEnd
      }
      assert.equal(written, frames)
    }
  }
})

test('resampling keeps a common absolute phase across boundaries and rejects material above Nyquist', () => {
  const signal = Float32Array.from({ length: 96000 }, (_, i) => Math.sin((2 * Math.PI * i * 1900) / 96000))
  const step = 96000 / 44100
  const once = convert(signal, 0, 0, 44100, step)
  const boundary = 21013
  const inputStart = Math.floor(boundary * step) - 256
  const split = convert(signal.subarray(inputStart), inputStart, boundary, 44100 - boundary, step)
  assert.deepEqual(split, once.subarray(boundary))
  let error = 0
  for (let i = 400; i < 43700; i++)
    error = Math.max(error, Math.abs(once[i] - Math.sin((2 * Math.PI * i * 1900) / 44100)))
  assert.ok(error < 2e-6, 'Unexpected passband error ' + error)
  const above = Float32Array.from(signal, (_, i) => Math.sin((2 * Math.PI * i * 28500) / 96000))
  let leak = 0
  for (const sample of convert(above, 0, 400, 43000, step)) leak = Math.max(leak, Math.abs(sample))
  assert.ok(leak < 2e-5, 'Unexpected alias leakage ' + leak)
})

const testMask =
  (voice: number, background: number): Predictor =>
  async () => ({
    vocals: new Float32Array(ELEMENTS).fill(voice),
    accompaniment: new Float32Array(ELEMENTS).fill(background),
  })

test('mask synthesis assigns unmodeled high frequencies to the residual and reconstructs mixed channels', async () => {
  const rate = 44100
  const n = rate + 37
  const tone = (i: number) => 0.2 * Math.sin((2 * Math.PI * 1000 * i) / rate)
  const above = (i: number) => 0.1 * Math.cos((2 * Math.PI * 17500 * i) / rate)
  const left = Float32Array.from({ length: n }, (_, i) => tone(i) + above(i))
  const right = Float32Array.from({ length: n }, (_, i) => -tone(i) * 0.75)
  const result = await separatePCM({ rate, channels: [left, right] }, testMask(1, 1))
  const vocals = new DataView(await result.vocals.arrayBuffer())
  const rest = new DataView(await result.accompaniment.arrayBuffer())
  assert.equal(vocals.byteLength, 56 + 8 * n)
  for (let i = 0; i < n; i++) {
    const offset = 56 + i * 8
    const v = vocals.getFloat32(offset, true)
    const b = rest.getFloat32(offset, true)
    near(v + b, left[i], 5e-8)
    if (i < FFT_SIZE || i > n - FFT_SIZE) continue
    near(v, tone(i) / 2, 2e-6)
    near(b, tone(i) / 2 + above(i), 2e-6)
    near(vocals.getFloat32(offset + 4, true), -tone(i) * 0.375, 2e-6)
  }
  assert.ok(result.metrics.reconstructionPeak < 5e-8)
})

test('overlapping predictions use complementary fades without a level seam', async () => {
  const frames = HOP * 531
  const channel = new Float32Array(frames).fill(0.25)
  let iteration = 0
  const result = await separatePCM({ rate: 44100, channels: [channel] }, (input) =>
    (iteration++ ? testMask(0, 1) : testMask(1, 0))(input),
  )
  assert.equal(result.windows, 2)
  const voice = new DataView(await result.vocals.arrayBuffer())
  const at = (frame: number) => voice.getFloat32(56 + frame * 4, true)
  near(at(384 * HOP), 0.25, 2e-7)
  near(at(509 * HOP), 0, 2e-7)
  near(at(((384 + 509) * HOP) / 2), 0.125, 3e-6)
  let delta = 0
  for (let i = 384 * HOP - 5; i < 509 * HOP + 5; i++) delta = Math.max(delta, Math.abs(at(i) - at(i + 1)))
  assert.ok(delta < 4e-6, 'Window boundary step ' + delta)
})

test('streamed sources use the original rather than preview samples', async () => {
  const frames = 50001,
    rate = 48000
  const mono = Float32Array.from(
    { length: frames },
    (_, i) => Math.sin((2 * Math.PI * 1234 * i) / rate) * 0.125,
  )
  const file = new Blob([waveHeader({ rate, frames, channels: 1, bits: 32 }), mono])
  const pcm: PCM = {
    rate,
    channels: [new Float32Array([NaN])],
    stream: {
      id: 'synthetic',
      frames,
      channels: 1,
      blockSize: 16384,
      blob: file,
      layout: await inspectPcm(file),
      previewStride: 256,
    },
  }
  const expected = await separatePCM({ rate, channels: [mono] }, testMask(1, 0))
  const actual = await separatePCM(pcm, testMask(1, 0))
  assert.deepEqual(await actual.vocals.arrayBuffer(), await expected.vocals.arrayBuffer())
  assert.deepEqual(await actual.accompaniment.arrayBuffer(), await expected.accompaniment.arrayBuffer())
})

test('invalid input, malformed prediction and cancellation cannot produce estimated files', async () => {
  assert.throws(() => selectModels([new Blob(['bad'])]), /FP32/)
  assert.throws(() => sourceShape({ rate: 48000, channels: [] }), /mono or stereo/)
  assert.throws(() => sourceShape({ rate: 0, channels: [new Float32Array(1)] }), /192 kHz/)
  const source = { rate: 44100, channels: [new Float32Array(1000)] }
  const controller = new AbortController()
  await assert.rejects(
    separatePCM(
      source,
      async (x) => {
        controller.abort()
        return testMask(1, 1)(x)
      },
      { signal: controller.signal },
    ),
    { name: 'AbortError' },
  )
  await assert.rejects(
    separatePCM(source, async () => ({
      vocals: new Float32Array(1),
      accompaniment: new Float32Array(2),
    })),
    /length/,
  )
  source.channels[0][20] = NaN
  await assert.rejects(separatePCM(source, testMask(0, 1)), /invalid levels/)
})

test('source insertion keeps edits and source timing, with new muted tracks and no shared take or video identity', () => {
  const make = (id: string): MediaFile => ({
    asset: { id, name: id + '.wav', channels: 1, rate: 44100, frames: 44100, size: 1, codec: 'fixture' },
    blob: new Blob([id]),
    pcm: { rate: 44100, channels: [new Float32Array(1)] },
  })
  const s = songTemplate('Source test')
  const t = newTrack('audio', 'Reference')
  const clip = audioClip(make('original').asset, 187)
  clip.offset = 29.4
  clip.speed = 0.7
  clip.length = 2400
  clip.reverse = true
  clip.gainDb = -3
  clip.fadeOut = 211
  clip.warp = [
    { frame: 0, source: 29.4 },
    { frame: 2400, source: 1911 },
  ]
  clip.group = 'linked'
  clip.take = { group: 'group', index: 2, rating: 4 }
  clip.automation = [{ param: 'gainDb', points: [{ frame: 0, value: -2, curve: 0.2 }] }]
  t.clips.push(clip)
  s.tracks.push(t)
  const next = update(s, (song) => {
    addSources(song, clip.id, [make('voice'), make('rest')])
  })
  assert.equal(s.tracks.length, 1)
  assert.equal(next.tracks.length, 3)
  assert.equal(next.tracks[0], t)
  for (const track of next.tracks.slice(1)) {
    const item = track.clips[0]
    if (item.kind !== 'audio') throw new Error('Expected source audio')
    assert.equal(track.muted, true)
    assert.equal(item.start, clip.start)
    assert.equal(item.length, clip.length)
    assert.equal(item.offset, clip.offset)
    assert.equal(item.speed, clip.speed)
    assert.equal(item.reverse, clip.reverse)
    assert.equal(item.fadeOut, clip.fadeOut)
    assert.equal(item.gainDb, clip.gainDb)
    assert.equal(item.group, undefined)
    assert.equal(item.take, undefined)
    assert.deepEqual(item.warp, clip.warp)
    assert.notEqual(item.warp, clip.warp)
    assert.deepEqual(item.automation?.[0].points, clip.automation[0].points)
  }
})
