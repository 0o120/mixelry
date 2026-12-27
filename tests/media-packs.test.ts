import { strict as assert } from 'node:assert'
import test from 'node:test'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { fontFixture, sfzFixture } from '../scripts/media-pack-fixtures'
import { importFont, listFont } from '../src/media/packs/sf2'
import { importSfz, localPath } from '../src/media/packs/sfz'
import { exportPack, importPack } from '../src/media/packs/archive'
import type { Pack, SourceFile } from '../src/media/packs/types'
import { recordingWave } from '../src/media/pcm'
import { decodeFile } from '../src/media/decode'
import { Renderer } from '../src/engine/render'
import { midiClip, newTrack, songTemplate } from '../src/domain'

function source(name: string, data: Blob | Uint8Array | string): SourceFile {
  return {
    name,
    path: name,
    blob: data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : data.slice()]),
  }
}
function signals() {
  return [997, 1709].map((f, i) => {
    const samples = Float32Array.from(
      { length: 8192 },
      (_, n) => 0.25 * Math.sin((2 * Math.PI * f * n) / 48000),
    )
    return source(i ? 'Signal B.wav' : 'Signal A.wav', recordingWave({ rate: 48000, channels: [samples] }))
  })
}
function print(pack: Pack, velocity: number, duration = 960) {
  const song = songTemplate()
  const track = newTrack('instrument', pack.credit.name)
  track.instrument = pack.instrument
  const clip = midiClip(song, 0, 'Test')
  clip.notes.push({ id: 'note', tick: 0, pitch: 60, duration, velocity })
  track.clips.push(clip)
  song.tracks.push(track)
  const sources = Object.fromEntries(pack.files.map((file) => [file.asset.id, file.pcm]))
  const engine = new Renderer(song, sources)
  const left = new Float32Array(12000),
    right = new Float32Array(12000)
  engine.render(left, right)
  return [left, right]
}

test('SFZ percussion regions keep one-shot playback distinct from a gated sample in the same bank', async () => {
  const definition = [
    '<global> ampeg_release=0.002',
    '<region> key=60 hivel=76 loop_mode=one_shot sample=Signal A.wav',
    '<region> key=60 lovel=77 loop_mode=no_loop sample=Signal B.wav',
  ].join('\n')
  const bank = await importSfz(source('Drum.sfz', definition), signals())
  assert.equal(bank.instrument.params.oneShot, 1)
  assert.equal(bank.instrument.layers?.[0].params.oneShot, undefined)
  assert.equal(bank.warnings.length, 0)
  const [strike] = print(bank, 76, 1)
  const [gated] = print(bank, 77, 1)
  assert.ok(strike.subarray(6000, 8192).some((x) => Math.abs(x) > 0.05))
  assert.ok(gated.subarray(256).every((x) => x === 0))
})

test('mapped native sampler channels round-trip and unavailable pairs fail before export', async () => {
  const channels = [73, 107, 131, 211].map((hz) =>
    Float32Array.from({ length: 8192 }, (_, i) => 0.125 * Math.sin((2 * Math.PI * i * hz) / 48000)),
  )
  const wave = recordingWave({ rate: 48000, channels })
  const file = await decodeFile(wave, 'Planes.wav')
  const assetId = file.asset.id
  const zone = { assetId, root: 60, low: 60, high: 60, channel: 3, channelRight: 1 }
  const request = {
    credit: { name: 'Planes', author: 'mixelry', license: 'Generated signals', origin: 'test' },
    instrument: { type: 'sampler', params: {}, zones: [zone] },
    samples: new Map([[assetId, wave]]),
    names: { [assetId]: 'Planes.wav' },
  }
  const restored = await importPack(source('planes.mxpack', await exportPack(request)))
  assert.deepEqual(restored.instrument, request.instrument)
  assert.deepEqual(restored.files[0].pcm.channels, channels)
  const [left, right] = print(restored, 100)
  const frequency = (signal: Float32Array) => {
    const crossings: number[] = []
    for (let i = 48; i < 8000; i++)
      if (signal[i - 1] < 0 && signal[i] >= 0) crossings.push(i - signal[i] / (signal[i] - signal[i - 1]))
    return (48000 * (crossings.length - 1)) / (crossings.at(-1)! - crossings[0])
  }
  assert.ok(Math.abs(frequency(left) - 211) < 0.02)
  assert.ok(Math.abs(frequency(right) - 107) < 0.02)
  zone.channelRight = 4
  await assert.rejects(exportPack(request), /channel mapping/)
  zone.channelRight = zone.channel
  await assert.rejects(exportPack(request), /channel mapping/)
})

