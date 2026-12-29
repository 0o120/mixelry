import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { decodePcm, inspectPcm } from '../src/media/pcm'
import { admHeader } from '../src/spatial/adm'
import { elevatedGains } from '../src/spatial/height'
import {
  layouts,
  objectLayouts,
  validateSpatial,
  type Layout,
  type SpatialObject,
} from '../src/spatial/model'
import { azimuthAt, horizontalGains, motionBlocks } from '../src/spatial/motion'
import { renderSpatial } from '../src/spatial/render'
import { spatialFixture } from './spatial-fixtures'

const adm = { profileId: 'speaker-map', action: 'adm' } as const
const host: Partial<Record<Layout, string>> = {
  '5.1': '0+5+0',
  '7.1': '0+7+0',
  '5.1.4': '4+5+0',
  '7.1.4': '4+7+0',
}

async function motion(layout: Layout, frames = 48001) {
  const count = layouts[layout].length
  const f = await spatialFixture(layout, frames, count + 1)
  const signal = f.planes[count]
  for (let i = 0; i < frames; i++) signal[i] = (((i * 157) % 31) - 15) / 256
  const obj: SpatialObject = {
    id: 'moving',
    trackId: f.track.id,
    signal: count,
    gainDb: 0,
    name: 'Probe α & <x> "test"',
    points: [
      { frame: 0, azimuth: 30 },
      { frame: 7680, azimuth: 0 },
      { frame: 13333, azimuth: -30 },
      { frame: 21577, azimuth: -110 },
      { frame: 31991, azimuth: 110 },
      { frame: 42241, azimuth: 30 },
    ],
  }
  f.profile.name = 'Programme & room'
  f.profile.objects = [obj]
  return { ...f, obj, signal }
}

test('horizontal point source gains have unit power, no LFE and cross the rear on the short arc', () => {
  for (const layout of objectLayouts)
    for (let angle = -180; angle <= 180; angle++) {
      const gains = horizontalGains(layout, angle)
      assert.ok(Math.abs(Math.hypot(...gains) - 1) < 1e-13)
      assert.equal(gains[3], 0)
      assert.ok(gains.every((v) => v >= 0 && Number.isFinite(v)))
    }
  const path = [
    { frame: 70, azimuth: 150 },
    { frame: 170, azimuth: -150 },
  ]
  assert.equal(azimuthAt(path, 0), 150)
  assert.equal(azimuthAt(path, 120), 180)
  assert.equal(azimuthAt(path, 220), -150)
  const segments = motionBlocks(path, 100, 50, 100, 48000)
  assert.equal(segments[0].azimuth, 168)
  assert.equal(segments.at(-1)!.azimuth, -162)
  assert.equal(segments.at(-1)!.end, 100)
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i].start, segments[i - 1].end)
})

test('BW64 stores isolated bed + mono signals, exact sizes, UTF-8 XML, UID mapping, frame padding and long durations', async () => {
  const f = await motion('5.1')
  const result = await renderSpatial(f.song, f.sources, adm)
  const bytes = Buffer.from(await result.blob!.arrayBuffer())
  assert.equal(bytes.toString('ascii', 0, 4), 'BW64')
  assert.equal(bytes.toString('ascii', 12, 16), 'ds64')
  assert.equal(bytes.readBigUInt64LE(20), BigInt(bytes.length - 8))
  assert.equal(bytes.readBigUInt64LE(28), BigInt(7 * 3 * f.frames))
  assert.equal(bytes.readBigUInt64LE(36), 0n)
  assert.equal(bytes.readUInt16LE(56), 1)
  assert.equal(bytes.toString('ascii', 72, 76), 'chna')
  assert.equal(bytes.readUInt16LE(80), 7)
  assert.equal(bytes.readUInt16LE(82), 7)
  assert.equal(bytes.toString('ascii', 84 + 6 * 40 + 2, 84 + 6 * 40 + 14), 'ATU_00000007')
  assert.equal(bytes.toString('ascii', 84 + 6 * 40 + 14, 84 + 6 * 40 + 28), 'AT_00031001_01')
  assert.equal(bytes.toString('ascii', 84 + 6 * 40 + 28, 84 + 6 * 40 + 39), 'AP_00031001')
  const xmlAt = 84 + 40 * 7
  assert.equal(bytes.toString('ascii', xmlAt, xmlAt + 4), 'axml')
  const xml = bytes.toString('utf8', xmlAt + 8, xmlAt + 8 + bytes.readUInt32LE(xmlAt + 4))
  assert.ok(xml.includes('Probe α &amp; &lt;x&gt; &quot;test&quot;'))
  assert.ok(!xml.includes(f.track.id) && !xml.includes(f.asset.id))
  assert.ok(xml.includes('duration="00:00:01.000020833"'))
  const info = await inspectPcm(result.blob!)
  assert.equal(info.frames, f.frames)
  assert.equal(info.channels, 7)
  assert.equal(info.bits, 24)
  assert.equal(bytes.length, info.offset + f.frames * 21 + 1)
  assert.equal(bytes.at(-1), 0)
  const decoded = await decodePcm(result.blob!)
  assert.deepEqual(decoded.pcm.channels, f.planes)
  const long = Buffer.from(admHeader('Long', '7.1.4', [], 48000 * 4 * 3600))
  assert.equal(long.readBigUInt64LE(28), BigInt(48000 * 4 * 3600 * 12 * 3))
})

