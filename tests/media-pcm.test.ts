import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { decodeFile, encodeRecording } from '../src/media/decode'
import { decodeFlac } from '../src/media/flac'
import { readBlock, readWindow, streamSource, BLOCK_FRAMES } from '../src/media/stream'
import { inspectPcm, waveHeader, aiffHeader, packPcm } from '../src/media/pcm'
import { code, READ_SIZE } from '../src/media/common'
import { broadcastSample, sourceFields, validateBroadcast } from '../src/media/broadcast'
import { printedCues } from '../src/media/cues'
import { songTemplate } from '../src/domain'

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0

test('WAVE extensible preserves speaker mask and valid sample width, disregarding low padding bits', async () => {
  const frames = 5,
    channels = 4,
    stride = channels * 4,
    rate = 96000
  const raw = Buffer.alloc(68 + stride * frames)
  raw.write('RIFF')
  raw.writeUInt32LE(raw.length - 8, 4)
  raw.write('WAVEfmt ', 8)
  raw.writeUInt32LE(40, 16)
  raw.writeUInt16LE(0xfffe, 20)
  raw.writeUInt16LE(channels, 22)
  raw.writeUInt32LE(rate, 24)
  raw.writeUInt32LE(rate * stride, 28)
  raw.writeUInt16LE(stride, 32)
  raw.writeUInt16LE(32, 34)
  raw.writeUInt16LE(22, 36)
  raw.writeUInt16LE(24, 38)
  raw.writeUInt32LE(0x33, 40)
  raw.writeUInt32LE(1, 44)
  raw.set([0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 48)
  raw.write('data', 60)
  raw.writeUInt32LE(frames * stride, 64)
  const levels = [1, -1, 0x7fffff, -0x800000]
  for (let c = 0; c < channels; c++) raw.writeInt32LE((levels[c] << 8) | 0x7d, 68 + c * stride + c * 4)
  const { pcm, asset } = await decodeFile(new Blob([raw]), 'Native.wav')
  assert.equal(asset.bits, 24)
  assert.equal(asset.metadata?.validBits, '24')
  assert.equal(asset.metadata?.containerBits, '32')
  assert.equal(asset.metadata?.channelMask, '0x33')
  for (let c = 0; c < channels; c++)
    assert.ok(pcm.channels[c].every((x, i) => x === (i === c ? levels[c] / 2 ** 23 : 0)))
  raw.writeUInt16LE(33, 38)
  await assert.rejects(decodeFile(new Blob([raw]), 'bad.wav'), /bit depth/)
  raw.writeUInt16LE(24, 38)
  raw.writeUInt16LE(500, 36)
  await assert.rejects(decodeFile(new Blob([raw]), 'bad.wav'), /extensible/)
})
test('BWF round-trip keeps odd 96 kHz source origin, broadcast credits and clipped cue regions', async () => {
  const broadcast = {
    description: 'Field calibration',
    originator: 'Test lab',
    originatorReference: 'RUN-48-2',
    originationDate: '2024-02-29',
    originationTime: '14:11:52',
  }
  const sample = broadcastSample(17, 4800000.5, 96000, 48000)
  assert.equal(sample, 9600035)
  const song = songTemplate()
  song.markers = [
    { id: 'a', name: 'Before', frame: 0, end: 17 },
    { id: 'b', name: 'Overlap', frame: 15, end: 19 },
  ]
  const cues = printedCues(song, 17, 22, 96000)
  assert.deepEqual(cues, [{ name: 'Overlap', frame: 0, end: 4 }])
  const header = waveHeader({
    rate: 96000,
    bits: 16,
    frames: 10,
    channels: 1,
    timeReference: sample,
    broadcast,
    cues,
  })
  const { asset } = await decodeFile(new Blob([header, new Uint8Array(20)]), 'Measured.wav')
  assert.equal(asset.metadata?.timeReference, '9600035')
  assert.equal(asset.metadata?.bextVersion, '1')
  assert.deepEqual(sourceFields(asset.metadata), broadcast)
  assert.throws(() => validateBroadcast({ ...broadcast, originationDate: '2023-02-29' }), /date/)
  assert.throws(() => validateBroadcast({ ...broadcast, originationTime: '24:02:00' }), /time/)
  assert.throws(() => broadcastSample(0, -1, 48000, 48000), /origin/)
})

test('PCM: dry recording preserves native rate, planar ordering, signed zero and float headroom', async () => {
  const pcm = {
    rate: 44100,
    channels: [new Float32Array([-0, -0.25, 1.5]), new Float32Array([-1.75, 0, 0.5])],
  }
  const take = await encodeRecording(pcm, 'input.wav')
  const hash = createHash('sha256')
    .update(new Uint8Array(await take.blob.arrayBuffer()))
    .digest('hex')
  assert.equal(take.asset.id, hash)
  assert.equal(take.blob.type, 'audio/wav')
  const restored = await decodeFile(take.blob, 'folder/wrong-extension.mp3')
  assert.deepEqual(restored.pcm, pcm)
  assert.equal(restored.asset.name, 'wrong-extension.mp3')
  assert.equal(restored.asset.codec, 'WAV float')
  assert.equal(restored.asset.bits, 32)
  assert.equal(restored.asset.id, hash)
  assert.equal(restored.asset.frames, 3)
})

test('four-channel Float32 WAV writes a truthful extensible format without assigning unverified speakers', async () => {
  const channels = Array.from({ length: 4 }, (_, c) =>
    Float32Array.from({ length: 900 }, (_, i) => (i === c * 18 ? (c + 1) / 4 : 0)),
  )
  const encoded = await encodeRecording({ rate: 88200, channels }, 'Four.wav')
  const reopened = await decodeFile(encoded.blob, 'Four.wav')
  assert.deepEqual(reopened.pcm.channels, channels)
  assert.equal(reopened.asset.metadata?.channelMask, '0x0')
  const spec = { rate: 48000, channels: 4, bits: 24 as const, frames: 1, channelMask: 51 }
  const wave = new Blob([waveHeader(spec), new Uint8Array(12)])
  assert.equal((await inspectPcm(wave)).metadata.channelMask, '0x33')
  assert.throws(() => waveHeader({ ...spec, channelMask: 3 }), /speaker mask/)
})

test('PCM: 24-bit packed mono with odd byte padding, BWF time reference and AIFF big-endian layout', async () => {
  const values = new Int32Array([-2147483648, -256, 0, 256, 2147483392])
  const spec = {
    rate: 88200,
    bits: 24 as const,
    channels: 1,
    frames: 5,
    title: 'Sample',
    artist: 'mixelry',
    timeReference: 2 ** 34 + 123,
  }
  for (const wav of [false, true]) {
    const bytes = wav ? waveHeader(spec) : aiffHeader(spec)
    const file = new Blob([bytes, packPcm(values, wav), new Uint8Array(1)])
    const decoded = await decodeFile(file, 'test')
    assert.equal(decoded.asset.rate, spec.rate)
    assert.equal(decoded.asset.frames, spec.frames)
    assert.equal(decoded.asset.bits, spec.bits)
    assert.deepEqual(
      decoded.pcm.channels[0],
      Float32Array.from(values, (x) => x / 2 ** 31),
    )
    assert.equal(decoded.asset.metadata?.title, spec.title)
    assert.equal(decoded.asset.metadata?.artist, spec.artist)
    if (wav) assert.equal(decoded.asset.metadata?.timeReference, String(spec.timeReference))
  }
})

test('PCM: reject truncated chunks, invalid format and non-finite float values', async () => {
  const take = await encodeRecording({ rate: 48000, channels: [new Float32Array(2)] }, 'test')
  await assert.rejects(decodeFile(take.blob.slice(0, take.blob.size - 1), 'a'), /Truncated/)
  const buffer = await take.blob.arrayBuffer()
  new DataView(buffer).setFloat32(buffer.byteLength - 4, Infinity, true)
  await assert.rejects(decodeFile(new Blob([buffer]), 'b'), /non-finite/)
  new DataView(buffer).setUint16(22, 0, true)
  await assert.rejects(inspectPcm(new Blob([buffer])), /channels/)
  await assert.rejects(
    encodeRecording({ rate: 48000, channels: [new Float32Array([NaN])] }, 'bad'),
    /Invalid sample/,
  )
})

test('PCM: promote RIFF to RF64 before overflow, with exact ds64 sizes', () => {
  const frames = 2 ** 32 + 17
  const bytes = waveHeader({ rate: 96000, channels: 2, frames, bits: 24 })
  const view = new DataView(bytes.buffer)
  assert.equal(code(bytes), 'RF64')
  assert.equal(code(bytes, 12), 'ds64')
  assert.equal(view.getUint32(4, true), 0xffffffff)
  assert.equal(view.getBigUint64(20, true), BigInt(frames * 6 + bytes.length - 8))
  assert.equal(view.getBigUint64(28, true), BigInt(frames * 6))
  assert.equal(view.getBigUint64(36, true), BigInt(frames))
  assert.equal(view.getUint32(bytes.length - 4, true), 0xffffffff)
  assert.throws(() => aiffHeader({ rate: 96000, channels: 2, frames, bits: 24 }), /4 GiB/)
})

// One FFmpeg-encoded frame of 16 constant stereo samples (+4096, -4096)
// with a known total and no optional metadata. No external codec required.
const shortFlac = Uint8Array.from(
  Buffer.from(
    '664c6143800000220010001000000f00000f0ac442f000000010c8817dda0cd392258c7627043264d43f' +
      'fff86918000f9201001101001f8056',
    'hex',
  ),
)

test('FLAC zero trailers do not add samples or alter indexed reads at EOF', async () => {
  const expected = [new Float32Array(16).fill(0.125), new Float32Array(16).fill(-0.125)]
  for (const n of [0, 1, 671, READ_SIZE - 15, READ_SIZE + 671]) {
    const file = new Blob([shortFlac, new Uint8Array(n)])
    const { asset, pcm, blob } = await decodeFile(file, 'padded.flac')
    assert.equal(asset.frames, 16)
    assert.equal(asset.size, shortFlac.length + n)
    assert.equal(blob, file)
    assert.deepEqual(pcm.channels, expected)
    const { pcm: streamed } = await decodeFlac(file, {}, 8)
    assert.ok(streamed.stream)
    assert.equal(streamed.stream.frames, 16)
    assert.deepEqual(await readWindow(streamed.stream, 0, 16), expected)
    assert.deepEqual(
      await readWindow(streamed.stream, 15, 16),
      expected.map((a) => a.slice(-1)),
    )
  }
})

test('FLAC trailer tolerance requires all declared audio and valid checksums', async () => {
  const pad = new Uint8Array(671)
  const missing = shortFlac.slice()
  missing[25] = 32
  await assert.rejects(decodeFlac(new Blob([missing, pad])), /sync header/)
  const unknown = shortFlac.slice()
  unknown[25] = 0
  await assert.rejects(decodeFlac(new Blob([unknown, pad])), /sync header/)
  await assert.rejects(decodeFlac(new Blob([shortFlac.slice(0, -1), pad])), /checksum/)
  await assert.rejects(decodeFlac(new Blob([shortFlac.slice(0, -1)])), /Truncated/)
  const shortCount = shortFlac.slice()
  shortCount[25] = 15
  await assert.rejects(decodeFlac(new Blob([shortCount, pad])), /excess frames/)
  for (const n of [0, 671, READ_SIZE + 1]) {
    await assert.rejects(
      decodeFlac(new Blob([shortFlac, new Uint8Array(n), new Uint8Array([1])])),
      /after the final FLAC frame/,
    )
  }
})

test(
  'FLAC: FFmpeg independent encoding, native rate, Rice/LPC, metadata, CRC and chunk boundaries',
  { skip: !ffmpeg },
  async () => {
    for (const depth of [16, 24]) {
      const frames = depth === 24 ? 390713 : 12345
      const rate = depth === 24 ? 48000 : 44100
      const scale = 2 ** (depth - 1)
      const reference = new Float32Array(frames * 2)
      let state = 1
      for (let i = 0; i < frames; i++) {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0
        const signal = i < 10000 ? 0 : i < 50000 ? state / 2 ** 32 - 0.5 : 0.6 * Math.sin(i * 0.011)
        reference[i * 2] = Math.round(signal * scale) / scale || 0
        reference[i * 2 + 1] =
          Math.round((0.3 * Math.cos(i * 0.053) + (state / 2 ** 32 - 0.5) * 0.01) * scale) / scale || 0
      }
      reference[0] = -1
      reference[1] = (scale - 1) / scale || 0
      const encoded = spawnSync(
        'ffmpeg',
        [
          '-loglevel',
          'error',
          '-f',
          'f32le',
          '-ar',
          String(rate),
          '-ac',
          '2',
          '-i',
          'pipe:0',
          '-metadata',
          'title=Controlled signal',
          '-c:a',
          'flac',
          '-sample_fmt',
          depth === 24 ? 's32' : 's16',
          '-f',
          'flac',
          'pipe:1',
        ],
        { input: Buffer.from(reference.buffer), maxBuffer: 8 * 1024 * 1024 },
      )
      assert.equal(encoded.status, 0, encoded.stderr.toString())
      const bytes = Uint8Array.from(encoded.stdout)
      const { asset, pcm } = await decodeFile(new Blob([bytes]), 'signal.flac')
      assert.equal(asset.codec, 'FLAC')
      assert.equal(asset.rate, rate)
      assert.equal(asset.frames, frames)
      assert.equal(asset.channels, 2)
      assert.equal(asset.bits, depth)
      assert.equal(asset.metadata?.title, 'Controlled signal')
      for (let i = 0; i < frames; i++) {
        assert.equal(pcm.channels[0][i], reference[2 * i])
        assert.equal(pcm.channels[1][i], reference[2 * i + 1])
      }
      // FFmpeg's nonseekable output marks its total frame count unknown. Force
      // the transition to indexed reads after the first few decoded frames.
      const indexed = (await decodeFlac(new Blob([bytes]), {}, 60000)).pcm
      assert.ok(indexed.stream)
      assert.equal(indexed.stream.frames, frames)
      const first = await readBlock(indexed.stream, 0)
      const start = Math.max(0, frames - BLOCK_FRAMES - 13)
      const end = frames - 7
      const interval = await readWindow(indexed.stream, start, end)
      for (let c = 0; c < 2; c++) {
        assert.deepEqual(first[c], pcm.channels[c].slice(0, BLOCK_FRAMES))
        assert.deepEqual(interval[c], pcm.channels[c].slice(start, end))
      }
      bytes[bytes.length - 1] ^= 1
      await assert.rejects(decodeFile(new Blob([bytes]), 'bad.flac'), /checksum/)
      await assert.rejects(decodeFile(new Blob([bytes.subarray(0, -5)]), 'short.flac'), /Truncated/)
    }
  },
)

test('Streaming PCM: interleaved 3-channel data, unaligned read windows and recycled buffers', async () => {
  const frames = 103079,
    channels = 3,
    rate = 48000
  const data = Int32Array.from({ length: frames * channels }, (_, i) => (((i * 733) % 67001) - 33500) * 256)
  const header = waveHeader({ frames, channels, rate, bits: 24 })
  const file = new Blob([header, packPcm(data, true), new Uint8Array(1)])
  const preview = await streamSource('test', file, await inspectPcm(file))
  const stream = preview.stream!
  assert.equal(stream.channels, 3)
  const cache = Array.from({ length: 3 }, () => new Float32Array(BLOCK_FRAMES))
  const index = Math.floor(frames / BLOCK_FRAMES)
  const tail = await readBlock(stream, index, cache)
  for (let c = 0; c < channels; c++) {
    assert.equal(tail[c].buffer, cache[c].buffer)
    assert.equal(tail[c].length, frames % BLOCK_FRAMES)
    for (let i = 0; i < tail[c].length; i++)
      assert.equal(tail[c][i], data[(index * BLOCK_FRAMES + i) * channels + c] / 2 ** 31)
    const peak = preview.channels[c]
    for (let i = 0; i < frames; i += stream.previewStride) {
      const samples = Array.from(
        { length: Math.min(stream.previewStride, frames - i) },
        (_, j) => data[(i + j) * channels + c] / 2 ** 31,
      )
      const pair = (i / stream.previewStride) * 2
      assert.equal(peak[pair], Math.min(...samples))
      assert.equal(peak[pair + 1], Math.max(...samples))
    }
  }
  await assert.rejects(readBlock(stream, index + 1), /Invalid media block/)
  await assert.rejects(readWindow(stream, -1, frames), /Invalid media window/)
})
