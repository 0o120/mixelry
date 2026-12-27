import { strict as assert } from 'node:assert'
import test from 'node:test'
import { audioClip, newTrack, songTemplate } from '../src/domain'
import type { MediaFile, PCM } from '../src/model'
import { decodeFile, encodeRecording } from '../src/media/decode'
import { aiffHeader, packPcm, recordingWave, waveHeader } from '../src/media/pcm'
import { renderFile } from '../src/media/render'
import {
  demote,
  MIN_PAGEABLE_BYTES,
  pinnedAssets,
  planResidency,
  preferredAssets,
  restoreResident,
} from '../src/media/residency'
import { BLOCK_FRAMES, readBlock, readWindow, streamSource } from '../src/media/stream'

const frames = BLOCK_FRAMES * 4 + 17

function source(seed = 0, count = 2, length = frames): PCM {
  const channels = Array.from({ length: count }, (_, c) => {
    const p = Float32Array.from({ length }, (_, i) => (((i * (11 + c) + seed * 257) % 8191) - 4096) / 65536)
    p[0] = -0
    p[256] = 1.5 + c
    p[BLOCK_FRAMES - 1] = -1.75 - c
    p[length - 1] = 0.25
    return p
  })
  return { rate: 96000, channels }
}

function samples(file: MediaFile) {
  return file.asset.channels * file.asset.frames * 4
}
function peaks(file: MediaFile) {
  return file.paging!.peaks.reduce((sum, plane) => sum + plane.byteLength, 0)
}

test('demotion preserves signed zero, headroom and extrema across page and final partial boundaries', async () => {
  const pcm = source(1, 4)
  const captured = await encodeRecording(pcm, 'Printed.wav')
  const reopened = await decodeFile(captured.blob, 'renamed.bin')
  for (const file of [captured, reopened]) {
    const sealed = file.blob.slice()
    const recent = { ...file, blob: sealed }
    const next = demote(recent)
    assert.notEqual(next, recent)
    assert.equal(next.asset, recent.asset)
    assert.equal(next.blob, sealed)
    assert.equal(next.pcm.rate, 96000)
    assert.equal(recent.pcm.stream, undefined)
    assert.equal(demote(next), next)
    const stream = next.pcm.stream!
    assert.equal(stream.blob, sealed)
    assert.equal(stream.id, recent.asset.id)
    assert.equal(stream.channels, 4)
    assert.equal(stream.frames, frames)
    assert.equal(stream.previewStride, 256)
    assert.ok('metadata' in stream.layout)
    assert.equal(stream.layout.metadata.channelMask, '0x0')
    const last = await readBlock(stream, 4)
    const window = await readWindow(stream, BLOCK_FRAMES - 1, BLOCK_FRAMES + 2)
    for (let c = 0; c < 4; c++) {
      const reference = pcm.channels[c]
      const preview = next.pcm.channels[c]
      assert.notEqual(preview.buffer, reference.buffer)
      assert.equal(preview.length, Math.ceil(frames / 256) * 2)
      for (let i = 0; i < frames; i += 256) {
        const block = reference.subarray(i, i + 256)
        const point = (i / 256) * 2
        assert.equal(preview[point], Math.min(...block))
        assert.equal(preview[point + 1], Math.max(...block))
      }
      assert.deepEqual(last[c], reference.slice(-17))
      assert.deepEqual(window[c], reference.slice(BLOCK_FRAMES - 1, BLOCK_FRAMES + 2))
    }
    const hydrated = await restoreResident(structuredClone(next))
    assert.deepEqual(hydrated.pcm, pcm)
    assert.deepEqual(hydrated.asset, recent.asset)
    assert.equal(hydrated.pcm.stream, undefined)
    assert.ok(demote(hydrated).pcm.stream)
  }
})

test('native AIFF and BWF 24-bit samples and metadata survive paging and mapped stereo rendering', async () => {
  const format = { rate: 44100, bits: 24 as const, channels: 3, frames, title: 'Alignment' }
  const integers = Int32Array.from(
    { length: frames * format.channels },
    (_, i) => (Math.imul(i, 1502341) & 0xffffff00) | 0,
  )
  for (const little of [false, true]) {
    const header = little ? waveHeader({ ...format, timeReference: 10931 }) : aiffHeader(format)
    const blob = new Blob([header, packPcm(integers, little), new Uint8Array(1)])
    const file = await decodeFile(blob, 'Source')
    const next = demote(file)
    assert.ok(next.pcm.stream)
    assert.equal(next.asset.bits, 24)
    assert.equal(next.asset.metadata?.title, 'Alignment')
    if (little) assert.equal(next.asset.metadata?.timeReference, '10931')
    const channels = await readWindow(next.pcm.stream, 0, frames)
    assert.deepEqual(channels, file.pcm.channels)
    for (let i = 0; i < integers.length; i++)
      assert.equal(channels[i % 3][Math.floor(i / 3)], integers[i] / 2 ** 31)
    const song = songTemplate()
    const track = newTrack('audio', 'Calibration')
    const clip = audioClip(file.asset)
    clip.channel = 2
    clip.channelRight = 0
    track.clips.push(clip)
    song.tracks.push(track)
    const render = (f: MediaFile) =>
      renderFile(song, { [f.asset.id]: f.pcm }, { format: 'wav', bits: 32, rate: 48000 })
    const before = await render(file)
    const after = await render(next)
    assert.deepEqual(await after.blob.arrayBuffer(), await before.blob.arrayBuffer())
    assert.equal(after.report.stream?.missingFrames, 0)
  }
})