test('invalid object data, incompatible format, hidden objects and trim windows all have explicit behavior', async () => {
  const f = await motion('5.1')
  await assert.rejects(renderSpatial(f.song, f.sources, { ...adm, bits: 32 }), /24-bit/)
  await assert.rejects(renderSpatial(f.song, f.sources, { ...adm, rate: 44100 }), /48 kHz/)
  const range = { start: 3137, end: 11992 }
  const cut = await renderSpatial(f.song, f.sources, { ...adm, range })
  const data = await decodePcm(cut.blob!)
  assert.deepEqual(data.pcm.channels[6], f.signal.slice(range.start, range.end))
  f.obj.muted = true
  const muted = await renderSpatial(f.song, f.sources, adm)
  assert.equal((await inspectPcm(muted.blob!)).channels, 6)
  assert.ok(!Buffer.from(await muted.blob!.arrayBuffer()).includes('Probe'))
  for (const bad of [
    { points: [] },
    { name: '' },
    { points: [{ frame: 0, azimuth: -181 }] },
    {
      points: [
        { frame: 0, azimuth: 0 },
        { frame: 0, azimuth: 1 },
      ],
    },
    { id: 'send-1' },
    { signal: 39 },
  ]) {
    const g = structuredClone(f.song)
    Object.assign(g.spatial![0].objects![0], bad)
    assert.throws(() => validateSpatial(g))
  }
})

test('nominal upper hemispheres have no gaps, negative lobes, nonfinite values or LFE energy', () => {
  for (const layout of ['5.1.4', '7.1.4'] as const) {
    for (let angle = -180; angle <= 180; angle++)
      for (let elevation = 0; elevation <= 90; elevation++) {
        const gains = elevatedGains(layout, angle, elevation)
        assert.ok(Math.abs(Math.hypot(...gains) - 1) < 1e-12)
        assert.equal(gains[3], 0)
        assert.ok(gains.every((v) => v >= 0 && Number.isFinite(v)))
        if (!elevation) {
          const expected = horizontalGains(layout, angle)
          assert.ok(gains.every((v, i) => Math.abs(v - expected[i]) < 1e-12))
        }
        if (elevation === 90) for (const v of gains.slice(-4)) assert.ok(Math.abs(v - 0.5) < 1e-12)
      }
  }
})
const folder = 'artifacts/comp-tools/probe'
test('transferred writes keep the exact file positions including odd 24-bit payload padding', async () => {
  const f = await motion('5.1')
  for (const action of ['adm', 'bed'] as const) {
    const request = { ...adm, action }
    const expected = await renderSpatial(f.song, f.sources, request)
    let offset = 0
    const pieces: Uint8Array<ArrayBuffer>[] = []
    const saved = await renderSpatial(f.song, f.sources, request, {}, async (data, position) => {
      assert.equal(position, offset)
      offset += data.length
      pieces.push(structuredClone(data, { transfer: [data.buffer] }))
      assert.equal(data.length, 0)
    })
    assert.equal(saved.bytes, offset)
    assert.equal(saved.blob, undefined)
    assert.equal(offset, expected.blob!.size)
    assert.deepEqual(await new Blob(pieces).arrayBuffer(), await expected.blob!.arrayBuffer())
  }
})
for (const layout of objectLayouts)
  test(
    'EBU EAR independently renders ' + layout + ' bed and moving object trajectory',
    { skip: process.env.MX_SPATIAL_EAR !== '1' },
    async () => {
      mkdirSync(folder, { recursive: true })
      const f = await motion(layout)
      if (layout.endsWith('.4'))
        f.obj.points.forEach((p, i) => {
          p.elevation = [0, 13, 30, 68, 90, 17][i]
        })
      f.profile.objects!.push({
        ...f.obj,
        id: 'second',
        name: 'Orbit',
        polarity: true,
        gainDb: 20 * Math.log10(0.5),
        points: Array.from({ length: 24 }, (_, i) => ({
          frame: i * 2000,
          azimuth: ((i * 47 + 25) % 360) - 180,
          elevation: layout.endsWith('.4') ? (i * 17) % 45 : 0,
        })),
      })
      const input = folder + '/' + layout + '.wav',
        output = folder + '/' + layout + '-ear.wav'
      const bw64 = await renderSpatial(f.song, f.sources, adm)
      const reference = await renderSpatial(f.song, f.sources, { ...adm, action: 'bed' })
      const bed = (await decodePcm(reference.blob!)).pcm
      writeFileSync(input, new Uint8Array(await bw64.blob!.arrayBuffer()))
      const cmd = spawnSync(
        'python',
        [
          '-I',
          '-S',
          '-B',
          '-c',
          "import sys;sys.path.insert(0,'artifacts/comp-tools/ear');from ear.cmdline.render_file import main;main()",
          '--strict',
          '--fail-on-overload',
          '-s',
          host[layout]!,
          input,
          output,
        ],
        { encoding: 'utf8', windowsHide: true },
      )
      if (cmd.error) throw cmd.error
      assert.equal(cmd.status, 0, cmd.stderr)
      const out = await decodePcm(new Uint8Array(readFileSync(output)))
      assert.equal(out.pcm.channels.length, bed.channels.length)
      const order = layout.startsWith('7')
        ? [0, 1, 2, 3, 6, 7, 4, 5, 8, 9, 10, 11]
        : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
      let peak = 0,
        square = 0,
        at = 0
      for (const [ch, plane] of out.pcm.channels.entries()) {
        const target = bed.channels[order[ch]]
        assert.equal(plane.length, f.frames)
        for (let i = 0; i < plane.length; i++) {
          const err = Math.abs(plane[i] - target[i])
          square += err * err
          if (err > peak) {
            peak = err
            at = i
          }
        }
      }
      const rms = Math.sqrt(square / (f.frames * bed.channels.length))
      console.log(layout, { peak, rms, at, bits: out.bits })
      assert.ok(peak < 4e-7)
    },
  )
