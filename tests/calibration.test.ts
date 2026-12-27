import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { estimateLoopback, excitation } from '../src/calibration'
for (const rate of [44100, 48000, 96000])
  test('wired calibration estimates lag, polarity and rejects inconsistent repeats at ' + rate, () => {
    const { pulse, spacing, start } = excitation(rate)
    const input = new Float32Array(rate)
    input.set(
      pulse.map((x) => -0.8 * x),
      start + 1234,
    )
    a.throws(() => estimateLoopback(input, rate), /reliable/)
    input.set(
      pulse.map((x) => -0.55 * x),
      start + spacing + 1234,
    )
    const result = estimateLoopback(input, rate)
    a.equal(result.deviceFrames, 1234)
    a.equal(result.offset, Math.round((1234 * 48000) / rate))
    a.equal(result.inverted, true)
  })

test('wired probe rejects clipping, invalid input and a second strong return', () => {
  const rate = 48000
  const { pulse, spacing, start } = excitation(rate)
  const samples = new Float32Array(rate)
  const lag = 630
  for (const t of [start, start + spacing]) {
    samples.set(pulse, t + lag)
    samples.set(pulse, t + lag + 2000)
  }
  a.throws(() => estimateLoopback(samples, rate), /reliable/)
  samples[200] = 1
  a.throws(() => estimateLoopback(samples, rate), /clipped/)
  samples[200] = NaN
  a.throws(() => estimateLoopback(samples, rate), /Invalid input/)
  a.throws(() => estimateLoopback(new Float32Array(40), rate), /Invalid loopback/)
})
test('two clean arrivals agree within three frames and reject unstable lead or reversed returns', () => {
  const rate = 48000
  const { pulse, spacing, start } = excitation(rate)
  const samples = new Float32Array(rate)
  samples.set(pulse, start + 599)
  samples.set(pulse, start + spacing + 602)
  const reading = estimateLoopback(samples, rate)
  a.equal(reading.deviceFrames, 601)
  a.equal(reading.difference, 3)
  a.equal(reading.correlation, 1)
  samples.fill(0, start + spacing)
  samples.set(pulse, start + spacing + 603)
  a.throws(() => estimateLoopback(samples, rate), /reliable/)
  samples.fill(0, start + spacing)
  samples.set(
    pulse.map((x) => -x),
    start + spacing + 599,
  )
  a.throws(() => estimateLoopback(samples, rate), /reliable/)
})
