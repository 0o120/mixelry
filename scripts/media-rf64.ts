/** Independent >RIFF32 boundary check. The only file is a generated fixture
 * in a new private test directory. No existing project or audio file is read. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, open, rmdir, statfs, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inspectPcm, packPcm, waveHeader } from '../src/media/pcm.ts'
import { readWindow } from '../src/media/stream.ts'

const root = resolve('artifacts')
await mkdir(root, { recursive: true })
const rate = 96000,
  channels = 2,
  bits = 24
const stride = (bits * channels) / 8
const frames = Math.ceil((2 ** 32 + 8192) / stride / rate) * rate
const reference = 2 ** 34 + 501
const header = waveHeader({ rate, channels, bits, frames, timeReference: reference, title: 'RF64 boundary' })
const size = header.length + frames * stride
const room = await statfs(root)
assert.ok(room.bavail * room.bsize > size * 2, 'Insufficient free test storage for an RF64 fixture.')
const folder = await mkdtemp(join(root, 'media-rf64-'))
const path = join(folder, 'boundary.wav')
const handle = await open(path, 'wx+')
const encoded = packPcm(Int32Array.from([0x20000000, -0x60000000, -0x40000000, 0x10000000]), true)
const sample = Math.floor((2 ** 32 - header.byteLength) / stride)
const begin = performance.now()
try {
  assert.equal((await handle.write(header, 0, header.byteLength, 0)).bytesWritten, header.byteLength)
  await handle.truncate(size)
  for (const i of [sample, frames - 2]) {
    const position = header.length + i * stride
    assert.equal((await handle.write(encoded, 0, encoded.byteLength, position)).bytesWritten, encoded.length)
  }
  await handle.sync()
  const actual = await handle.stat()
  assert.equal(actual.size, size)
  const written = performance.now()
  // Expose only reads through the open descriptor, so the file closes before
  // its cleanup even on platforms with strict sharing rules.
  const source = {
    size,
    slice(start: number, end: number) {
      return {
        async arrayBuffer() {
          const data = new Uint8Array(end - start)
          assert.equal((await handle.read(data, 0, data.length, start)).bytesRead, data.length)
          return data.buffer
        },
      }
    },
  } as unknown as Blob
  const layout = await inspectPcm(source)
  assert.equal(layout.frames, frames)
  assert.equal(layout.offset, header.length)
  assert.equal(layout.metadata.timeReference, String(reference))
  const stream = {
    id: 'fixture',
    blob: source,
    layout,
    frames,
    channels,
    blockSize: 16384,
    previewStride: 256,
  }
  for (const i of [sample, frames - 2]) {
    const [l, r] = await readWindow(stream, i, i + 2)
    assert.deepEqual(l, new Float32Array([0.25, -0.5]))
    assert.deepEqual(r, new Float32Array([-0.75, 0.125]))
  }
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,sample_rate,channels,bits_per_sample,duration_ts:format_tags',
        '-of',
        'json',
        path,
      ],
      { encoding: 'utf8' },
    ),
  )
  assert.equal(probe.streams[0].codec_name, 'pcm_s24le')
  assert.equal(+probe.streams[0].sample_rate, rate)
  assert.equal(probe.streams[0].channels, channels)
  assert.equal(probe.streams[0].bits_per_sample, bits)
  assert.equal(probe.streams[0].duration_ts, frames)
  assert.equal(probe.format.tags.time_reference, String(reference))
  const bytes = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-ss', String(frames / rate - 1), '-i', path, '-f', 'f32le', 'pipe:1'],
    { maxBuffer: 1024 * 1024 },
  )
  assert.equal(bytes.byteLength, rate * channels * 4)
  const last = new Float32Array(bytes.buffer, bytes.byteOffset + bytes.length - 16, 4)
  assert.deepEqual(last, new Float32Array([0.25, -0.75, -0.5, 0.125]))
  console.log(
    JSON.stringify({
      bytes: actual.size,
      frames,
      bits,
      channels,
      rate,
      reference,
      crossingFrame: sample,
      headerBytes: header.length,
      finalDecoded: Array.from(last),
      fixtureMs: Math.round(written - begin),
    }),
  )
} finally {
  await handle.close()
  await unlink(path)
  await rmdir(folder)
}
