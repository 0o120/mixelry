import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  BlobReader,
  BlobWriter,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import { streamMember } from '../src/media/member'
import { BlobOutput } from '../src/media/encode'
import { FALLBACK_LIMIT } from '../src/media/cache'
import { audioClip, newTrack, songTemplate } from '../src/domain'
import { defaults, planDelivery, type Settings, type Receipt } from '../src/media/delivery'
import { renderMarkers } from '../src/media/markers'
import { renderFile } from '../src/media/render'
import { decodeFile } from '../src/media/decode'

test('store-only forward ZIP stream applies backpressure and recovers every packet and the actual size', async () => {
  const archive = new ZipWriter(new BlobWriter('application/zip'), {
    level: 0,
    useWebWorkers: false,
    bufferedWrite: false,
  })
  let generated = 0
  const result = await streamMember(
    async (write) => {
      let offset = 0
      for (let i = 0; i < 257; i++) {
        const bytes = new Uint8Array(1031).fill(i & 255)
        await write(bytes, offset)
        generated++
        offset += bytes.length
      }
      return generated
    },
    async (readable, signal) => {
      assert.equal(generated, 0)
      await archive.add('Member.wav', readable, { signal, uncompressedSize: 257 * 1031 + 4096 })
    },
    {},
  )
  assert.equal(result.report, 257)
  assert.equal(result.bytes, 257 * 1031)
  const zip = await archive.close()
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false })
  try {
    const [entry] = await reader.getEntries()
    assert.equal(entry.uncompressedSize, 257 * 1031)
    assert.equal(entry.directory, false)
    const actual = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
    assert.ok(actual.every((value, i) => value === (Math.floor(i / 1031) & 255)))
  } finally {
    await reader.close()
  }
})

test('ZIP cancellation and seek-required errors tear down both producer and consumer without accepting suffix bytes', async () => {
  let reads = 0,
    writes = 0
  const controller = new AbortController()
  const render = streamMember(
    async (write, job) => {
      for (let i = 0; i < 2048; i++) {
        job.signal!.throwIfAborted()
        await write(new Uint8Array(4096), i * 4096)
        writes++
      }
    },
    async (stream) => {
      const reader = stream.getReader()
      while (!(await reader.read()).done) {
        reads++
        if (reads === 8) controller.abort()
      }
    },
    { signal: controller.signal },
  )
  await assert.rejects(render, { name: 'AbortError' })
  assert.equal(reads, 8)
  assert.ok(writes <= 8)
  await assert.rejects(
    streamMember(
      async (write) => {
        await write(new Uint8Array(2), 0)
        await write(new Uint8Array(2), 0)
      },
      async (stream) => {
        await stream.pipeTo(new WritableStream())
      },
      {},
    ),
    /seekable/,
  )
  await assert.rejects(
    streamMember(
      async (write) => {
        for (let i = 0; i < 20; i++) await write(new Uint8Array(2), i * 2)
      },
      async (stream) => {
        await stream.pipeTo(
          new WritableStream({
            write() {
              throw new Error('Out of local storage')
            },
          }),
        )
      },
      {},
    ),
    /Out of local storage/,
  )
  const guarded = new BlobOutput()
  await assert.rejects(guarded.write(new Uint8Array(3), FALLBACK_LIMIT), /download budget/)
})

