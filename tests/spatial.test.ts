import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testEffect } from '../scripts/engine-fixtures'
import { head, newTrack, removeTrack, update } from '../src/domain'
import { Renderer } from '../src/engine/render'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { TruePeakDetector } from '../src/media/meter'
import { LevelMeter } from '../src/spatial/mix'
import { decodePcm, inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import {
  channelMask,
  layouts,
  layoutKeys,
  speakers,
  validateSpatial,
  type Speaker,
} from '../src/spatial/model'
import { renderSpatial } from '../src/spatial/render'
import { envelope, unpack } from '../src/storage/archive'
import { validateProject } from '../src/storage/validate'
import { spatialFixture } from './spatial-fixtures'

const masks = [0x33, 0x3f, 0x60f, 0x63f, 0x2d03f, 0x2d63f]
const print = { profileId: 'speaker-map', action: 'bed' } as const
const half = 20 * Math.log10(0.5)

test('multichannel true peak follows the main detector across idle gaps, block boundaries and final sample', async () => {
  const f = await spatialFixture('5.1', 32768)
  f.profile.foldGainDb = 0
  for (const p of f.planes) p.fill(0)
  const y = f.planes[0]
  for (const at of [0, 17, 73, 16382, 32764]) y.set([0.9, 0.9, -0.9, -0.9], at)
  const detector = new TruePeakDetector()
  for (const v of y) detector.interpolate(v)
  const meter = new LevelMeter()
  for (let i = 0; i < y.length; i += 89)
    meter.add(Float64Array.from(y.subarray(i, i + 89)), Math.min(89, y.length - i))
  assert.equal(meter.result().truePeak, detector.flushedPeak())
  const b = await renderSpatial(f.song, f.sources, { ...print, action: 'monitor' })
  assert.ok(b.fold[0].truePeak > 1)
  assert.equal(b.fold[0].over, 0)
  assert.equal(b.levels[0].truePeak, detector.flushedPeak())
  assert.equal(b.fold[0].truePeak, b.levels[0].truePeak)
  assert.equal(b.fold[1].truePeak, 0)
  assert.match(b.warnings.join(' '), /dBTP/)
})

test('the saved stereo confidence file exactly reproduces the bounded fold preview at every print rate', async () => {
  const f = await spatialFixture('7.1.4', 24576)
  for (const rate of [44100, 48000, 88200, 96000]) {
    const selection = { ...print, rate, range: { start: 173, end: f.frames - 73 } }
    const monitor = await renderSpatial(f.song, f.sources, { ...selection, action: 'monitor' })
    const download = await renderSpatial(f.song, f.sources, { ...selection, action: 'fold' })
    const { pcm } = await decodePcm(download.blob!)
    assert.equal((await inspectPcm(download.blob!)).metadata.channelMask, '0x3')
    assert.deepEqual(pcm, monitor.preview)
    assert.deepEqual(download.fold, monitor.fold)
  }
})

test('spatial edits are transparent to stereo comparison state and the fast live mixer path', async () => {
  const f = await spatialFixture('7.1.4')
  const plain = update(f.song, (s) => {
    delete s.spatial
  })
  assert.equal(sameRenderState(plain, f.song), true)
  assert.deepEqual(mixerMoves(plain, f.song), [])
  const a = new Renderer(plain, f.sources),
    b = new Renderer(f.song, f.sources)
  const [l, r, x, y] = Array.from({ length: 4 }, () => new Float32Array(f.frames))
  a.render(l, r)
  b.render(x, y)
  assert.deepEqual(l, x)
  assert.deepEqual(r, y)
})

test('integer TPDF is deterministic across channels and blocks, float never receives dither', async () => {
  const f = await spatialFixture('quad', 17001)
  const render = (bits: 24 | 32, dither: boolean) =>
    renderSpatial(f.song, f.sources, { ...print, bits, dither })
  const a = await render(24, true),
    b = await render(24, true)
  assert.deepEqual(await a.blob!.arrayBuffer(), await b.blob!.arrayBuffer())
  const { pcm } = await decodePcm(a.blob!)
  for (const [k, p] of pcm.channels.entries()) {
    assert.ok(p.some((x, i) => x !== f.planes[k][i]))
    assert.ok(p.every((x, i) => Math.abs(x - f.planes[k][i]) <= 1 / 8388608))
  }
  assert.notDeepEqual(pcm.channels[0].slice(500, 800), pcm.channels[1].slice(500, 800))
  assert.deepEqual((await decodePcm((await render(32, true)).blob!)).pcm.channels, f.planes)
})
for (const [index, layout] of layoutKeys.entries()) {
  test(
    layout +
      ' labels, sample count, channel mask, discrete impulses and peak indices survive float and integer reimport',
    async () => {
      const f = await spatialFixture(layout)
      const order = layouts[layout]
      assert.equal(channelMask(layout), masks[index])
      const bits = order.map((key) => speakers[key][0])
      assert.deepEqual(
        bits,
        [...bits].sort((a, b) => a - b),
      )
      f.track.pan = 1
      f.track.polarity = true
      f.track.gainDb = half
      f.song.master.gainDb = -28
      f.clip.channel = 2
      f.clip.channelRight = 3
      const original = structuredClone(f.song)
      for (const depth of [24, 32] as const) {
        const b = await renderSpatial(f.song, f.sources, { ...print, bits: depth })
        assert.equal(b.frames, f.frames)
        assert.equal(b.bytes, b.blob!.size)
        const info = await inspectPcm(b.blob!)
        assert.equal(info.channels, order.length)
        assert.equal(info.frames, f.frames)
        assert.equal(info.metadata.channelMask, '0x' + masks[index].toString(16))
        assert.equal(info.bits, depth)
        const decoded = await decodePcm(b.blob!)
        assert.deepEqual(decoded.pcm.channels, f.planes)
        for (const [c, m] of b.levels.entries()) {
          assert.equal(m.peak, (c + 1) / 32)
          assert.equal(m.peakAt, 37 + c * 41)
          assert.equal(m.over, 0)
          assert.ok(Math.abs(m.rms - Math.sqrt((1.25 * m.peak * m.peak) / f.frames)) < 1e-13)
        }
      }
      assert.deepEqual(f.song, original)
    },
  )
}

test('each fold speaker sends to the correct side with trim, center splits and LFE stays isolated', async () => {
  const f = await spatialFixture()
  f.profile.foldGainDb = half
  const { preview, fold } = await renderSpatial(f.song, f.sources, { ...print, action: 'monitor' })
  const k = Math.SQRT1_2
  const pairs = [
    [1, 0],
    [0, 1],
    [k, k],
    [0, 0],
    [k, 0],
    [0, k],
    [k, 0],
    [0, k],
    [0.5, 0],
    [0, 0.5],
    [0.5, 0],
    [0, 0.5],
  ]
  for (const [c, row] of pairs.entries())
    for (const [side, weight] of row.entries()) {
      const peak = Math.fround((weight * (c + 1)) / 64)
      assert.equal(preview!.channels[side][37 + c * 41], peak)
      assert.equal(preview!.channels[side][f.frames - 1 - c * 23], -peak / 2 || 0)
    }
  for (const [side, level] of fold.entries())
    assert.equal(Math.fround(level.peak), Math.max(...preview!.channels[side]))
})

test('stereo inserts, bus gain, master, track, mid, side and discrete planes all agree at unequal latencies', async () => {
  const f = await spatialFixture('7.1')
  const bus = newTrack('bus', 'Submix')
  bus.gainDb = half
  f.track.gainDb = half
  f.track.output = bus.id
  f.track.effects = [testEffect('limiter', { threshold: 0, lookahead: 4 })]
  f.song.master.effects = [{ ...testEffect('limiter', { threshold: 0, lookahead: 15 }), id: 'last' }]
  f.song.master.gainDb = half
  f.song.tracks.push(bus)
  f.song.cue = { gainDb: 12, click: true, tracks: { [f.track.id]: { db: 18, pre: true } } }
  f.profile.routes[0].signal = 'left'
  f.profile.routes[1].signal = 'right'
  Object.assign(f.profile.routes[2], { trackId: bus.id, signal: 'left' })
  Object.assign(f.profile.routes[3], { trackId: 'master', signal: 'right' })
  Object.assign(f.profile.routes[4], { signal: 'mid', polarity: true })
  Object.assign(f.profile.routes[5], { signal: 'side', gainDb: half })
  const { blob } = await renderSpatial(f.song, f.sources, print)
  const { pcm } = await decodePcm(blob!)
  for (let i = 0; i < f.frames; i++) {
    const L = f.planes[0][i],
      R = f.planes[1][i]
    const expected = [L / 2, R / 2, L / 4, R / 8, -(L + R) / 4, (L - R) / 8, f.planes[6][i], f.planes[7][i]]
    for (let c = 0; c < 8; c++)
      assert.ok(Math.abs(pcm.channels[c][i] - expected[c]) < 1e-7, 'Plane ' + c + ' at ' + i)
  }
})

test('multiple taps, odd block lengths, seeks and legacy individual capture never affect stereo output', async () => {
  const f = await spatialFixture()
  f.song.master.effects = [testEffect('limiter', { threshold: 0, lookahead: 12 })]
  const a = new Renderer(f.song, f.sources),
    b = new Renderer(f.song, f.sources)
  const l: number[] = [],
    r: number[] = []
  a.captureMany(
    new Map([
      [
        f.track.id,
        (x, y, n) => {
          for (let i = 0; i < n; i++) l.push(x[i])
        },
      ],
      [
        'master',
        (x, y, n) => {
          for (let i = 0; i < n; i++) r.push(y[i])
        },
      ],
    ]),
  )
  for (const start of [0, 37, 1920, 0]) {
    a.seek(start)
    b.seek(start)
    l.length = r.length = 0
    let offset = 0
    for (const count of [1, 13, 128, 409, 1024]) {
      const [u, v, w, z] = Array.from({ length: 4 }, () => new Float32Array(count))
      a.render(u, v)
      b.render(w, z)
      assert.deepEqual(u, w)
      assert.deepEqual(v, z)
      assert.deepEqual(Float32Array.from(l.slice(offset)), w)
      assert.deepEqual(Float32Array.from(r.slice(offset)), z)
      offset += count
    }
  }
  assert.throws(() => a.captureMany(new Map()), /before rendering/)
  a.capture()
  a.render(new Float32Array(53), new Float32Array(53))
  assert.equal(l.length, 1575)
})

test('post-fader solo cannot leak a detector-only or muted discrete source, empty maps are diagnosed', async () => {
  const f = await spatialFixture()
  const other = newTrack('audio', 'Solo')
  other.solo = true
  other.effects = [{ ...testEffect('compressor', {}), sidechain: f.track.id }]
  f.song.tracks.push(other)
  f.profile.routes[0].signal = 'left'
  await assert.rejects(renderSpatial(f.song, f.sources, print), /No active spatial sources/)
  f.profile.routes[1].trackId = 'master'
  f.profile.routes[1].signal = 'left'
  const result = await renderSpatial(f.song, f.sources, print)
  assert.ok(result.levels.every((m) => !m.peak))
  assert.match(result.warnings.join(' '), /solo/)
  f.profile.routes = []
  await assert.rejects(renderSpatial(f.song, f.sources, print), /No active/)
})

test('reverse, fades, clip automation and fractional source rates survive streamed plane pairing, selection and tiny cache', async () => {
  const f = await spatialFixture('5.1', 120000, 6, 96000)
  for (const [i, y] of f.planes.entries())
    for (let j = 0; j < y.length; j++) y[j] = Math.sin(j * (i + 1) * 0.014) * 0.08
  const src = recordingWave(f.pcm)
  const stream = await streamSource(f.asset.id, src, await inspectPcm(src))
  Object.assign(f.clip, {
    reverse: true,
    fadeIn: 1456,
    fadeOut: 930,
    automation: [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -6, curve: 0 },
          { frame: 59123, value: 0, curve: 0 },
        ],
      },
    ],
  })
  const settings = { ...print, rate: 44100, range: { start: 433, end: 59621 } }
  const a = await renderSpatial(f.song, f.sources, settings)
  const cacheBytes = 16384 * 4 * 6 * 2
  const b = await renderSpatial(f.song, { [f.asset.id]: stream }, { ...settings, cacheBytes })
  assert.ok(b.cacheBytes > 0 && b.cacheBytes <= cacheBytes)
  assert.deepEqual(await a.blob!.arrayBuffer(), await b.blob!.arrayBuffer())
  assert.ok(a.levels.every((m) => m.peak > 0.04))
})

