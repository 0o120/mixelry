import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Job, PCM } from '../src/model'
import { checkStretch, processStretch, type StretchOptions } from '../src/engine/stretch-core'
import {
  copyStretchWindow,
  fileInput,
  printStretch,
  STRETCH_PAGE_BYTES,
  StretchBlob,
} from '../src/engine/stretch-file'
import { inspectPcm, recordingWave, decodePcm } from '../src/media/pcm'
import { readWindow, streamSource } from '../src/media/stream'
import { BlobOutput, encoding, Quantizer, startEncoder } from '../src/media/encode'
import { decodeFlac } from '../src/media/flac'

const raw = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
function probe(frames: number, channels: number, rate = 48000): PCM {
  return {
    rate,
    channels: Array.from({ length: channels }, (_, c) =>
      Float32Array.from(
        { length: frames },
        (_, i) =>
          Math.sin((i * 2 * Math.PI * (397 + c * 221)) / rate) * (0.12 + c * 0.03) +
          ((i + c * 13) % 4139 ? 0 : 0.51),
      ),
    ),
  }
}
async function paged(source: PCM) {
  const file = recordingWave(source)
  const stream = await streamSource('probe', file, await inspectPcm(file))
  for (const channel of stream.channels) channel.fill(NaN)
  return stream
}
async function bounce(pcm: PCM, start: number, end: number, options: StretchOptions, job: Job = {}) {
  const input = fileInput(pcm, start, end, options)
  const output = new StretchBlob()
  let maxInput = 0,
    maxOutput = 0,
    reads = 0,
    writes = 0,
    last = 0,
    pending = false
  const size = await printStretch(
    raw,
    input,
    async (a, b, reuse) => {
      assert.ok(a >= start && b > a && b <= end)
      reads++
      maxInput = Math.max(maxInput, (b - a) * input.channels * 4)
      return pcm.stream ? readWindow(pcm.stream, a, b, reuse) : copyStretchWindow(pcm, a, b, reuse)
    },
    async (bytes) => {
      assert.equal(pending, false)
      pending = true
      writes++
      maxOutput = Math.max(maxOutput, bytes.length)
      const copy = structuredClone(bytes, { transfer: [bytes.buffer] })
      output.append(copy)
      await Promise.resolve()
      pending = false
      copy.fill(0)
      return copy.buffer
    },
    {
      signal: job.signal,
      progress: (f) => {
        assert.ok(f >= last && f <= 1)
        last = f
        job.progress?.(f)
      },
    },
  )
  assert.equal(last, 1)
  assert.ok(maxInput <= STRETCH_PAGE_BYTES && maxOutput <= STRETCH_PAGE_BYTES)
  const blob = await output.finish(size)
  assert.equal(blob.type, 'audio/wav')
  const layout = await inspectPcm(blob)
  assert.equal(layout.frames, options.length)
  assert.equal(layout.channels, input.channels)
  assert.equal(layout.rate, input.rate)
  assert.equal(layout.bits, 32)
  assert.equal(layout.float, true)
  return { blob, reads, writes, layout, maxInput, maxOutput }
}
function reference(pcm: PCM, start: number, end: number, options: StretchOptions) {
  return processStretch(
    raw,
    { rate: pcm.rate, channels: pcm.channels.map((c) => c.subarray(start, end)) },
    options,
  )
}
async function compare(blob: Blob, expected: PCM) {
  const audio = (await decodePcm(blob)).pcm
  assert.equal(audio.rate, expected.rate)
  assert.equal(audio.channels.length, expected.channels.length)
  let error = 0
  for (let c = 0; c < audio.channels.length; c++) {
    const a = audio.channels[c],
      b = expected.channels[c]
    assert.equal(a.length, b.length)
    for (let i = 0; i < a.length; i++) error = Math.max(error, Math.abs(a[i] - b[i]))
  }
  assert.equal(error, 0)
}

test('resident and streamed slices match one continuous transform across input, output, pitch and anchor boundaries', async () => {
  const audio = probe(220017, 2, 44100),
    start = 151,
    end = 218137
  const stream = await paged(audio)
  const options = {
    length: 284185,
    semitones: -2,
    formant: 0,
    fundamentalHz: 397,
    pitch: [
      { frame: 0, semitones: -3 },
      { frame: 91313, semitones: 2 },
      { frame: 218525, semitones: 0 },
    ],
    anchors: [
      { frame: 84307, source: 73400 },
      { frame: 155200, source: 131071.375 },
    ],
  }
  const expected = reference(audio, start, end, options)
  for (const source of [audio, stream]) {
    const r = await bounce(source, start, end, options)
    assert.ok(r.reads >= 2 && r.writes >= 3)
    await compare(r.blob, expected)
  }
  assert.equal(audio.channels[0].length, 220017)
  assert.ok(Number.isNaN(stream.channels[0][0]))
})

