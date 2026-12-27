import assert from 'node:assert/strict'
import test from 'node:test'
import { Spectrum, Transform } from '../src/analysis/fft'
import { spectrum, type TileRequest } from '../src/analysis/spectrum'
import { fixture, compare, percentile } from '../scripts/accel-fixtures'
import { planGeometry, shader } from '../src/analysis/gpu/kernel'
import { bandsFor, coefficients, reliableTile, SCRATCH_LIMIT, tilePlan } from '../src/analysis/gpu/plan'
import { matchedCpu } from '../src/analysis/gpu/packed'
import { eligible, waitForSetup } from '../src/analysis/gpu/policy'

test('GPU geometry maintains power-of-two partitions and bounded workgroup storage', () => {
  for (const memory of [16384, 32768]) {
    for (let size = 64; size <= 32768; size *= 2) {
      const plan = planGeometry(size, memory)
      assert.ok(plan.leaf * 8 <= memory)
      assert.ok(plan.threads <= 256)
      assert.equal(plan.leaf * plan.groups, size)
      assert.equal(plan.merges.at(-1) ?? plan.leaf, size)
      assert.equal(plan.merges.length, Math.log2(plan.groups))
      const code = shader(size, memory)
      assert.equal((code.match(/@compute/g) ?? []).length, plan.merges.length ? plan.merges.length + 2 : 1)
      assert.match(code, /workgroupBarrier/)
      assert.doesNotMatch(code, /NaN|Infinity/)
    }
  }
  assert.throws(() => planGeometry(3))
  assert.throws(() => planGeometry(1000))
  assert.throws(() => planGeometry(65536))
  assert.throws(() => planGeometry(1024, 1024))
})

test('complex stereo packing reproduces both independently normalized channel powers', () => {
  for (const window of ['Hann', 'Hamming', 'Blackman', 'Rectangular'] as const) {
    for (const signal of ['noise', 'impulses', 'sine', 'edges', 'antiphase', 'silence'] as const) {
      const n = 1024
      const { region } = fixture({ fft: n, columns: 20, signal })
      const [a, b] = region.pcm.channels
      const plan = new Spectrum(n, window)
      const expected = new Float64Array(n / 2 + 1)
      plan.transform(a, 5)
      plan.addPower(expected, 0.5)
      plan.transform(b, 5)
      plan.addPower(expected, 0.5)
      const r = Float64Array.from(plan.window, (w, i) => w * a[i + 5])
      const q = Float64Array.from(plan.window, (w, i) => w * b[i + 5])
      new Transform(n).run(r, q)
      const { taper, roots } = coefficients(n, window)
      assert.equal(roots.length, n)
      assert.equal(taper.length, n + 1)
      for (let k = 0; k <= n / 2; k++) {
        const twin = (n - k) & (n - 1)
        const scale = (k === 0 || k === n / 2 ? 1 : 4) * taper[n]
        const actual = (r[k] ** 2 + q[k] ** 2 + r[twin] ** 2 + q[twin] ** 2) * 0.25 * scale
        assert.ok(Math.abs(actual - expected[k]) < 1e-7, 'Mismatch at bin ' + k + ' for ' + signal)
      }
    }
  }
})

test('absolute FFT starts survive chunk boundaries, fractional stride and very long offsets', () => {
  for (const n of [256, 2048, 4096, 16384, 32768]) {
    const { request } = fixture({ fft: n, columns: 768, rows: 127 })
    for (const stride of [0.375, 9.25, 257, 16384, 1e6]) {
      const from = 2 ** 34 + 0.375,
        columns = 1535
      const config: TileRequest = { ...request, columns, from, to: from + stride * columns }
      const plan = tilePlan(config)
      let expected = 0
      for (const batch of plan.windows) {
        assert.equal(batch.start, expected)
        assert.ok(batch.width * n * 8 <= SCRATCH_LIMIT)
        assert.ok(batch.length <= 512 * 1024 + n + 2)
        for (let j = 0; j < batch.width; j++) {
          const index = batch.offsets[j]
          assert.equal(index + batch.base, Math.round(from + (expected + j + 0.5) * stride - n / 2))
          assert.ok(index + n <= batch.length)
        }
        expected += batch.width
      }
      assert.equal(expected, columns)
    }
  }
})

test('frequency rows can isolate DC and Nyquist while respecting half-open bins', () => {
  const { request } = fixture({ fft: 2048, columns: 3, rows: 1, log: false })
  assert.deepEqual([...bandsFor({ ...request, minHz: 0, maxHz: 0.01 })], [0, 1])
  assert.deepEqual([...bandsFor({ ...request, minHz: 23999.99, maxHz: 24000 })], [1024, 1025])
  for (const log of [false, true]) {
    const rows = bandsFor({ ...request, rows: 640, log })
    for (let i = 0; i < rows.length; i += 2) assert.ok(rows[i] < rows[i + 1] && rows[i + 1] <= 1025)
  }
})