test('paging uses the native valid width and the same Float64 rounding as resident decoding', async () => {
  const header = waveHeader({ rate: 48000, channels: 4, bits: 32, frames })
  const wav = new DataView(header.buffer)
  wav.setUint16(38, 24, true)
  wav.setUint32(40, 0x33, true)
  wav.setUint32(44, 1, true)
  const packed = new Uint8Array(frames * 16)
  const data = new DataView(packed.buffer)
  for (let i = 0; i < frames * 4; i++) data.setInt32(i * 4, ((i - 177123) << 8) | 127, true)
  const native = await decodeFile(new Blob([header, packed]), 'Surround.wav')
  const paged = demote(native)
  assert.equal(paged.asset.bits, 24)
  assert.equal(paged.asset.metadata?.containerBits, '32')
  assert.equal(paged.asset.metadata?.channelMask, '0x33')
  assert.deepEqual(await readWindow(paged.pcm.stream!, 0, frames), native.pcm.channels)
  assert.equal(native.pcm.channels[0][0], -177123 / 2 ** 23)

  const mono = waveHeader({ rate: 48000, channels: 1, bits: 32, frames })
  const info = new DataView(mono.buffer)
  info.setUint32(4, mono.length - 8 + frames * 8, true)
  info.setUint32(28, 48000 * 8, true)
  info.setUint16(32, 8, true)
  info.setUint16(34, 64, true)
  info.setUint32(mono.length - 4, frames * 8, true)
  const payload = new Uint8Array(frames * 8)
  const values = new DataView(payload.buffer)
  for (let i = 0; i < frames; i++) values.setFloat64(i * 8, (i - 33000) / 12345.6789, true)
  const floating = await decodeFile(new Blob([mono, payload]), 'Wide.wav')
  const wide = demote(floating)
  assert.equal(wide.asset.bits, 64)
  assert.deepEqual(await readWindow(wide.pcm.stream!, 0, frames), floating.pcm.channels)
  assert.equal(floating.pcm.channels[0][0], Math.fround(-33000 / 12345.6789))
})

test('residency sheds history before active clips and accounts for pinned and shared backing stores', async () => {
  const rows = await Promise.all([1, 2, 3, 4].map((seed) => encodeRecording(source(seed), 'Take')))
  const [active, frozen, older, latest] = rows
  const total = rows.reduce((n, file) => n + samples(file) + peaks(file), 0)
  const size = samples(active)
  const opts = { pinned: new Set([frozen.asset.id]), preferred: new Set([active.asset.id]) }
  const exact = planResidency([...rows, active], { ...opts, budgetBytes: total })
  assert.equal(exact.beforeBytes, total)
  assert.equal(exact.changes.length, 0)
  const partial = planResidency(rows, { ...opts, budgetBytes: total - size })
  assert.deepEqual(
    partial.changes.map((f) => f.asset.id),
    [older.asset.id],
  )
  assert.equal(partial.afterBytes, total - size)
  const all = planResidency(rows, { ...opts, budgetBytes: 0 })
  assert.deepEqual(
    all.changes.map((f) => f.asset.id),
    [older.asset.id, latest.asset.id, active.asset.id],
  )
  assert.equal(all.overBytes, total - size * 3)
  assert.equal(all.afterBytes, all.overBytes)
  const retained = planResidency([frozen, ...all.changes])
  assert.equal(retained.beforeBytes, all.afterBytes)
  assert.ok(rows.every((f) => !f.pcm.stream))
  const paired = { ...older, pcm: active.pcm }
  const shared = planResidency([active, paired], { pinned: new Set([active.asset.id]), budgetBytes: 0 })
  assert.equal(shared.beforeBytes, size + peaks(active) * 2)
  assert.equal(shared.afterBytes, shared.beforeBytes)
  assert.equal(shared.changes.length, 0)
  assert.throws(() => planResidency(rows, { budgetBytes: -1 }), /budget/)
})

