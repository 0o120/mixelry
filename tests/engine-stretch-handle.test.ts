import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { processStretch } from '../src/engine/stretch-core'
import { copyStretchWindow, fileInput, printTogether, StretchBlob } from '../src/engine/stretch-file'
import { recordingWave, inspectPcm, decodePcm } from '../src/media/pcm'
import { readWindow, streamSource } from '../src/media/stream'
import type { PCM } from '../src/model'

const raw = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
const rate = 48000
function fixture(n: number): PCM {
  let seed = 31812
  const noise = Float32Array.from({ length: n }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 0.49 * (seed / 2147483648 - 1)
  })
  const a = Float32Array.from({ length: n }, (_, i) => 1.3 * Math.sin(0.41 + (i * 2 * Math.PI * 997) / rate))
  const b = Float32Array.from({ length: n }, (_, i) => 0.71 * Math.cos(0.23 + (i * 4 * Math.PI) / n))
  const c = Float32Array.from({ length: n }, (_, i) => 0.75 * Math.sin(0.4 + (i * 2 * Math.PI * 440) / rate))
  const d = Float32Array.from(
    { length: n },
    (_, i) => 0.16 * Math.sin(i * 0.35) + 0.7 * noise[(i + n - 1) % n],
  )
  return {
    rate,
    channels: [a, b, noise, c, d, a.map((x) => -x), new Float32Array(n).fill(0.25), new Float32Array(n)],
  }
}
function metrics(x: Float32Array) {
  let low = Infinity,
    high = -Infinity,
    power = 0,
    step = 0,
    sum = 0
  for (let i = 0; i < x.length; i++) {
    low = Math.min(low, x[i])
    high = Math.max(high, x[i])
    if (i) step = Math.max(step, Math.abs(x[i] - x[i - 1]))
    power += x[i] ** 2
    sum += x[i]
  }
  return { low, high, step, rms: Math.sqrt(power / x.length), mean: sum / x.length }
}
test('uniform neutral extension preserves the complete channel range, endpoints, level and offset for small native slices', (t) => {
  const exhaustive = process.env.MIXELRY_HANDLE_SWEEP === '1'
  const sizes = exhaustive
    ? Array.from({ length: 2047 }, (_, i) => i + 2)
    : [2, 3, 4, 7, 8, 11, 16, 31, 32, 47, 64, 95, 128, 144, 145, 192, 256, 384, 512, 767, 1024, 1536, 2048]
  let cases = 0,
    maxBias = 0,
    minLevel = Infinity,
    maxLevel = 0,
    maxPeak = 0,
    ordinaryMin = Infinity,
    noiseMin = Infinity
  let lowest: { n: number; length: number; c: number } | undefined
  for (const n of sizes) {
    const pcm = fixture(n),
      original = pcm.channels.map((plane) => plane.slice())
    const ratios = exhaustive
      ? [[1 / 16, 0.25, 0.5, 0.75][n % 4], [1.125, 1.5, 2, 4, 16][n % 5]]
      : [1 / 16, 0.25, 0.5, 0.75, 1.125, 1.5, 2, 4, 16]
    for (const ratio of ratios) {
      cases++
      const length = Math.max(2, Math.ceil(n * ratio))
      const result = processStretch(raw, pcm, { length, semitones: 0 })
      for (let c = 0; c < pcm.channels.length; c++) {
        const input = pcm.channels[c],
          output = result.channels[c]
        const a = metrics(input),
          b = metrics(output)
        const msg = JSON.stringify({ n, length, c, a, b })
        assert.equal(output.length, length)
        assert.ok(input[0] === output[0] && input[n - 1] === output[length - 1], msg)
        assert.ok(b.low >= a.low && b.high <= a.high, msg)
        if (a.rms)
          maxPeak = Math.max(
            maxPeak,
            Math.max(Math.abs(b.low), Math.abs(b.high)) / Math.max(Math.abs(a.low), Math.abs(a.high)),
          )
        if (a.high === a.low)
          assert.ok(
            output.every((x) => x === a.low),
            msg,
          )
        if (n >= 32 && length >= 32) {
          assert.ok(input[1] === output[1] && input[n - 2] === output[length - 2], msg)
          maxBias = Math.max(maxBias, Math.abs(b.mean - a.mean))
          if (a.rms) {
            if (b.rms / a.rms < minLevel) lowest = { n, length, c }
            minLevel = Math.min(minLevel, b.rms / a.rms)
            maxLevel = Math.max(maxLevel, b.rms / a.rms)
            if (ratio >= 0.5 && ratio <= 2) ordinaryMin = Math.min(ordinaryMin, b.rms / a.rms)
            if (c === 2) noiseMin = Math.min(noiseMin, b.rms / a.rms)
          }
          assert.ok(Math.abs(b.mean - a.mean) < 0.000001, msg)
          if (a.rms) assert.ok(b.rms / a.rms > 0.35 && b.rms / a.rms < 1.1, msg)
          assert.ok(b.step <= Math.max(a.step * 1.125, (4 * (a.high - a.low)) / (length - 1)) + 1e-6, msg)
        }
      }
      assert.ok(result.channels[0].every((v, i) => v === -result.channels[5][i]))
    }
    assert.deepEqual(original, pcm.channels)
  }
  if (exhaustive)
    t.diagnostic(
      JSON.stringify({ cases, maxBias, minLevel, maxLevel, maxPeak, ordinaryMin, noiseMin, lowest }),
    )
})