for (const bits of [16, 24] as const) {
  test(
    'SoundFont ' +
      bits +
      ': selective PCM extraction, global generators, velocity regions, loops, pitch and pan',
    async () => {
      const bank = source('measurement.sf2', fontFixture(bits))
      const summary = await listFont(bank)
      assert.deepEqual(
        summary.presets.map((p) => [p.bank, p.program, p.name]),
        [
          [0, 0, 'Velocity lab'],
          [1, 12, 'Stereo lab'],
        ],
      )
      assert.equal(summary.sampleCount, 2)
      assert.equal(summary.depth, bits)
      const pack = await importFont(bank, 0)
      assert.equal(pack.files.length, 2)
      assert.equal(pack.credit.author, 'mixelry')
      assert.equal(pack.credit.license, 'Generated signals')
      assert.equal(pack.files[0].asset.bits, bits)
      assert.equal(pack.files[0].pcm.channels[0][0], bits === 24 ? 90 / 2 ** 23 : 0)
      assert.equal(pack.files[1].pcm.channels[0][0], (8300 * 256 + (bits === 24 ? 185 : 0)) / 2 ** 23)
      const [a, b] = pack.instrument.zones!
      assert.equal(a.root, 60)
      assert.equal(a.tune, 7)
      assert.equal(b.tune, 15)
      assert.equal(a.gainDb, -6)
      assert.equal(a.low, 60)
      assert.equal(a.high, 72)
      assert.equal(a.maxVelocity, 63)
      assert.equal(b.minVelocity, 64)
      assert.equal(a.loopStart, 64)
      assert.equal(a.loopEnd, 4000)
      const [quietL, quietR] = print(pack, 63)
      assert.ok(
        quietL.slice(8000).some((v) => v > 0.01),
        'low-velocity sample continues its loop',
      )
      assert.ok(quietR.every((v) => v === 0))
      const [loudL, loudR] = print(pack, 64)
      assert.ok(loudL.every((v) => v === 0))
      assert.ok(loudR.some((v) => v > 0.01))
      assert.ok(
        loudR.slice(8000).every((v) => v === 0),
        'unlooped sample finishes',
      )
      const layered = await importFont(bank, 1)
      assert.equal(layered.instrument.layers?.length, 1)
      assert.equal(layered.instrument.zones![0].root, 69)
      assert.equal(layered.instrument.zones![0].tune, -1193)
      for (const channel of print(layered, 100)) assert.ok(channel.some((v) => v > 0.01))
    },
  )
}

test('SoundFont rejects malformed chunk bounds, missing samples, invalid loops and ROM-only data', async () => {
  const original = fontFixture()
  await assert.rejects(listFont(source('bad.sf2', original.subarray(0, -5))), /Truncated/)
  await assert.rejects(importFont(source('bad.sf2', original), 6), /existing/)
  const rom = Buffer.from(original)
  rom.writeUInt16LE(0x8001, rom.indexOf('shdr') + 8 + 44)
  await assert.rejects(importFont(source('rom.sf2', rom), 0), /ROM-only/)
  const overrun = Buffer.from(original)
  overrun.writeUInt32LE(8000000, overrun.indexOf('shdr') + 8 + 24)
  await assert.rejects(importFont(source('overflow.sf2', overrun), 0), /PCM pool/)
  const loop = Buffer.from(original)
  loop.writeUInt32LE(6000, loop.indexOf('shdr') + 8 + 32)
  await assert.rejects(importFont(source('loop.sf2', loop), 0), /loop points/)
  const missing = Buffer.from(original)
  const pointer = missing.indexOf(Buffer.from([53, 0, 0, 0]), missing.indexOf('igen'))
  missing.writeUInt16LE(0xfffe, pointer + 2)
  await assert.rejects(importFont(source('missing.sf2', missing), 0), /missing sample/)
})

