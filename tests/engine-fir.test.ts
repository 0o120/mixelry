import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PhaseFir } from '../src/engine/fir'
import { scalar, simd } from '../src/engine/fir-built'
import { Renderer } from '../src/engine/render'
import { bankStep, kernelFor, kernelKey } from '../src/engine/sample'
import { signal, testClip, testSession } from '../scripts/engine-fixtures'

test('stateless output-sample seeks preserve the original mixed-rate grid under clip, fader and pan automation', () => {
  for (const rate of [24000, 44100, 48000, 88200, 96000]) {
    const { song, sources, clip, track } = testSession(48000)
    clip.start = 5137
    clip.offset = 301
    clip.length = 40420
    clip.fadeIn = 1200
    clip.fadeOut = 2300
    clip.fadeShape = 'smooth'
    clip.reverse = rate === 44100
    clip.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: 1.8, curve: 0.7 },
          { frame: 40111, value: -8, curve: 0 },
        ],
      },
    ]
    track.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -3.1, curve: -0.4 },
          { frame: 17000, value: 4, curve: 0.86 },
          { frame: 37001, value: -8, curve: 0 },
        ],
      },
      {
        param: 'pan',
        points: [
          { frame: 1283, value: -0.8, curve: 0.13 },
          { frame: 42337, value: 0.5, curve: 0 },
        ],
      },
    ]
    const reference = new Renderer(song, sources, rate)
    const l = new Float32Array(rate),
      r = new Float32Array(rate)
    reference.render(l, r)
    const e = new Renderer(song, sources, rate)
    for (const start of [0, 4111, 6187, 10031, 21441, 43719, 17777]) {
      const index = Math.ceil((start * rate) / song.rate)
      e.seekOutputSample(index)
      assert.equal(e.frame, index * e.step)
      const a = new Float32Array(Math.min(3217, rate - index)),
        b = new Float32Array(a.length)
      for (let i = 0; i < a.length; i += 137) e.render(a, b, i, Math.min(137, a.length - i))
      let changes = 0
      for (let i = 0; i < a.length; i++) if (a[i] !== l[index + i] || b[i] !== r[index + i]) changes++
      assert.equal(changes, 0, rate + ' Hz at sample ' + index + ': ' + changes + ' differences')
    }
    for (const bad of [-1, 12.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => e.seekOutputSample(bad), RangeError)
    }
    const long = 9 * 3600 * rate + 319
    e.seekOutputSample(long)
    e.render(new Float32Array(137), new Float32Array(137))
    assert.equal(e.frame, (long + 137) * e.step)
  }
})

test('mirrored FIR preparation agrees with an independent full-window sinc calculation', () => {
  for (const step of [1, 48000 / 44100, 1.25, 1.5, 2, 4]) {
    const { taps, phases, values } = kernelFor(step)
    const cutoff = 0.953 / step
    for (const p of [0, 1, 17, phases / 2, phases - 17, phases - 1, phases]) {
      const row = Float64Array.from({ length: taps }, (_, i) => {
        const x = i + 1 - taps / 2 - p / phases
        const theta = (2 * Math.PI * x) / taps
        const window =
          0.35875 + 0.48829 * Math.cos(theta) + 0.14128 * Math.cos(2 * theta) + 0.01168 * Math.cos(3 * theta)
        return Math.abs(2 * x) === taps
          ? 0
          : x === 0
            ? cutoff
            : (window * Math.sin(Math.PI * x * cutoff)) / (Math.PI * x)
      })
      const sum = row.reduce((a, b) => a + b, 0)
      for (let i = 0; i < taps; i++) assert.ok(Math.abs(values[p * taps + i] - row[i] / sum) < 1e-7)
    }
  }
})

test('a graph with thousands of source speeds stays within twelve prepared phase banks at any tested device rate', () => {
  const rates = [
    8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000, 352800,
    384000,
  ]
  for (const output of [...rates, 8001, 12001, 12799, 33113, 172325]) {
    const keys = new Set<string>()
    const c = testClip('source', 8000)
    for (const native of rates) {
      for (const speed of [0.25, 0.5, 1, 1.25, 1.5, 2, 4, 8, 1.0173]) {
        c.speed = speed
        keys.add(kernelKey(bankStep(c, native, output)))
      }
    }
    for (let j = 1; j < 5000; j++) {
      c.speed = j / 625
      keys.add(kernelKey(bankStep(c, 96000, output)))
    }
    assert.ok(keys.size <= 12, output + ' required ' + keys.size + ' coefficient banks')
  }
})

test('fractional speeds share one continuous kernel in either direction and retain analytical amplitude', () => {
  const { song, sources, clip, left, right } = testSession(16384)
  clip.offset = 17.3125
  clip.length = 4096
  const a = new Float32Array(4096),
    b = new Float32Array(a.length)
  for (const speed of [1.0002, 1.061, 1.33, 1.716, 2.719, 3.381]) {
    clip.speed = speed
    const omega = (2 * Math.PI * 17900) / (48000 * speed)
    for (let i = 0; i < left.length; i++) {
      left[i] = Math.sin(omega * i)
      right[i] = -Math.cos(omega * i)
    }
    for (const reversed of [false, true]) {
      clip.reverse = reversed
      const e = new Renderer(song, sources)
      for (let j = 0; j < a.length; j += 131) e.render(a, b, j, Math.min(a.length - j, 131))
      let peak = 0
      for (let i = 300; i < 3800; i++) {
        const phase = omega * (clip.offset + (reversed ? a.length - 1 - i : i) * speed)
        peak = Math.max(peak, Math.abs(a[i] - Math.sin(phase)), Math.abs(b[i] + Math.cos(phase)))
      }
      assert.ok(peak < 1e-5, 'speed ' + speed + ' error ' + peak)
    }
  }
})

