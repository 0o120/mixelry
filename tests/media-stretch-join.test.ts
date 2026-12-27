import { strict as assert } from 'node:assert'
import test from 'node:test'
import { decodePcm, inspectPcm, packPcm, recordingWave, waveHeader } from '../src/media/pcm'
import { assembleStretchWav } from '../src/media/stretch-join'

function take(seed: number, channels = 2, rate = 48000, channelMask?: number) {
  const frames = 79 + seed
  const samples = Float32Array.from(
    { length: frames * channels },
    (_, i) => (((i * 104729 + seed * 8191) % 2097151) - 1048576) / 524288,
  )
  // Preserve headroom, signed zero and the smallest positive Float32.
  samples[7 * channels] = -0
  samples[9 * channels] = 2 ** -149
  samples[11 * channels] = -1.8125
  const header = waveHeader({
    rate,
    channels,
    channelMask,
    frames,
    bits: 32,
    ...(seed === 2 ? { title: 'Old take', timeReference: 88123, cues: [{ name: 'Test', frame: 13 }] } : {}),
  })
  const payload = packPcm(samples, true)
  return { blob: new Blob([header, payload]), header, payload, samples, frames, channels, rate }
}

test('the preserved stretch stays byte-identical through two independent handle joins', async () => {
  for (const channels of [1, 2, 3, 6, 8]) {
    const prefix = take(1, channels, 96000)
    const original = take(2, channels, 96000)
    const suffix = take(3, channels, 96000)
    const before = { blob: prefix.blob, start: 5, end: 18 }
    const middle = { blob: original.blob, start: 6, end: original.frames - 4 }
    const after = { blob: suffix.blob, start: 0, end: 23 }
    const ranges = [before, middle, after]
    const progress: number[] = []
    const joined = await assembleStretchWav(ranges, { progress: (x) => progress.push(x) })
    assert.equal(joined.type, 'audio/wav')
    assert.equal(progress.at(-1), 1)
    assert.ok(progress.every((x, i) => x > 0 && x <= 1 && (!i || x >= progress[i - 1])))
    const total = ranges.reduce((n, r) => n + r.end - r.start, 0)
    const expectedHeader = waveHeader({ rate: 96000, channels, frames: total, bits: 32 })
    const expectedPayload = [prefix, original, suffix].map(({ payload }, i) =>
      payload.slice(ranges[i].start * channels * 4, ranges[i].end * channels * 4),
    )
    assert.deepEqual(
      await joined.arrayBuffer(),
      await new Blob([expectedHeader, ...expectedPayload]).arrayBuffer(),
    )
    const layout = await inspectPcm(joined)
    assert.equal(layout.frames, total)
    assert.equal(layout.rate, 96000)
    assert.equal(layout.channels, channels)
    assert.equal(layout.float, true)
    assert.equal(layout.bits, 32)
    const { pcm } = await decodePcm(joined)
    for (let c = 0; c < channels; c++) {
      const expected = [prefix, original, suffix].flatMap(({ samples }, i) =>
        Array.from(
          { length: ranges[i].end - ranges[i].start },
          (_, j) => samples[(j + ranges[i].start) * channels + c],
        ),
      )
      assert.deepEqual(pcm.channels[c], Float32Array.from(expected))
    }
    const prior = await assembleStretchWav([middle, after])
    const twice = await assembleStretchWav([before, { blob: prior, start: 0, end: total - 13 }])
    assert.deepEqual(await twice.arrayBuffer(), await joined.arrayBuffer())
    // Re-trimming the extension must recover every original byte inside the selected region.
    const cut = await assembleStretchWav([{ blob: twice, start: 13, end: 13 + middle.end - middle.start }])
    const trimmed = await inspectPcm(cut)
    assert.deepEqual(new Uint8Array(await cut.slice(trimmed.offset).arrayBuffer()), expectedPayload[1])
  }
})

test('matching extensible speaker layouts survive unspecified handles and conflicting masks fail', async () => {
  const part = (mask?: number) => ({ blob: take(1, 4, 48000, mask).blob, start: 0, end: 1 })
  const joined = await assembleStretchWav([part(), part(0x33), part(0x33)])
  const layout = await inspectPcm(joined)
  assert.equal(layout.metadata.channelMask, '0x33')
  assert.equal(layout.frames, 3)
  await assert.rejects(assembleStretchWav([part(0x33), part(0x0f)]), /speaker layouts/)
})

