import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Song, Sources, Track } from '../src/model'
import { decodeFile } from '../src/media/decode'
import { renderFile } from '../src/media/render'
import { defaults, planDelivery, type Delivery } from '../src/media/delivery'
import { readGapless } from '../src/media/mp3'
import { code } from '../src/media/common'
import { sourceMarkers } from '../src/media/cues'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { decodeFlac } from '../src/media/flac'
import type { ExportOptions } from '../src/media'
import { probe } from '../src/media/probe'
import { fx } from '../src/domain'

const external =
  spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0

test('codec preflight exercises exact selected configurations and exposes unusable rates and layouts', async () => {
  for (const requested of [
    { format: 'wav', bits: 32, channels: 1, rate: 88200 },
    { format: 'flac', bits: 24, channels: 1, rate: 96000 },
    { format: 'mp3', bitrate: 128, channels: 1, rate: 44100 },
  ] as const) {
    const [state] = await probe(requested)
    assert.equal(state.ok, true, state.error)
  }
  for (const requested of [
    { format: 'mp3', bitrate: 128, channels: 1, rate: 96000 },
    { format: 'flac', bits: 32, channels: 2, rate: 48000 },
    { format: 'webm', rate: 44100, channels: 2 },
    { format: 'm4a', bitrate: 320, channels: 1, rate: 44100 },
  ] as const) {
    const [state] = await probe(requested)
    assert.equal(state.ok, false)
    assert.ok(state.error?.length)
  }
})

function strip(id: string, kind: Track['kind']): Track {
  return {
    id,
    kind,
    name: id,
    color: '#bbb',
    clips: [],
    effects: [],
    sends: [],
    automation: [],
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    output: kind === 'master' ? '' : 'master',
  }
}

function project(length: number) {
  const track = strip('source', 'audio')
  track.clips.push({
    kind: 'audio',
    assetId: 'pcm',
    offset: 0,
    speed: 1,
    name: 'input',
    id: 'clip',
    start: 0,
    length,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
  })
  const song: Song = {
    name: 'Verification',
    rate: 48000,
    tempo: [{ tick: 0, bpm: 120 }],
    meters: [{ tick: 0, beats: 4, unit: 4 }],
    markers: [],
    tracks: [track],
    master: strip('master', 'master'),
    loop: { start: 24000, end: 48000 },
    loopEnabled: true,
    notes: '',
  }
  const left = new Float32Array(length)
  const right = new Float32Array(length)
  const sources: Sources = { pcm: { rate: song.rate, channels: [left, right] } }
  return { song, sources, left, right, track }
}

async function externalDecode(blob: Blob) {
  const folder = await mkdtemp(join(tmpdir(), 'mixelry-media-'))
  const path = join(folder, 'fixture')
  try {
    await writeFile(path, new Uint8Array(await blob.arrayBuffer()))
    const info = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path])
    assert.equal(info.status, 0, info.stderr.toString())
    const probe = JSON.parse(info.stdout.toString())
    const out = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'f32le', 'pipe:1'], {
      maxBuffer: 16 * 1024 * 1024,
    })
    assert.equal(out.status, 0, out.stderr.toString())
    const samples = new Float32Array(Uint8Array.from(out.stdout).buffer)
    return { probe, samples }
  } finally {
    await unlink(path)
    await rmdir(folder)
  }
}

function quantized(x: number, bits: number) {
  if (bits === 32) return x
  const scale = 2 ** (bits - 1)
  return Math.max(-scale, Math.min(scale - 1, Math.round(x * scale))) / scale || 0
}

