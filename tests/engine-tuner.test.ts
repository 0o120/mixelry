import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tune } from '../src/engine/tuner'
import { signal } from '../scripts/engine-fixtures'

test('monophonic tuner measures fundamentals across rates and rejects silence, DC and noise', () => {
  for (const rate of [44100, 48000, 96000]) {
    for (const frequency of [41.20344, 110, 261.62556, 440, 880, 1320]) {
      const x = Float32Array.from(
        { length: Math.round(rate * 0.15) },
        (_, i) => 0.1 + 0.44 * Math.sin((2 * Math.PI * frequency * i) / rate),
      )
      const result = tune(x, rate)
      assert.ok(result, 'Missing detection at ' + frequency)
      assert.ok(Math.abs(1200 * Math.log2(result.hz / frequency)) < 1, 'Pitch deviation at ' + frequency)
      assert.ok(result.confidence > 0.95)
      if (frequency === 440) {
        assert.equal(result.name, 'A4')
        assert.equal(result.midi, 69)
      }
    }
    assert.equal(tune(new Float32Array(4096), rate), null)
    assert.equal(tune(new Float32Array(4096).fill(0.2), rate), null)
    assert.equal(tune(signal(8192), rate), null)
  }
})

test('tuner reports cents against A440 and tracks a fundamental below strong overtones', () => {
  const hz = 220 * 2 ** (21 / 1200)
  const x = Float32Array.from({ length: 4096 }, (_, i) => {
    const phase = (i * hz * 2 * Math.PI) / 48000
    return 0.22 * Math.sin(phase) + 0.41 * Math.sin(2 * phase) + 0.19 * Math.sin(3 * phase)
  })
  const result = tune(x, 48000)
  assert.equal(result?.midi, 57)
  assert.ok(result && Math.abs(result.cents - 21) < 0.3)
})