test('profile validation, undo source integrity, track removal and portable archive keep references exact', async () => {
  const f = await spatialFixture()
  validateProject(f.project)
  for (const change of [
    { trackId: 'missing' },
    { signal: -1 },
    { signal: 0.5 },
    { signal: 32 },
    { signal: '__proto__' },
    { signal: 0, trackId: 'master' },
    { gainDb: Infinity },
    { gainDb: -97 },
    { muted: 3 },
    { to: 'HQ' as Speaker },
    { id: 'send-1' },
  ]) {
    const edited = structuredClone(f.project)
    Object.assign(head(edited).song.spatial![0].routes[0], change)
    assert.throws(() => validateProject(edited))
  }
  for (const layout of ['__proto__', 'stereo', 'quad']) {
    const invalid = structuredClone(f.song)
    Object.assign(invalid.spatial![0], { layout })
    assert.throws(() => validateSpatial(invalid))
  }
  const without = update(f.song, (s) => removeTrack(s, f.track.id))
  assert.equal(without.spatial![0].routes.length, 0)
  assert.equal(f.song.spatial![0].routes.length, 12)
  for (const version of [1, 2] as const) {
    const reopened = await unpack(new Blob([...envelope(f.project, true, version), f.blob]))
    const snapshot = head(reopened.project).song
    assert.deepEqual(snapshot.spatial, f.song.spatial)
    const bed = await renderSpatial(snapshot, f.sources, print)
    assert.deepEqual((await decodePcm(bed.blob!)).pcm.channels, f.planes)
  }
})