test('host-rate tails use exact processor samples and bypassed inserts never extend the print', async () => {
  const { song, sources, track, left } = project(48000)
  left[47987] = 0.005
  const delivery: Delivery = {
    mode: 'mix',
    span: 'full',
    title: '',
    artist: '',
    name: 'Pulse',
    ids: [],
    range: { start: 0, end: 48000 },
    cue: false,
    tails: true,
  }
  const config: ExportOptions = { format: 'wav', bits: 32, rate: 44100, tail: true }
  const print = async (overrides: Partial<ExportOptions>, frames: number) => {
    const { blob, report } = await renderFile(song, sources, { ...config, ...overrides })
    assert.equal(report.frames, frames)
    assert.equal((await inspectPcm(blob)).frames, frames)
  }
  track.effects = [
    { id: 'shape', type: 'saturation', enabled: true, wet: 1, params: { drive: 0, oversample: 2 } },
  ]
  const options = { ...defaults, rate: 44100 }
  assert.equal(planDelivery(song, delivery, options, sources).files[0].frames, 44196)
  assert.equal(planDelivery(song, delivery, { ...options, inserts: false }, sources).files[0].frames, 44100)
  await print({}, 44196)
  await print({ rate: 48000 }, 48056)
  await print({ tail: false }, 44100)
  await print({ inserts: false }, 44100)
  await print({ dry: true }, 44100)
  track.effects = [
    { id: 'echo', type: 'delay', enabled: true, wet: 1, params: { time: 0.00321, feedback: 0 } },
  ]
  await print({}, 44242)
  await print({ rate: 48000 }, 48154)
  await print({ range: { start: 0, end: 48063 } }, 44242)
  await print({ range: { start: 0, end: 96000 } }, 88200)
  await print({ range: { start: 0, end: 24000 } }, 22192)
})

for (const format of ['wav', 'aiff', 'flac'] as const) {
  test('Export: independently verify ' + format + ' against the quantized reference', async () => {
    const n = 34931
    const { song, sources, left, right } = project(n)
    for (let i = 0; i < n; i++) {
      left[i] = Math.sin((Math.PI * 2 * 997 * i) / 48000) * 0.71
      right[i] = Math.cos((Math.PI * 2 * 1709 * i) / 48000) * 0.31
    }
    left.set([-1.5, -1, 1.5, 1, -1 / 2 ** 23, 1 / 2 ** 23], 16382)
    for (const bits of [16, 24, 32] as const) {
      if (format !== 'wav' && bits === 32) continue
      const { blob, report } = await renderFile(song, sources, {
        format,
        bits,
        title: 'Check',
        artist: 'mixelry',
      })
      const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer())
      assert.equal(code(header), format === 'flac' ? 'fLaC' : format === 'wav' ? 'RIFF' : 'FORM')
      const { asset, pcm } = await decodeFile(blob, 'result')
      assert.equal(report.frames, n)
      assert.equal(report.clipped, 2)
      assert.equal(asset.bits, bits)
      assert.equal(asset.metadata?.title, 'Check')
      assert.equal(asset.metadata?.artist, 'mixelry')
      const independent = external ? await externalDecode(blob) : undefined
      if (independent) {
        const stream = independent.probe.streams[0]
        assert.equal(Number(stream.sample_rate), 48000)
        assert.equal(stream.channels, 2)
        assert.equal(Number(stream.bits_per_raw_sample || stream.bits_per_sample), bits)
        assert.equal(independent.samples.length, n * 2)
      }
      for (let i = 0; i < n; i++) {
        const a = quantized(left[i], bits),
          b = quantized(right[i], bits)
        assert.equal(pcm.channels[0][i], a)
        assert.equal(pcm.channels[1][i], b)
        if (independent) {
          assert.equal(independent.samples[2 * i], a)
          assert.equal(independent.samples[2 * i + 1], b)
        }
      }
    }
  })
}