test('compiled phase kernels match direct float64 reference across edges and both directions of conversion', () => {
  const a = signal(6000),
    b = signal(6000, 345)
  for (const [raw, mode] of [
    [scalar, 'wasm'],
    [simd, 'simd'],
  ] as const) {
    if (!WebAssembly.validate(raw)) {
      assert.equal(mode, 'simd')
      continue
    }
    const module = new WebAssembly.Module(raw)
    for (const step of [0.5, 44100 / 48000, 48000 / 44100, 96000 / 44100, 2, 4]) {
      const bank = kernelFor(step)
      const fir = new PhaseFir(bank, module, mode)
      for (const first of [0, 673.25, 5984.5]) {
        assert.ok(fir.run(a, b, first, step, 1024))
        for (let i = 0; i < 1024; i++) {
          const position = first + i * step
          const whole = Math.floor(position)
          const offset = whole + 1 - bank.taps / 2
          const which = Math.round((position - whole) * bank.phases)
          let left = 0,
            right = 0
          for (let j = Math.max(0, -offset); j < Math.min(bank.taps, a.length - offset); j++) {
            const weight = bank.values[which * bank.taps + j]
            left += weight * a[offset + j]
            right += weight * b[offset + j]
          }
          assert.ok(Math.abs(left - fir.left[i]) < 1e-12)
          assert.ok(Math.abs(right - fir.right[i]) < 1e-12)
        }
      }
      assert.equal(fir.run(a, b, 0, step, 1025), false)
      assert.equal(fir.run(a, b, 1 / 13, step, 128), false)
    }
  }
})

test('source-rate rendering is invariant to quantum grouping and preserves high-frequency amplitude', () => {
  for (const [native, output] of [
    [44100, 48000],
    [48000, 44100],
    [96000, 44100],
    [88200, 48000],
  ]) {
    const { left, right, song, sources } = testSession(native, native)
    for (let i = 0; i < left.length; i++) {
      left[i] = Math.sin((2 * Math.PI * i * 20000) / native)
      right[i] = -left[i]
    }
    const a = new Float32Array(output),
      b = new Float32Array(output)
    const e = new Renderer(song, sources, output)
    e.render(a, b)
    assert.ok(e.stats.resampleWasmFrames + e.stats.resampleSimdFrames > output * 0.98)
    let maxError = 0
    for (let i = 500; i < output - 500; i++) {
      maxError = Math.max(maxError, Math.abs(a[i] - Math.sin((2 * Math.PI * i * 20000) / output)))
      assert.equal(a[i] + b[i], 0)
    }
    assert.ok(maxError < 1e-5, native + ' to ' + output + ' high-frequency error ' + maxError)
    const x = new Float32Array(output),
      y = new Float32Array(output)
    e.seek(0)
    for (let i = 0; i < output; i += 131) e.render(x, y, i, Math.min(131, output - i))
    assert.deepEqual(a, x)
    assert.deepEqual(b, y)
  }
})

test('8× fractional-rate processing is invariant to irregular pre-roll, release and print chunk sizes', () => {
  const { song, track, sources, clip, left, right } = testSession(33000 * 8)
  clip.length = 33000
  clip.speed = 8
  for (let i = 0; i < left.length; i++) {
    left[i] = 0.18 * Math.sin((2 * Math.PI * i * 330) / 48000)
    right[i] = 0.18 * Math.sin((2 * Math.PI * i * 715) / 48000)
  }
  track.effects = [
    { id: 'shape', type: 'saturation', enabled: true, wet: 0.5, params: { drive: 1, oversample: 2 } },
    { id: 'echo', type: 'delay', enabled: true, wet: 0.27, params: { feedback: 0.25, time: 0.03125 } },
  ]
  function bounce(chunk: number) {
    const renderer = new Renderer(song, sources, 44100)
    renderer.releaseSources(31765)
    const a = new Float32Array(40000),
      b = new Float32Array(a.length)
    const pre = Math.ceil(1177 / renderer.step)
    renderer.render(a, b, 0, pre)
    for (let i = pre; i < a.length; i += chunk) renderer.render(a, b, i, Math.min(chunk, a.length - i))
    return [a, b]
  }
  const first = bounce(16384),
    second = bounce(371)
  let changes = 0,
    max = 0
  for (let k = 0; k < 2; k++)
    for (let i = 0; i < first[k].length; i++) {
      if (first[k][i] !== second[k][i]) changes++
      max = Math.max(max, Math.abs(first[k][i] - second[k][i]))
    }
  assert.equal(changes, 0, changes + ' changes, maximum ' + max)
})