test('error metrics distinguish below-floor arithmetic from visible level errors', () => {
  const a = new Float32Array([-200, -120, -60, 0])
  const b = new Float32Array([-170, -115, -60.1, 0])
  const stats = compare(a, b)
  assert.equal(stats.rawDb, 30)
  assert.equal(stats.silentPeakDb, -170)
  assert.ok(stats.display90 > 0.09 && stats.display90 < 0.11)
  assert.equal(stats.changed90, 1)
  assert.ok(stats.peakRgb90 <= 1)
  assert.equal(stats.display120, 5)
  assert.equal(stats.display160, 5)
  assert.equal(percentile([2, 1, 4, 5, 3], 0.5), 3)
  assert.equal(percentile([2, 1, 4, 5, 3], 0.9), 5)
  assert.throws(() => compare(a, new Float32Array([0, 0, NaN, 0])), /Nonfinite/)
})

test('missing GPU retries the immutable worker reference, and cancellation stays canceled', async () => {
  const { region, request } = fixture({
    fft: 2048,
    columns: 37,
    rows: 109,
    signal: 'impulses',
    rate: 44100,
    speed: 1.375,
  })
  const reference = await spectrum(region, request)
  const result = await reliableTile(region, request)
  assert.equal(result.provider, 'cpu')
  assert.deepEqual(result.tile, reference)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(reliableTile(region, request, undefined, { signal: controller.signal }), {
    name: 'AbortError',
  })
})

test('matched CPU baseline agrees with production transforms and folded power across channel modes', async () => {
  for (const channel of ['left', 'right', 'mid', 'side', 'power'] as const) {
    for (const window of ['Rectangular', 'Blackman', 'Hamming', 'Hann'] as const) {
      const { request, region } = fixture({
        fft: 512,
        columns: 101,
        rows: 71,
        stride: 165.5,
        channel,
        window,
        rate: 44100,
        speed: 1.09,
        reverse: true,
        signal: window === 'Hann' ? 'sine' : 'noise',
      })
      const reference = await spectrum(region, request)
      const aligned = await matchedCpu(region, request)
      const error = compare(reference.values, aligned.values)
      assert.ok(error.rawDb < 0.002, channel + ' ' + window + ' discrepancy ' + error.rawDb)
      assert.ok(error.display120 < 0.0001)
    }
  }
})

test('integer-offset fast spans preserve all channels, original PCM and clip edge padding', async () => {
  for (const channel of ['left', 'right', 'mid', 'side', 'power'] as const) {
    for (const [mono, mapping] of [
      [false, undefined],
      [true, undefined],
      [false, 1],
    ] as const) {
      const { region, request } = fixture({
        fft: 1024,
        columns: 33,
        rows: 149,
        stride: 113.5,
        signal: 'impulses',
        aligned: true,
        channel,
        mono,
        mapping,
      })
      const original = region.pcm.channels.map((plane) => plane.slice())
      const cpu = await spectrum(region, request)
      const result = await matchedCpu(region, request)
      assert.ok(compare(cpu.values, result.values).rawDb < 0.002)
      assert.deepEqual(region.pcm.channels, original)
    }
  }
})

test('visual acceleration stays off for unmeasured sizes, low floors and sparse views', () => {
  const { request } = fixture({ fft: 2048, columns: 128, rows: 256 })
  assert.ok(eligible(request, -90))
  assert.ok(!eligible(request, -91))
  assert.ok(!eligible({ ...request, columns: 32 }, -90))
  assert.ok(!eligible({ ...request, fft: 32768 }, -90))
  assert.ok(!eligible({ ...request, to: 8192 * 128 }, -90))
  assert.ok(!eligible({ ...request, fft: 256, columns: 1536, channel: 'left' }, -90))
  assert.ok(!waitForSetup(request, false))
  assert.ok(waitForSetup({ ...request, fft: 8192, columns: 1024 }, false))
  assert.ok(waitForSetup({ ...request, columns: 1024 }, true))
})

test('reference and packed spectra follow arbitrary native stereo pairs on aligned and fractional views', async () => {
  for (const aligned of [true, false]) {
    for (const channel of ['left', 'right', 'mid', 'side', 'power'] as const) {
      const { region, request } = fixture({
        fft: 1024,
        columns: 30,
        rows: 127,
        aligned,
        signal: 'noise',
        channel,
      })
      const [a, b] = region.pcm.channels
      const expected = await spectrum(region, request)
      region.pcm.channels = [new Float32Array(a.length), new Float32Array(a.length), b, a]
      region.clip.channel = 3
      region.clip.channelRight = 2
      const direct = await spectrum(region, request)
      const matched = await matchedCpu(region, request)
      assert.deepEqual(direct.values, expected.values)
      assert.ok(compare(expected.values, matched.values).rawDb < 0.001)
    }
  }
})