test('Export: MP3 gapless header, tags, timing, channel identity and signal correlation', async () => {
  const length = 98761
  const { song, sources, left, right } = project(length)
  for (let i = 0; i < length; i++) {
    left[i] = Math.sin((Math.PI * 2 * (230 * i + 0.009 * i * i)) / song.rate) * 0.42
    right[i] = Math.cos((Math.PI * 2 * (1830 * i + 0.002 * i * i)) / song.rate) * 0.21
  }
  for (const bitrate of [128, 192, 320]) {
    const { blob, report } = await renderFile(song, sources, {
      format: 'mp3',
      bitrate,
      title: 'Sweep',
      artist: 'Test',
    })
    const gap = await readGapless(blob)
    assert.ok(gap)
    assert.equal(gap.audible, length)
    assert.equal(gap.delay, 576)
    assert.equal(report.frames, length)
    if (!external) continue
    const { probe, samples } = await externalDecode(blob)
    const stream = probe.streams[0]
    assert.equal(stream.codec_name, 'mp3')
    assert.equal(Number(stream.sample_rate), 48000)
    assert.equal(Number(stream.bit_rate), bitrate * 1000)
    assert.equal(stream.channels, 2)
    assert.equal(probe.format.tags.title, 'Sweep')
    assert.equal(probe.format.tags.artist, 'Test')
    assert.equal(samples.length, length * 2)
    for (const [channel, reference] of [left, right].entries()) {
      let a = 0,
        b = 0,
        cross = 0
      for (let i = 0; i < length; i++) {
        const value = samples[2 * i + channel]
        a += value * value
        b += reference[i] * reference[i]
        cross += value * reference[i]
      }
      const correlation = cross / Math.sqrt(a * b)
      assert.ok(correlation > 0.99, 'same-position MP3 correlation ' + correlation)
    }
  }
})

test('Export: selection pre-roll, tails without leaking later sources, and post-fader stem recombination', async () => {
  const { song, sources, left, right, track } = project(1500)
  left[109] = 0.25
  left[385] = 0.375
  right[600] = -0.5
  left[1100] = 0.625
  const send = strip('delay', 'return')
  send.effects = [{ id: 'echo', type: 'delay', enabled: true, wet: 1, params: { feedback: 0, time: 0.01 } }]
  track.sends.push({ to: send.id, pre: false, db: 0 })
  song.tracks.push(send)
  const print = async (options: Partial<ExportOptions>) => {
    const { blob } = await renderFile(song, sources, { format: 'wav', bits: 32, ...options })
    return (await decodeFile(blob, 'test')).pcm
  }
  const [full, dry, wet] = await Promise.all([print({}), print({ tap: track.id }), print({ tap: send.id })])
  for (let c = 0; c < 2; c++) {
    assert.equal(full.channels[c].length, 1980)
    for (let i = 0; i < 1980; i++) assert.equal(dry.channels[c][i] + wet.channels[c][i], full.channels[c][i])
  }
  const range = { start: 500, end: 900 }
  const selection = await print({ range })
  const tails = await print({ range, tail: true })
  assert.equal(selection.channels[0].length, 400)
  assert.equal(tails.channels[0].length, 880)
  assert.deepEqual(selection.channels[0], full.channels[0].slice(500, 900))
  assert.equal(selection.channels[0][89], 0.25)
  assert.equal(tails.channels[1][580], -0.5)
  assert.equal(tails.channels[0][600], 0)
})