test('a sequence of reversible edits stays within the decoded budget and every historical take reopens exactly', async () => {
  const library = new Map<string, MediaFile>()
  const budgetBytes = samples(await encodeRecording(source(0), 'Original.wav')) * 3
  const history: string[] = []
  for (let n = 0; n < 25; n++) {
    const file = await encodeRecording(source(n), 'Render.wav')
    library.set(file.asset.id, file)
    history.push(file.asset.id)
    const preferred = new Set([history[0], file.asset.id])
    const plan = planResidency(library.values(), { preferred, budgetBytes })
    for (const change of plan.changes) library.set(change.asset.id, change)
    assert.ok(plan.afterBytes <= budgetBytes)
    assert.equal(plan.overBytes, 0)
    for (const id of preferred) assert.ok(!library.get(id)?.pcm.stream)
  }
  assert.equal([...library.values()].filter((f) => !!f.pcm.stream).length, 23)
  for (let i = history.length - 1; i >= 0; i--) {
    const original = library.get(history[i])!
    const restored = await restoreResident(original)
    assert.deepEqual(restored.pcm, source(i))
    assert.equal(restored.blob, original.blob)
    assert.equal(restored.asset.id, history[i])
  }
})

test('skip tiny, temporary, visual, mismatched and already streamed inputs without disturbing the source', async () => {
  const tiny = await encodeRecording(source(1, 1, MIN_PAGEABLE_BYTES / 4 - 1), 'Hit')
  const large = await encodeRecording(source(1, 1, MIN_PAGEABLE_BYTES / 4), 'Long')
  assert.ok(!tiny.paging && large.paging)
  const temporary = await decodeFile(large.blob, 'Preview.wav', {}, true)
  const stream = await streamSource(large.asset.id, large.blob, large.paging.layout)
  for (const f of [
    tiny,
    temporary,
    { ...large, paging: undefined, pcm: stream },
    { ...large, asset: { ...large.asset, metadata: { pictureKind: 'video' } } },
    { ...large, blob: large.blob.slice(0, -4) },
    { ...large, asset: { ...large.asset, id: tiny.asset.id } },
    { ...large, asset: { ...large.asset, rate: 22050 } },
  ]) {
    assert.equal(demote(f), f)
    assert.equal(planResidency([f], { budgetBytes: 0 }).changes.length, 0)
  }
  const controller = new AbortController()
  const file = await decodeFile(recordingWave(source(2, 4, frames * 2)), 'Signal')
  const paged = demote(file)
  await assert.rejects(
    restoreResident(paged, { signal: controller.signal, progress: () => controller.abort() }),
    {
      name: 'AbortError',
    },
  )
  assert.deepEqual(
    await readBlock(paged.pcm.stream!, 0),
    file.pcm.channels.map((p) => p.slice(0, BLOCK_FRAMES)),
  )
})

test('exclusions cover all revisions, instrument layers, frozen tracks and bypassed IRs', () => {
  const a = songTemplate()
  const b = songTemplate()
  const track = newTrack('instrument', 'Sampler')
  track.instrument = {
    type: 'sampler',
    params: {},
    assetId: 'sampler',
    layers: [{ type: 'sampler', params: {}, zones: [{ assetId: 'zone', low: 1, root: 34, high: 64 }] }],
  }
  track.frozen = {
    kind: 'instrument',
    instrument: { type: 'sampler', params: {}, assetId: 'frozen' },
    effects: [{ type: 'convolution', assetId: 'disabled', params: {}, enabled: false, id: 'f' }],
    clips: [],
    automation: [],
  }
  a.tracks.push(track)
  b.master.effects.push({ type: 'convolution', assetId: 'master', params: {}, enabled: true, id: 'm' })
  const clip = {
    kind: 'audio' as const,
    id: 'c',
    name: 'take',
    assetId: 'printed',
    start: 0,
    length: 100,
    offset: 0,
    speed: 1,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    stretchSource: {
      assetId: 'root',
      rendered: 'printed',
      renderedLength: 100,
      length: 70,
      offset: 0,
      speed: 1,
    },
  }
  track.clips.push(clip)
  a.liveSets = [
    {
      id: 'set',
      name: 'show',
      scenes: [
        {
          id: 's',
          name: 'Scene',
          cells: [
            {
              id: 'c',
              trackId: track.id,
              mode: 'once',
              loop: false,
              cycles: 1,
              gainDb: 0,
              clips: [{ ...clip, assetId: 'cell' }],
            },
          ],
        },
      ],
    },
  ]
  a.references = [{ id: 'ref', assetId: 'reference', start: 0, offset: 0, gainDb: 0 }]
  assert.deepEqual([...pinnedAssets([a, b])].sort(), ['disabled', 'frozen', 'master', 'sampler', 'zone'])
  assert.deepEqual([...preferredAssets(a)].sort(), ['cell', 'printed', 'reference', 'root'])
})