test('missing planes, overload, cancellation, write failures, float headroom and monitor duration have explicit outcomes', async () => {
  const f = await spatialFixture()
  await assert.rejects(renderSpatial(f.song, {}, print), /Missing source/)
  f.profile.routes[0].signal = 15
  await assert.rejects(renderSpatial(f.song, f.sources, print), /Media channel 16/)
  f.profile.routes[0].signal = 11
  f.profile.routes[0].gainDb = 18
  f.profile.foldGainDb = 0
  const hot = await renderSpatial(f.song, f.sources, print)
  assert.ok(hot.levels[0].peak > 1 && hot.fold[0].over > 0)
  assert.ok((await decodePcm(hot.blob!)).pcm.channels[0].some((v) => v > 1))
  await assert.rejects(renderSpatial(f.song, f.sources, { ...print, bits: 24 }), /0 dBFS/)
  await assert.rejects(
    renderSpatial(f.song, f.sources, { ...print, action: 'monitor', range: { start: 0, end: 121 * 48000 } }),
    /two minutes/,
  )
  const pending = new AbortController()
  let writes = 0
  await assert.rejects(
    renderSpatial(f.song, f.sources, print, { signal: pending.signal }, async () => {
      writes++
      pending.abort()
    }),
    { name: 'AbortError' },
  )
  assert.equal(writes, 1)
  await assert.rejects(
    renderSpatial(f.song, f.sources, print, {}, async () => {
      throw Error('Full')
    }),
    /Full/,
  )
})