test('Export: cancellation, clean retry, float headroom, dither reproducibility and invalid options', async () => {
  const { song, sources, left, right } = project(50001)
  left[16577] = 1.75
  right[45000] = -0.5
  const controller = new AbortController()
  const options: ExportOptions = { format: 'wav', bits: 16, dither: true }
  await assert.rejects(
    renderFile(song, sources, options, {
      signal: controller.signal,
      progress(value) {
        if (value > 0.25) controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  const a = await renderFile(song, sources, options)
  const b = await renderFile(song, sources, options)
  assert.deepEqual(await a.blob.arrayBuffer(), await b.blob.arrayBuffer())
  const noise = (await decodeFile(a.blob, 'dither')).pcm.channels[0].slice(0, 16000)
  assert.ok(noise.some((v) => v !== 0))
  assert.ok(noise.every((v) => Math.abs(v) <= 1 / 32768))
  const plain = await renderFile(song, sources, { format: 'wav', bits: 32, dither: true })
  assert.deepEqual((await decodeFile(plain.blob, 'float')).pcm.channels, [left, right])
  await assert.rejects(renderFile(song, {}, options), /Missing audio/)
  await assert.rejects(renderFile(song, sources, { format: 'flac', bits: 32 }), /16-bit/)
  await assert.rejects(renderFile(song, sources, { format: 'mp3', rate: 96000 }), /44.1/)
  for (const bitrate of [224, 256])
    await assert.rejects(renderFile(song, sources, { format: 'm4a', bitrate }), /local AAC encoder/)
  await assert.rejects(
    renderFile(song, sources, { format: 'wav', range: { start: 100, end: 100 } }),
    /non-empty/,
  )
})

test(
  'Export: Vorbis single-page priming preserves exact short file lengths in FFmpeg',
  { skip: !external },
  async () => {
    for (const [quality, n] of [
      [-1, 96373],
      [6, 128],
      [6, 997],
      [6, 16037],
      [0, 48000],
    ]) {
      const { song, sources, left, right } = project(n)
      for (let i = 0; i < n; i++) {
        left[i] = 0.34 * Math.sin(i * (0.03 + i * 0.0000007))
        right[i] = 0.19 * Math.cos(i * (0.183 + i * 0.000001))
      }
      const { blob } = await renderFile(song, sources, { format: 'vorbis', quality, title: 'Verification' })
      const { samples, probe } = await externalDecode(blob)
      assert.equal(probe.streams[0].codec_name, 'vorbis')
      assert.equal(samples.length / 2, n)
    }
  },
)

test('Export: BS.1770-5 997 Hz single-channel level, stereo power and explicit two-pass targets', async () => {
  const { song, sources, left, right } = project(4 * 48000)
  for (let i = 0; i < left.length; i++) left[i] = Math.sin((2 * Math.PI * 997 * i) / song.rate)
  const options: ExportOptions = { format: 'wav', bits: 32 }
  const one = (await renderFile(song, sources, options)).report
  assert.ok(Math.abs(one.lufs + 3.01) < 0.02, String(one.lufs))
  assert.ok(Math.abs(one.rmsDb + 6.0206) < 0.001)
  right.set(left)
  const two = (await renderFile(song, sources, options)).report
  assert.ok(Math.abs(two.lufs) < 0.02)
  assert.ok(Math.abs(two.correlation - 1) < 1e-8)
  const loud = (await renderFile(song, sources, { ...options, loudnessLufs: -23 })).report
  assert.ok(Math.abs(loud.lufs + 23) < 0.001, String(loud.lufs))
  const limited = (await renderFile(song, sources, { ...options, normalizeDb: -1, ceilingDb: -4 })).report
  assert.ok(Math.abs(limited.truePeakDb + 4) < 0.001)
})

test('Export: true-peak limiting keeps sample positions, stereo balance, unity passages and compensated tails', async () => {
  const length = 96017
  const { song, sources, left, right } = project(length)
  left.fill(0.25)
  const impulses = [0, 500, 16383, 16384, 16385, length - 1]
  for (const time of impulses) left[time] = 2
  for (let i = 0; i < length; i++) right[i] = -left[i] * 0.5
  const options: ExportOptions = { format: 'wav', bits: 32, peakMode: 'limit', ceilingDb: -2, releaseMs: 60 }
  const { blob, report } = await renderFile(song, sources, options)
  assert.equal(report.frames, length)
  assert.equal(report.limiter?.delayFrames, 252)
  assert.ok(report.limiter && report.limiter.reductionDb > 7.99)
  assert.ok(report.truePeakDb <= -2 + 1e-6)
  assert.equal(report.clipped, 0)
  const printed = (await decodeFile(blob, 'limited.wav')).pcm.channels
  for (let i = 0; i < length; i++) {
    assert.equal(printed[0][i] > 0.5, impulses.includes(i), 'impulse moved to frame ' + i)
    assert.equal(printed[1][i], -printed[0][i] * 0.5)
  }
  assert.ok(Math.abs(printed[0][78000] - 0.25) < 0.00001)
  const condensed = await renderFile(song, sources, { ...options, range: { start: length - 7, end: length } })
  assert.equal(condensed.report.frames, 7)
  assert.equal((await decodeFile(condensed.blob, 'final.wav')).pcm.channels[0].length, 7)
  await assert.rejects(renderFile(song, sources, { ...options, releaseMs: 0 }), /limiter release/)
})

test('Export: true-peak sidechain controls intersample overload and leaves safe audio bit-identical', async () => {
  const length = 49327
  const { song, sources, left, right } = project(length)
  for (let i = 0; i < length; i++) {
    left[i] = Math.min(1, i / 480, (length - i - 1) / 480) * 1.41 * Math.sin((Math.PI / 2) * i + Math.PI / 4)
    right[i] = 0.12 * Math.cos(i * 0.03)
  }
  const options: ExportOptions = { format: 'wav', bits: 32, ceilingDb: -1, peakMode: 'limit' }
  const limited = await renderFile(song, sources, options)
  assert.ok(limited.report.truePeakDb <= -1 + 1e-6)
  assert.ok(limited.report.limiter && limited.report.limiter.reductionDb > 3.9)
  const rendered = (await decodeFile(limited.blob, 'limited.wav')).pcm.channels
  assert.ok(Math.max(...rendered[0]) < 0.65)
  left.fill(0.1)
  const safe = await renderFile(song, sources, options)
  assert.equal(safe.report.limiter?.reductionDb, 0)
  assert.deepEqual((await decodeFile(safe.blob, 'clean.wav')).pcm.channels, [left, right])
})

test('Export: WAV markers and regions are relative to the selection while BWF timestamps retain project offset', async () => {
  const { song, sources } = project(96000)
  song.markers = [
    { id: 'early', frame: 5, name: 'Before selection' },
    { id: 'start', frame: 24000, name: 'Start' },
    { id: 'region', frame: 48000, end: 84000, name: 'Region β' },
    { id: 'late', frame: 72000, name: 'Excluded end' },
  ]
  const options: ExportOptions = {
    format: 'wav',
    range: { start: 24000, end: 72000 },
    rate: 44100,
    bwf: true,
    bwfOrigin: 48000 * 30,
  }
  const { blob } = await renderFile(song, sources, options)
  const { asset } = await decodeFile(blob, 'range.wav')
  assert.equal(asset.frames, 44100)
  assert.equal(asset.metadata?.timeReference, String(44100 * 30.5))
  assert.equal(asset.metadata?.cueFrames, '0,22050')
  const cues = sourceMarkers(asset.metadata, 44100, 48000, 24000)
  assert.deepEqual(
    cues.map(({ name, frame, end }) => [name, frame, end]),
    [
      ['Start', 24000, undefined],
      ['Region β', 48000, 72000],
    ],
  )
  if (external) {
    const { samples, probe } = await externalDecode(blob)
    assert.equal(samples.length, 44100 * 2)
    assert.equal(probe.format.tags.time_reference, String(44100 * 30.5))
  }
  const plain = await renderFile(song, sources, { ...options, embedMarkers: false })
  assert.equal((await decodeFile(plain.blob, 'range.wav')).asset.metadata?.cueFrames, undefined)
})

test('Export: streamed reverse and warped source matches resident PCM across page and rate boundaries', async () => {
  const { song, sources, left, right, track } = project(80007)
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.round(Math.sin(i * 0.023) * 10000) / 16384
    right[i] = Math.round(Math.cos(i * 0.007) * 3600) / 8192
  }
  const file = recordingWave(sources.pcm)
  const streamed = await streamSource('pcm', file, await inspectPcm(file))
  const flacFile = (await renderFile(song, sources, { format: 'flac', bits: 24 })).blob
  const indexed = (await decodeFlac(flacFile, {}, 4000)).pcm
  assert.ok(indexed.stream)
  indexed.stream.id = 'pcm'
  const clip = track.clips[0]
  if (clip.kind !== 'audio') throw new Error('Expected audio clip')
  clip.reverse = true
  clip.warp = [
    { frame: 0, source: 10 },
    { frame: 21234, source: 37000 },
    { frame: 80007, source: 79990 },
  ]
  const options: ExportOptions = { format: 'wav', bits: 32, rate: 44100, range: { start: 1234, end: 70005 } }
  const reference = (await renderFile(song, sources, options)).blob
  for (const pcm of [streamed, indexed]) {
    const result = await renderFile(song, { pcm }, options)
    assert.deepEqual(await result.blob.arrayBuffer(), await reference.arrayBuffer())
  }
})

test('high-speed stereo mapping from four streamed planes adapts to a two-page cache with live DSP and a release tail', async () => {
  const { song, track } = project(33000)
  const clip = track.clips[0]
  assert.equal(clip.kind, 'audio')
  Object.assign(clip, { speed: 8, channel: 2, channelRight: 3 })
  const channels = Array.from({ length: 4 }, (_, c) =>
    Float32Array.from({ length: 33000 * 8 }, (_, i) =>
      c < 2 ? 0.8 : 0.18 * Math.sin((2 * Math.PI * i * (c === 2 ? 330 : 715)) / 48000),
    ),
  )
  const source = { rate: 48000, channels }
  const wave = recordingWave(source)
  const stream = await streamSource('pcm', wave, await inspectPcm(wave))
  const twoPages = stream.stream!.blockSize * channels.length * 4 * 2
  track.effects = [
    { id: 'shape', type: 'saturation', enabled: true, wet: 0.5, params: { drive: 1, oversample: 2 } },
    { id: 'echo', type: 'delay', enabled: true, wet: 0.27, params: { feedback: 0.25, time: 0.03125 } },
  ]
  const options: ExportOptions = {
    format: 'wav',
    bits: 32,
    rate: 44100,
    range: { start: 1177, end: 31765 },
    tail: true,
  }
  const resident = await renderFile(song, { pcm: source }, options)
  const printed = await renderFile(song, { pcm: stream }, { ...options, cacheBytes: twoPages })
  assert.equal(printed.report.stream?.missingFrames, 0)
  assert.ok(printed.report.stream!.evictions >= 10)
  assert.ok(printed.report.stream!.maxCacheBytes <= twoPages)
  assert.ok(
    Buffer.from(await printed.blob.arrayBuffer()).equals(Buffer.from(await resident.blob.arrayBuffer())),
  )
  await assert.rejects(renderFile(song, { pcm: stream }, { ...options, cacheBytes: twoPages / 4 }), /cache/)
})

test('cue routing, metronome, comparison references and loop controls stay outside the program print', async () => {
  const { song, track, sources, left, right } = project(24576)
  left[0] = 0.125
  right[1724] = -0.377
  const options: ExportOptions = { format: 'wav', bits: 32 }
  const clean = await renderFile(song, sources, options)
  song.loop = { start: 60, end: 990 }
  song.loopEnabled = true
  song.cue = { click: true, gainDb: 6, tracks: { [track.id]: { db: 12, pre: true } } }
  song.references = [{ id: 'aux', assetId: 'unavailable-reference', start: 0, offset: 0, gainDb: 0 }]
  song.clickSettings = { accent: 0, level: 0, highHz: 1400, lowHz: 800, subdivisions: 4 }
  const monitored = await renderFile(song, sources, options)
  assert.deepEqual(await clean.blob.arrayBuffer(), await monitored.blob.arrayBuffer())
})

test(
  'Export: MP3 local decoder CBR mono and VBR stereo retain native channels, samples and timing',
  { skip: !external },
  async () => {
    const { song, sources, left, right } = project(42379)
    for (let i = 0; i < left.length; i++) {
      left[i] = Math.sin(i * 0.027) * 0.4
      right[i] = Math.cos(i * 0.05) * 0.23
    }
    const mono = (await renderFile(song, sources, { format: 'mp3', channels: 1, bitrate: 128, rate: 44100 }))
      .blob
    const opened = await decodeFile(mono, 'mono.mp3')
    assert.equal(opened.asset.channels, 1)
    assert.equal(opened.asset.frames, Math.round((42379 * 44100) / 48000))
    assert.equal(opened.asset.rate, 44100)
    const folder = await mkdtemp(join(tmpdir(), 'mixelry-media-'))
    const path = join(folder, 'vbr.mp3')
    try {
      const input = Float32Array.from({ length: left.length * 2 }, (_, i) =>
        i % 2 ? right[i >> 1] : left[i >> 1],
      )
      const encoded = spawnSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'f32le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-i',
          'pipe:0',
          '-c:a',
          'libmp3lame',
          '-q:a',
          '2',
          path,
        ],
        { input: Buffer.from(input.buffer) },
      )
      assert.equal(encoded.status, 0, encoded.stderr.toString())
      const { readFile } = await import('node:fs/promises')
      const blob = new Blob([Uint8Array.from(await readFile(path))])
      const vbr = await decodeFile(blob, 'vbr.mp3')
      assert.equal(vbr.asset.metadata?.bitrateMode, 'VBR')
      assert.equal(vbr.asset.channels, 2)
      assert.equal(vbr.asset.frames, left.length)
      const { samples } = await externalDecode(blob)
      assert.equal(samples.length, input.length)
      let error = 0
      for (let i = 0; i < samples.length; i++) error += (samples[i] - vbr.pcm.channels[i % 2][i >> 1]) ** 2
      assert.ok(Math.sqrt(error / samples.length) < 1e-5)
    } finally {
      await unlink(path)
      await rmdir(folder)
    }
  },
)

test('dry and unity prints bypass clip automation, macro and VCA faders while honoring explicit clip gain', async () => {
  const { song, sources, track, left, right } = project(1200)
  left.fill(0.125)
  right.fill(-0.125)
  const point = (value: number) => [{ frame: 0, value, curve: 0 }]
  const clip = track.clips[0]
  clip.gainDb = -6
  clip.automation = [{ param: 'gainDb', points: point(-18) }]
  track.macros = [
    {
      id: 'volume',
      name: 'Hot',
      value: 1,
      targets: [
        { param: 'gainDb', amount: 4 },
        { param: 'pan', amount: 0.5 },
      ],
    },
  ]
  song.master.macros = [
    { id: 'master', name: 'Master', value: 1, targets: [{ param: 'gainDb', amount: -6 }] },
  ]
  song.vcas = [
    {
      id: 'vca',
      name: 'Trim',
      gainDb: -2,
      members: [track.id],
      automation: [{ param: 'gainDb', points: point(-8) }],
    },
  ]
  const output = async (settings: Partial<ExportOptions>) => {
    const { blob } = await renderFile(song, sources, { format: 'wav', bits: 32, ...settings })
    return (await decodeFile(blob, 'result')).pcm.channels
  }
  for (const settings of [
    { dry: true, clipGain: false },
    { unity: true, automation: false, pan: false, clipGain: false },
  ]) {
    const [a, b] = await output(settings)
    assert.ok(a.every((x, i) => x === left[i]) && b.every((x, i) => x === right[i]))
  }
  const [dry] = await output({ dry: true })
  assert.ok(Math.abs(dry[0] - 0.125 * 10 ** (-6 / 20)) < 1e-7)
  const [clean] = await output({ master: false, clipGain: false, pan: false, automation: false })
  assert.ok(Math.abs(clean[0] - 0.125 * 10 ** (2 / 20)) < 1e-7)
})
test('selected tracks exclude independent solo-safe sources while retaining sends and return processing', async () => {
  const { song, sources, track, left } = project(1200)
  left[80] = 0.125
  const safe = strip('also', 'audio')
  safe.clips = [{ ...track.clips[0], id: 'other' }]
  safe.soloSafe = true
  const shared = strip('return', 'return')
  shared.effects = [{ id: 'echo', type: 'delay', enabled: true, wet: 1, params: { feedback: 0, time: 0.01 } }]
  track.sends.push({ to: shared.id, pre: true, db: 0 })
  song.tracks.push(safe, shared)
  const { blob } = await renderFile(song, sources, { format: 'wav', bits: 32, trackIds: [track.id] })
  const values = (await decodeFile(blob, 'result')).pcm.channels[0]
  assert.equal(values[80], 0.125)
  assert.equal(values[560], 0.125)
})
test('master input stems with automation, a shared return, VCA and delayed nonlinear group null against pre-master at 44.1 kHz', async () => {
  const { song, sources, track, left, right } = project(47171)
  for (let i = 0; i < left.length; i++) {
    left[i] = 0.09 * Math.sin(i * 0.054)
    right[i] = 0.048 * Math.cos(i * 0.081)
  }
  const b = strip('second', 'audio')
  b.clips = [{ ...track.clips[0], id: 'alternate', gainDb: -4 }]
  const group = strip('group', 'bus'),
    shared = strip('return', 'return')
  group.effects = [
    { id: 'shape', type: 'saturation', enabled: true, wet: 0.65, params: { drive: 4, oversample: 2 } },
  ]
  group.gainDb = -2
  shared.effects = [
    { id: 'echo', type: 'delay', enabled: true, wet: 1, params: { feedback: 0.22, time: 0.031 } },
  ]
  shared.automation = [
    {
      param: 'fx:echo:time',
      points: [
        { frame: 0, value: 0.005, curve: 0 },
        { frame: 37125, value: 0.033, curve: 0 },
      ],
    },
  ]
  track.output = group.id
  track.sends.push({ to: shared.id, pre: true, db: -9 })
  b.sends.push({ to: shared.id, pre: false, db: -6 })
  song.tracks.push(b, group, shared)
  song.vcas = [{ id: 'aux', name: 'VCA', members: [track.id, b.id], gainDb: -4, automation: [] }]
  song.master.effects = [
    { id: 'master-shape', type: 'saturation', enabled: true, wet: 1, params: { drive: 8, oversample: 2 } },
  ]
  const task: Delivery = {
    mode: 'buses',
    span: 'full',
    title: '',
    name: 'Check',
    artist: '',
    cue: false,
    tails: true,
    range: { start: 0, end: left.length },
    ids: [],
  }
  const plan = planDelivery(song, task, { ...defaults, bits: 32, rate: 44100 }, sources)
  assert.equal(plan.files.length, 3)
  const reference = await renderFile(song, sources, { format: 'wav', bits: 32, rate: 44100, master: false })
  const target = (await decodeFile(reference.blob, 'ref')).pcm.channels
  const sum = target.map(() => new Float64Array(reference.report.frames))
  for (const entry of plan.files) {
    const { blob, report } = await renderFile(song, sources, entry.options)
    assert.equal(report.frames, reference.report.frames)
    assert.equal(entry.frames, report.frames)
    const planes = (await decodeFile(blob, 'stem')).pcm.channels
    for (let c = 0; c < 2; c++) for (let i = 0; i < sum[c].length; i++) sum[c][i] += planes[c][i]
  }
  let residual = 0
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < sum[c].length; i++) residual = Math.max(residual, Math.abs(sum[c][i] - target[c][i]))
  assert.ok(residual < 3e-8, 'Maximum residual ' + residual)
})