function chapters(settings: Settings) {
  const song = songTemplate()
  const track = newTrack('audio', 'Calibration')
  const length = 70000
  const clip = audioClip({
    id: 'source',
    name: 'Pulse',
    channels: 2,
    rate: 48000,
    size: length * 8,
    frames: length,
    codec: 'float',
  })
  track.clips = [clip]
  track.effects = [
    { id: 'shape', type: 'saturation', enabled: true, wet: 0.75, params: { drive: 7, oversample: 2 } },
  ]
  song.tracks = [track]
  song.markers = [
    { id: 'a', name: 'Slice', frame: 27111 },
    { id: 'b', name: 'Later', frame: 36000 },
  ]
  const x = Float32Array.from({ length }, (_, i) => 0.47 * Math.sin(i * 0.14))
  const sources = { source: { channels: [x, x.map((v) => -v)], rate: 48000 } }
  const range = { start: 105, end: length }
  const plan = planDelivery(
    song,
    {
      mode: 'markers',
      span: 'selection',
      ids: [],
      name: 'Fixture',
      artist: '',
      title: '',
      cue: false,
      tails: true,
      range,
      bwfOrigin: 4800000.5,
    },
    settings,
    sources,
  )
  const options = { ...plan.files[0].options, range, tail: true }
  const receipt: Receipt = {
    name: plan.name,
    mode: plan.mode,
    format: settings.format,
    revision: 'rev',
    files: [],
    elapsedMs: 0,
    saved: false,
    settings,
  }
  return { song, sources, options, plan, receipt, op: 'markers' as const }
}
test('single-pass PCM sections retain DSP and dither across uneven boundaries with independent BWF times and reports', async () => {
  for (const variant of [
    { format: 'wav', bits: 32, channels: 2, bwf: true },
    { format: 'wav', bits: 16, channels: 2, bwf: true },
    { format: 'aiff', bits: 24, channels: 1, bwf: false },
  ] as const) {
    const request = chapters({ ...defaults, ...variant, rate: 44100, dither: variant.bits !== 32 })
    const { song, sources, options, plan } = request
    const reference = await decodeFile((await renderFile(song, sources, options)).blob, 'full')
    const printed = await renderMarkers(request)
    assert.ok(printed.blob)
    const zip = new ZipReader(new BlobReader(printed.blob), { useWebWorkers: false })
    try {
      const entries = await zip.getEntries()
      assert.equal(entries.length, 4)
      let position = 0
      for (let i = 0; i < 3; i++) {
        const entry = entries[i]
        assert.equal(entry.directory, false)
        const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
        const decoded = await decodeFile(new Blob([Uint8Array.from(bytes)]), entry.filename)
        const part = plan.files[i]
        assert.equal(decoded.asset.frames, part.frames)
        if (variant.bwf)
          assert.equal(
            +decoded.asset.metadata!.timeReference,
            Math.round(((4800000.5 + part.start) * 44100) / 48000),
          )
        assert.equal(printed.receipt.files[i].report.frames, part.frames)
        assert.equal(printed.receipt.files[i].bytes, bytes.length)
        for (let c = 0; c < variant.channels; c++) {
          const target = reference.pcm.channels[c].subarray(position, position + part.frames)
          assert.ok(
            decoded.pcm.channels[c].every((value, j) => value === target[j]),
            'Section output diverged',
          )
        }
        position += part.frames
      }
      assert.equal(position, reference.asset.frames)
    } finally {
      await zip.close()
    }
  }
})
test('separate lossless FLAC sections still chase the complete sequence and cancel cleanly mid-ZIP', async () => {
  const request = chapters({ ...defaults, format: 'flac', bits: 16, rate: 44100, dither: true })
  const { song, sources, options, plan } = request
  const reference = await decodeFile((await renderFile(song, sources, options)).blob, 'full')
  let cursor = 0
  for (const part of plan.files) {
    const result = await decodeFile((await renderFile(song, sources, part.options)).blob, 'part')
    for (let c = 0; c < 2; c++)
      assert.ok(result.pcm.channels[c].every((v, i) => v === reference.pcm.channels[c][cursor + i]))
    cursor += result.asset.frames
  }
  assert.equal(cursor, reference.asset.frames)
  const controller = new AbortController()
  let writes = 0
  const pcm = chapters({ ...defaults, format: 'wav', bits: 24 })
  await assert.rejects(
    renderMarkers(pcm, { signal: controller.signal }, async () => {
      if (++writes === 2) controller.abort()
    }),
    { name: 'AbortError' },
  )
  const retry = await renderMarkers(pcm)
  assert.equal(retry.receipt.files.length, 3)
})