test('a late stereo divergence prevents accidental channel linking and exact signs survive page changes', async () => {
  const n = 270015,
    options = { length: 141214, semitones: 0, quality: 'draft' as const }
  for (const sign of [-1, 1, 0]) {
    const audio = probe(n, 2)
    const [a, b] = audio.channels
    for (let i = 0; i < n; i++) b[i] = a[i] * (sign || 1)
    if (!sign) b.fill(0, n - 4300)
    const result = await bounce(await paged(audio), 0, n, options)
    const expected = reference(audio, 0, n, options)
    await compare(result.blob, expected)
    if (sign) assert.ok(expected.channels[0].every((v, i) => sign * v === expected.channels[1][i]))
    else assert.ok(expected.channels[0].some((v, i) => Math.abs(v - expected.channels[1][i]) > 0.001))
  }
})

test('indexed FLAC and big-endian AIFF slices use native data on both sides of a page boundary', async () => {
  const n = 149387,
    start = 103,
    end = n - 247
  const pcm = probe(n, 2)
  const [left, right] = pcm.channels
  const options = { length: 182938, semitones: 0 }
  for (const format of ['flac', 'aiff'] as const) {
    const spec = encoding({ format, bits: 24 }, pcm.rate, n, 0)
    const file = new BlobOutput()
    const codec = await startEncoder(spec, file.write)
    await codec.add(new Quantizer(spec).pack(left, right, n), 0)
    await codec.finish()
    const blob = file.file(format)
    const streamed =
      format === 'flac'
        ? (await decodeFlac(blob, {}, 4000)).pcm
        : await streamSource('source', blob, await inspectPcm(blob))
    assert.ok(streamed.stream)
    const resident = (format === 'flac' ? await decodeFlac(blob) : await decodePcm(blob)).pcm
    for (const c of streamed.channels) c.fill(NaN)
    const result = await bounce(streamed, start, end, options)
    assert.ok(result.reads >= 2)
    await compare(result.blob, reference(resident, start, end, options))
  }
})

test('an identity stretch retains exact native extrema and arbitrary eight-channel order through extensible float WAV', async () => {
  const n = 72115,
    audio = probe(n + 63, 8, 96000)
  for (let c = 0; c < 8; c++) {
    audio.channels[c][31] = 1.125 + c / 32
    audio.channels[c][30 + n] = -1.25 - c / 32
  }
  const options = { length: n, semitones: 0 }
  const { blob, writes } = await bounce(await paged(audio), 31, 31 + n, options)
  assert.equal(writes, 3)
  await compare(blob, reference(audio, 31, 31 + n, options))
})

test('multichannel pitch conversion and partial flush retain exact output length at both rate extremes', async () => {
  for (const rate of [8000, 48000, 192000]) {
    const audio = probe(39007, 8, rate)
    const options = { length: 51019, semitones: 4 }
    const { blob } = await bounce(audio, 17, 39000, options)
    await compare(blob, reference(audio, 17, 39000, options))
  }
})