test('master inputs include direct sends but suppress inaudible sidechain feeds under solo', async () => {
  const { song, sources, track, left } = project(4800)
  left.fill(0.25)
  const target = strip('selected', 'audio')
  const clip = track.clips[0]
  assert.equal(clip.kind, 'audio')
  target.clips = [{ ...clip, id: 'target', gainDb: -6 }]
  target.solo = true
  target.effects = [{ ...fx('compressor'), sidechain: track.id }]
  song.tracks.push(target)
  const task: Delivery = {
    mode: 'buses',
    span: 'full',
    name: 'Inputs',
    title: '',
    artist: '',
    cue: false,
    tails: true,
    range: { start: 0, end: 4800 },
    ids: [],
  }
  async function verify(sidechainOnly: boolean) {
    const settings = { ...defaults, bits: 32 as const }
    const files = planDelivery(song, task, settings, sources).files
    const read = async (options: ExportOptions) =>
      (await decodeFile((await renderFile(song, sources, options)).blob, 'mix')).pcm.channels[0]
    const reference = await read({ format: 'wav', bits: 32, master: false })
    const sum = new Float64Array(reference.length)
    for (const file of files) {
      const stem = await read(file.options)
      if (file.options.masterInput === track.id) {
        if (sidechainOnly) assert.ok(stem.every((x) => x === 0))
        else assert.ok(stem[500] > 0.05)
      }
      for (let i = 0; i < sum.length; i++) sum[i] += stem[i]
    }
    assert.ok(sum.every((v, i) => Math.abs(v - reference[i]) < 4e-8))
  }
  await verify(true)
  target.solo = false
  const bus = strip('group', 'bus')
  song.tracks.push(bus)
  track.output = bus.id
  track.sends.push({ to: song.master.id, pre: true, db: -9 })
  await verify(false)
})