test('a two-frame destination contains only its edges, and a three-frame bipolar fragment retains energy', () => {
  const channels = [Float32Array.of(0, 1, 0, -1, 0), Float32Array.of(0, -1, 0, 1, 0)]
  const [a] = processStretch(raw, { rate, channels }, { length: 2, semitones: 0 }).channels
  assert.deepEqual(a, Float32Array.of(0, 0))
  const [b, c] = processStretch(raw, { rate, channels }, { length: 3, semitones: 0 }).channels
  assert.ok(Math.abs(b[1]) === 1 && b[1] === -c[1])
  assert.equal(b[0], 0)
  assert.equal(b[2], 0)
  const x = Float32Array.of(-1.125)
  const [repeat] = processStretch(raw, { rate, channels: [x] }, { length: 16, semitones: 0 }).channels
  assert.ok(repeat.every((v) => v === x[0]))
})

test('linked resident and streamed handles with different offsets match one ordinary eight-channel print', async () => {
  for (const [n, length] of [
    [2, 15],
    [31, 129],
    [127, 128],
    [1024, 64],
    [2048, 32768],
    [32768, 2048],
  ]) {
    const source = fixture(n)
    const options = { length, semitones: 0 }
    const expected = processStretch(raw, source, options).channels
    const takes: PCM[] = []
    const spans = [
      [0, 1],
      [1, 3],
      [3, 8],
    ]
    const offsets = [7, 9, 35]
    for (let i = 0; i < spans.length; i++) {
      const [a, b] = spans[i]
      const channels = source.channels.slice(a, b).map((plane) => {
        const data = new Float32Array(n + 80).fill(3)
        data.set(plane, offsets[i])
        return data
      })
      const pcm = { rate, channels }
      if (i === 0) takes.push(pcm)
      else {
        const file = recordingWave(pcm)
        const stream = await streamSource('group' + i, file, await inspectPcm(file))
        for (const plane of stream.channels) plane.fill(NaN)
        takes.push(stream)
      }
    }
    const files = takes.map(() => new StretchBlob())
    const sizes = await printTogether(
      raw,
      takes.map((pcm, i) => fileInput(pcm, offsets[i], offsets[i] + n, options)),
      takes.map((pcm, i) => async (a, b, reuse) => {
        assert.ok(a >= offsets[i] && b <= offsets[i] + n)
        return pcm.stream ? readWindow(pcm.stream, a, b, reuse) : copyStretchWindow(pcm, a, b, reuse)
      }),
      files.map((file) => async (page) => {
        file.append(page)
        return page.buffer
      }),
    )
    for (let i = 0; i < files.length; i++) {
      const decoded = (await decodePcm(await files[i].finish(sizes[i]))).pcm
      const [a, b] = spans[i]
      assert.deepEqual(decoded.channels, expected.slice(a, b))
    }
  }
})

test('complete periodic handles keep their native pitch while correlated short attacks retain mic timing', () => {
  const n = 2048
  const hz = [220, 440, 997]
  const channels = hz.map((f) =>
    Float32Array.from({ length: n }, (_, i) => 0.75 * Math.sin(0.4 + (i * 2 * Math.PI * f) / rate)),
  )
  for (const length of [1024, 2571, 8192, 32768]) {
    const output = processStretch(raw, { rate, channels }, { length, semitones: 0 }).channels
    for (let c = 0; c < hz.length; c++) {
      const x = output[c]
      let first = 0,
        last = 0,
        count = 0
      for (let i = 140; i < length - 140; i++)
        if (x[i - 1] <= 0 && x[i] > 0) {
          last = i - x[i] / (x[i] - x[i - 1])
          if (!count++) first = last
        }
      const cents = 1200 * Math.log2(((count - 1) * rate) / (last - first) / hz[c])
      assert.ok(Math.abs(cents) < 1, JSON.stringify({ length, hz: hz[c], cents }))
    }
  }
  const a = new Float32Array(n),
    b = new Float32Array(n)
  a[1024] = 0.875
  b[1037] = -0.625
  for (const length of [128, 1023, 4096, 32768]) {
    const [x, y] = processStretch(raw, { rate, channels: [a, b] }, { length, semitones: 0 }).channels
    const peak = x.indexOf(0.875)
    assert.ok(Math.abs(peak - length / 2) <= 9)
    assert.equal(y.indexOf(-0.625) - peak, 13)
    assert.equal(x.filter((v) => v !== 0).length, 1)
    assert.equal(y.filter((v) => v !== 0).length, 1)
  }
})

test('sustained handles preserve native pitch and join slopes from 8 to 192 kHz', () => {
  for (const native of [8000, 16000, 22050, 44100, 48000, 88200, 96000, 192000]) {
    const hz = 997,
      n = 2048
    const x = Float32Array.from(
      { length: n },
      (_, i) => 0.8 * Math.sin(0.4 + (i * 2 * Math.PI * hz) / native),
    )
    const [y] = processStretch(raw, { rate: native, channels: [x] }, { length: 3072, semitones: 0 }).channels
    assert.deepEqual(y.subarray(0, 2), x.subarray(0, 2))
    assert.deepEqual(y.subarray(-2), x.subarray(-2))
    let count = 0,
      first = 0,
      last = 0
    for (let i = 350; i < y.length - 350; i++)
      if (y[i - 1] <= 0 && y[i] > 0) {
        last = i - y[i] / (y[i] - y[i - 1])
        if (!count++) first = last
      }
    const cents = 1200 * Math.log2(((count - 1) * native) / (last - first) / hz)
    assert.ok(Math.abs(cents) < 3, JSON.stringify({ native, cents }))
  }
})
