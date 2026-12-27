import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preparePhase, periodic, bandFm } from '../src/engine/bandlimit'
import { probeTone } from '../scripts/engine-synthesis'
import { octaveRatio, saturate } from '../src/engine/math'

test('fast saturation and pitch control curves match direct formulas at and between table boundaries', () => {
  let driveError = 0,
    pitchError = 0
  for (let i = -65536; i <= 65536; i++) {
    const x = i / 3600
    driveError = Math.max(driveError, Math.abs(saturate(x) - Math.tanh(x)))
    pitchError = Math.max(pitchError, Math.abs(octaveRatio(x) / 2 ** x - 1))
  }
  assert.ok(driveError < 3e-12)
  assert.ok(pitchError < 3e-15)
  for (const x of [0, 1 / 256, 1, 1e-20, 1e-40, 16, 1e15]) {
    assert.equal(saturate(x) + saturate(-x), 0)
    assert.ok(Math.abs(saturate(x)) <= 1)
  }
})

test('periodic oscillator residual outside intended harmonics stays below −105 dB on coherent probes', () => {
  for (const [type, wave, fundamental] of [
    ['synth', 1, 2 / Math.PI],
    ['synth', 2, 4 / Math.PI],
    ['synth', 3, 8 / Math.PI ** 2],
    ['fm', 0, undefined],
    ['phase', 0, undefined],
  ] as const) {
    for (const bin of [79, 251, 473, 997, 1663]) {
      const p = probeTone(type, wave, bin)
      assert.ok(p.residualDb < -105, JSON.stringify(p))
      assert.ok(p.fundamental > 0.1 && p.fundamental < 1.3)
      if (fundamental) assert.ok(Math.abs(p.fundamental - fundamental) < 1e-6)
    }
  }
})

test('phase synthesis rejects DC and matches numerical integration through skew and exact half-cycle matches', () => {
  const n = 16384
  for (const skew of [0.1, 0.25, 0.31, 0.5, 0.875, 0.9]) {
    const bank = preparePhase(skew)
    for (const color of [0, 0.25, 0.6875, 1]) {
      const original = new Float64Array(n),
        filtered = new Float64Array(n)
      let average = 0
      for (let i = 0; i < n; i++) {
        const phase = i / n
        const angle = Math.PI * (phase < skew ? phase / skew : 1 + (phase - skew) / (1 - skew))
        original[i] = Math.sin(angle + color * Math.sin(2 * angle))
        filtered[i] = bank.value(phase, 0.04, color)
        average += filtered[i]
      }
      assert.ok(Math.abs(average / n) < 1e-10)
      for (let harmonic = 1; harmonic <= 8; harmonic++) {
        let re = 0,
          im = 0
        for (let i = 0; i < n; i++) {
          const error = filtered[i] - original[i],
            phase = (2 * Math.PI * i * harmonic) / n
          re += error * Math.cos(phase)
          im += error * Math.sin(phase)
        }
        const amplitude = (2 * Math.hypot(re, im)) / n
        assert.ok(amplitude < 1e-6, JSON.stringify({ skew, color, harmonic, amplitude }))
      }
    }
  }
})

test('FM sideband expansion retains low-order coefficients including negative-frequency contributions', () => {
  const n = 8192
  for (const ratio of [0.5, 1, 2, 4]) {
    for (const depth of [0.5, 2, 6, 8]) {
      let maximum = 0
      for (let i = 0; i < n; i++) {
        const x = (4 * Math.PI * i) / n
        const expected = Math.sin(x + depth * Math.sin(ratio * x))
        // This selects the expansion just below the first omitted
        // sideband. The carrier and all significant partials remain.
        const width = 0.451 / (1 + ratio * (depth + 14))
        const actual = bandFm(x, width, ratio, depth)
        maximum = Math.max(maximum, Math.abs(expected - actual))
      }
      assert.ok(maximum < 1e-6, JSON.stringify({ maximum, ratio, depth }))
    }
  }
})

test('harmonic selections remain smooth across pitch bend thresholds', () => {
  for (const wave of [1, 2, 3]) {
    for (let k = 2; k <= 520; k++) {
      const width = 0.49 / k
      for (const p of [0.0015, 0.125, 0.74153]) {
        const before = periodic(wave, p, width * (1 - 1e-7))
        const after = periodic(wave, p, width * (1 + 1e-7))
        assert.ok(Math.abs(before - after) < 1e-6)
      }
    }
  }
})