test('reject empty, fractional, missing, truncated and incompatible source regions without padding', async () => {
  const { blob, frames } = take(1)
  const part = { blob, start: 0, end: frames }
  await assert.rejects(assembleStretchWav([]), /one to three/)
  await assert.rejects(assembleStretchWav([part, part, part, part]), /one to three/)
  for (const [start, end] of [
    [-1, 5],
    [1.1, 3],
    [5, 5],
    [6, 5],
    [3, 4.1],
    [NaN, 6],
    [0, Infinity],
    [0, frames + 1],
    [0, Number.MAX_SAFE_INTEGER + 1],
  ]) {
    await assert.rejects(assembleStretchWav([{ blob, start, end }]), /stretch range/i)
  }
  for (const mismatch of [take(1, 1).blob, take(1, 2, 44100).blob]) {
    await assert.rejects(assembleStretchWav([part, { ...part, blob: mismatch }]), /same sample rate/)
  }
  const pcm16 = new Blob(
    [waveHeader({ rate: 48000, channels: 2, bits: 16, frames }), new Uint8Array(frames * 4)],
    { type: 'audio/wav' },
  )
  for (const wrong of [pcm16, take(1, 9).blob]) {
    await assert.rejects(assembleStretchWav([{ ...part, blob: wrong }]), /Float32/)
  }
  await assert.rejects(assembleStretchWav([{ ...part, blob: blob.slice(0, -1) }]), /truncated/i)
  await assert.rejects(assembleStretchWav([{ ...part, blob: new Blob([new Uint8Array(32)]) }]), /container/i)
})

/** A header-only virtual source. Never allocate a multigigabyte file or
 * pass offsets beyond 32 bits to the native Node Blob implementation. */
class SparseWave extends Blob {
  reads = 0
  constructor(
    private readonly header: Blob,
    private readonly sourceBytes: number,
    private readonly range: readonly [number, number],
    private readonly selected: Blob,
  ) {
    super([])
  }
  override get size() {
    return this.sourceBytes
  }
  override slice(start = 0, end = this.size) {
    if (end <= this.header.size) return this.header.slice(start, end)
    assert.deepEqual([start, end], this.range)
    this.reads++
    return this.selected
  }
  override async arrayBuffer(): Promise<ArrayBuffer> {
    throw Error('Unexpected full source read')
  }
}

test('RF64 addressing uses 64-bit native frame counts and requests only the selected bytes', async () => {
  const channels = 8,
    stride = channels * 4
  const frames = 2 ** 32 + 107,
    start = frames - 3
  const bytes = waveHeader({ rate: 88200, channels, frames, bits: 32 })
  const header = new Blob([bytes])
  const end = header.size + frames * stride
  const expected = packPcm(
    Float32Array.from({ length: channels * 3 }, (_, i) => i / 16 - 1),
    true,
  )
  const span = [end - 3 * stride, end] as const
  class SliceOnly extends Blob {
    override async arrayBuffer(): Promise<ArrayBuffer> {
      throw Error('Do not materialize an existing audio region.')
    }
  }
  const original = new SparseWave(header, end, span, new SliceOnly([expected]))
  const result = await assembleStretchWav([{ blob: original, start, end: frames }])
  const layout = await inspectPcm(result)
  assert.equal(original.reads, 1)
  assert.equal(layout.codec, 'WAV float')
  assert.equal(layout.frames, 3)
  assert.equal(layout.channels, 8)
  assert.equal(layout.rate, 88200)
  assert.deepEqual(new Uint8Array(await result.slice(layout.offset).arrayBuffer()), expected)
  const incomplete = new SparseWave(header, end, span, new Blob([expected.slice(0, -1)]))
  await assert.rejects(
    assembleStretchWav([{ blob: incomplete, start, end: frames }]),
    /Incomplete stretch range/,
  )
  const invalid = bytes.slice()
  new DataView(invalid.buffer).setBigUint64(36, BigInt(frames - 1), true)
  const mismatch = new SparseWave(new Blob([invalid]), end, span, new Blob([expected]))
  await assert.rejects(assembleStretchWav([{ blob: mismatch, start, end: frames }]), /frame count/)
  assert.equal(mismatch.reads, 0)
})

test('joining a single native frame from each real Float32 recording keeps every channel', async () => {
  const blocks = [1, 2, 3].map((seed) =>
    Array.from({ length: 8 }, (_, c) => Float32Array.of(-0, seed + c / 16, -seed)),
  )
  const parts = blocks.map((channels) => ({
    blob: recordingWave({ rate: 44100, channels }),
    start: 1,
    end: 2,
  }))
  const { pcm } = await decodePcm(await assembleStretchWav(parts))
  assert.equal(pcm.rate, 44100)
  assert.equal(pcm.channels.length, 8)
  for (let c = 0; c < 8; c++)
    assert.deepEqual(
      pcm.channels[c],
      Float32Array.from(blocks, (b) => b[c][1]),
    )
})

test('a queued edit cannot change the selected range and cancellation stops before subsequent slices', async () => {
  const { blob } = take(1)
  const part = { blob, start: 0, end: 7 }
  const pending = assembleStretchWav([part])
  part.end = 1
  assert.equal((await inspectPcm(await pending)).frames, 7)
  await assert.rejects(assembleStretchWav([part], { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const controller = new AbortController()
  let progress = 0
  await assert.rejects(
    assembleStretchWav([part, part, part], {
      signal: controller.signal,
      progress: (x) => {
        progress = x
        controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.ok(progress > 0 && progress < 1)
  const final = new AbortController()
  await assert.rejects(
    assembleStretchWav([part], {
      signal: final.signal,
      progress: (x) => {
        if (x === 1) final.abort()
      },
    }),
    { name: 'AbortError' },
  )
})