test('SFZ imports inherited controls, symbolic notes, filenames with spaces, robin ordering and inclusive end points', async () => {
  const pack = await importSfz(source('zones.sfz', sfzFixture), signals())
  const zones = pack.instrument.zones!
  assert.equal(pack.files.length, 2)
  assert.equal(zones.length, 3)
  assert.deepEqual(
    zones.map((z) => z.low),
    [60, 60, 61],
  )
  assert.deepEqual(
    zones.map((z) => z.high),
    [60, 60, 62],
  )
  assert.equal(zones[0].roundRobin, 1)
  assert.equal(zones[1].roundRobin, 2)
  assert.equal(zones[0].pan, -1)
  assert.equal(zones[2].end, 400)
  assert.equal(zones[2].loopEnd, 300)
  assert.equal(pack.instrument.params.sustain, 0.8)
  assert.equal(pack.instrument.params.attack, 0.002)
  assert.equal(pack.warnings.length, 0)
})

test('SFZ reads only selected sibling files and rejects conditional directives and ambiguous names', async () => {
  for (const path of [
    '../a.wav',
    'C:\\a.wav',
    '\\\\server\\folder',
    '/sample.wav',
    'https://server/sample.wav',
    'data:audio/wav',
    'a/$macro.wav',
  ])
    assert.throws(() => localPath(path))
  const files = signals()
  const read = (text: string) => importSfz(source('zones.sfz', text), files)
  await assert.rejects(read('#include "subfolder/file.sfz"'), /preprocessor/)
  await assert.rejects(read('<region> sample=http://example.invalid/a.wav'), /relative/)
  await assert.rejects(read('<region> sample=missing.wav'), /missing sample/)
  await assert.rejects(read('<region> sample=Signal A.wav locc1=50'), /conditional/)
  await assert.rejects(read('<region> sample=Signal A.wav seq_length=3 seq_position=1'), /sequence position/)
  await assert.rejects(
    importSfz(source('zones.sfz', '<region> sample=Signal A.wav'), [files[0], files[0]]),
    /Multiple selected/,
  )
})

test('Portable instrument packs preserve every source, layer, region and rendered sample after independent re-import', async () => {
  const pack = await importFont(source('test.sf2', fontFixture()), 1)
  const { credit, instrument } = pack
  const samples = new Map(pack.files.map((f) => [f.asset.id, f.blob]))
  const names = Object.fromEntries(pack.files.map((f) => [f.asset.id, f.asset.name]))
  const blob = await exportPack({ credit, instrument, samples, names })
  const result = await importPack(source('copy.mxpack', blob))
  assert.deepEqual(result.credit, credit)
  assert.deepEqual(result.instrument, instrument)
  assert.deepEqual(print(result, 95), print(pack, 95))
  const corrupted = new Uint8Array(await blob.arrayBuffer())
  const marker = Buffer.from(corrupted).indexOf('RIFF')
  assert.ok(marker > 0)
  corrupted[marker + 58] ^= 1
  await assert.rejects(importPack(source('corrupt.mxpack', corrupted)))
  await assert.rejects(importPack(source('short.mxpack', blob.slice(0, -2))))
  samples.set(pack.files[0].asset.id, pack.files[1].blob)
  await assert.rejects(exportPack({ credit, instrument, samples, names }), /changed/)
})

test('Instrument ZIP staging rejects path traversal and unrecognized entries', async () => {
  const zip = new ZipWriter<Blob>(new BlobWriter(), { level: 0, useWebWorkers: false })
  await zip.add('manifest.json', new TextReader('{}'))
  await zip.add('../sample.wav', new TextReader('audio'))
  await assert.rejects(importPack(source('escape.mxpack', await zip.close())), /path/)
})