test('cancellation before and after publication of a full page never detaches source data and a clean retry succeeds', async () => {
  const audio = probe(168239, 2)
  const options = { length: 218121, semitones: 0 }
  const early = new AbortController()
  early.abort()
  await assert.rejects(bounce(audio, 0, 168239, options, { signal: early.signal }), { name: 'AbortError' })
  const late = new AbortController()
  await assert.rejects(
    bounce(audio, 0, 168239, options, {
      signal: late.signal,
      progress: (p) => {
        if (p > 0.75) late.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(audio.channels[0].length, 168239)
  const { blob } = await bounce(audio, 0, 168239, options)
  await compare(blob, reference(audio, 0, 168239, options))
})

test('invalid bounds, dropped pages, non-finite PCM and short writes are rejected before a file is published', async () => {
  const pcm = probe(15000, 2)
  const options = { length: 10000, semitones: 0 }
  for (const [a, b] of [
    [-1, 4],
    [4, 3],
    [5, 5],
    [0.5, 33],
    [0, 15001],
  ]) {
    assert.throws(() => fileInput(pcm, a, b, options), RangeError)
  }
  const layout = fileInput(pcm, 0, 10000, options)
  await assert.rejects(
    printStretch(
      raw,
      layout,
      async () => [],
      async (page) => page.buffer,
    ),
    /Short stretch/,
  )
  await assert.rejects(
    printStretch(
      raw,
      layout,
      async (a, b) => copyStretchWindow(pcm, a, b),
      async () => new ArrayBuffer(0),
    ),
    /buffer/,
  )
  pcm.channels[1][239] = Infinity
  await assert.rejects(bounce(pcm, 0, 10000, options), /non-finite/)
  assert.throws(() => checkStretch(pcm, { length: 2 ** 28, semitones: 0 }), /256 MiB/)
})

test('the RF64 header is emitted before reading the second page of a multigigabyte stretch', async () => {
  const frames = 2 ** 29 + 3
  let reads = 0
  await assert.rejects(
    printStretch(
      raw,
      {
        frames,
        start: 0,
        rate: 48000,
        channels: 2,
        options: { length: frames, semitones: 0 },
      },
      async (start, end) => {
        reads++
        return [new Float32Array(end - start), new Float32Array(end - start)]
      },
      async (page) => {
        const view = new DataView(page.buffer)
        assert.equal(new TextDecoder().decode(page.subarray(0, 4)), 'RF64')
        assert.equal(view.getBigUint64(36, true), BigInt(frames))
        assert.equal(view.getBigUint64(28, true), BigInt(frames) * 8n)
        assert.equal(page.length, STRETCH_PAGE_BYTES - 4)
        throw new DOMException('Header verified', 'AbortError')
      },
    ),
    { name: 'AbortError' },
  )
  assert.equal(reads, 1)
})

test('neutral compression excludes no endpoint, including one-sample, short stereo and extreme durations', async () => {
  for (const n of [1, 2, 3, 11, 47, 512, 48000])
    for (const ratio of [1 / 16, 0.25, 0.5, 1.5, 2]) {
      const length = Math.max(1, Math.round(n * ratio))
      if (n / length > 16) continue
      const a = new Float32Array(n),
        b = new Float32Array(n)
      a[0] = 0.9375
      b[0] = -0.875
      if (n > 1) {
        a[n - 1] = -0.9375
        b[n - 1] = 0.625
      }
      const input = { rate: 48000, channels: [a, b] }
      const output = processStretch(raw, input, { length, semitones: 0 })
      for (let c = 0; c < 2; c++) {
        const x = output.channels[c]
        assert.equal(x[0], input.channels[c][0])
        if (length > 1) assert.equal(x[length - 1], input.channels[c][n - 1])
        assert.ok(x.every((y) => Number.isFinite(y) && Math.abs(y) < 3))
      }
    }
  const audio = probe(173123, 2)
  const options = { length: 22117, semitones: 0, anchors: [{ source: 90123, frame: 10213 }] }
  const { blob } = await bounce(await paged(audio), 53, 173085, options)
  await compare(blob, reference(audio, 53, 173085, options))
})

test('extreme compression keeps a centered impulse instead of skipping or displacing a whole analysis hop', () => {
  const x = new Float32Array(48000)
  x[24000] = 1
  for (const factor of [2, 4, 8, 16]) {
    const length = x.length / factor
    const out = processStretch(raw, { rate: 48000, channels: [x] }, { length, semitones: 0 }).channels[0]
    let peak = 0
    for (let i = 1; i < length; i++) if (Math.abs(out[i]) > Math.abs(out[peak])) peak = i
    assert.ok(Math.abs(out[peak]) > 0.05)
    assert.ok(Math.abs(peak - length / 2) <= 2)
  }
})

test('the two endpoint blends meet native waveform slopes and keep tiny monotone fragments smooth', () => {
  for (const n of [1, 2, 3, 7, 31, 64, 128])
    for (const factor of [0.5, 4, 16]) {
      const channels = [
        new Float32Array(n).fill(0.75),
        Float32Array.from({ length: n }, (_, i) => 0.25 - (i * 0.5) / n),
      ]
      const length = Math.ceil(n * factor)
      const [a, b] = processStretch(raw, { rate: 48000, channels }, { length, semitones: 0 }).channels
      assert.ok(a.every((v) => v === 0.75))
      assert.ok(b.every((v, i) => i === 0 || v <= b[i - 1]))
      assert.equal(b[0], channels[1][0])
      if (length > 1) assert.equal(b[length - 1], channels[1][n - 1])
    }
  for (const rate of [44100, 48000])
    for (const quality of ['draft', 'studio'] as const)
      for (const factor of [1 / 16, 0.25, 0.5, 1.25, 2, 4]) {
        const n = rate + 17,
          length = Math.ceil(n * factor)
        const channels = [0.125, 1.75].map((p) =>
          Float32Array.from({ length: n }, (_, i) => 0.75 * Math.sin((2 * Math.PI * 300 * i) / rate + p)),
        )
        const out = processStretch(raw, { rate, channels }, { length, semitones: 0, quality }).channels
        for (let c = 0; c < 2; c++)
          for (const s of [1, -1]) {
            const p = s === 1 ? 0 : n - 1,
              q = s === 1 ? 0 : length - 1
            const slopeError = out[c][q + s] - out[c][q] - (channels[c][p + s] - channels[c][p])
            assert.ok(Math.abs(slopeError) < 0.0025)
            for (let i = 1; i <= Math.round(rate * 0.0015) + 3; i++) {
              assert.ok(Math.abs(out[c][q + i * s] - out[c][q + (i - 1) * s]) < 0.08)
            }
          }
      }
})
