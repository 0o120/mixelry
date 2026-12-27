import { ProgramMeter } from '../src/media/meter'

// Analytic nonmusical fixtures, independently synthesized from the numerical
// test definitions in EBU Tech 3341 and 3342. No external audio files.
export const rate = 48000
export function tone(meter: ProgramMeter, seconds: number, db: number, hz = 1000) {
  const frames = Math.round(rate * seconds)
  const amplitude = 10 ** (db / 20)
  const block = new Float32Array(4096)
  for (let start = 0; start < frames; start += block.length) {
    const count = Math.min(block.length, frames - start)
    if (amplitude) {
      for (let i = 0; i < count; i++) block[i] = amplitude * Math.sin((2 * Math.PI * hz * (start + i)) / rate)
    }
    meter.add(block, block, count)
  }
}

export function truePeakVectors() {
  const results: { number: number; expected: number; measured: number; peak: number }[] = []
  const size = rate / 10
  function test(number: number, expected: number, generate: (i: number) => number) {
    const samples = Float32Array.from(
      { length: size },
      (_, i) => generate(i) * Math.min(1, i / 480, (size - 1 - i) / 480),
    )
    const meter = new ProgramMeter(rate, 2)
    for (let i = 0; i < samples.length; i += 73) {
      const part = samples.subarray(i, i + 73)
      meter.add(part, part, part.length)
    }
    const { truePeakDb, peakDb } = meter.finish()
    results.push({ number, expected, measured: truePeakDb, peak: peakDb })
  }
  for (const [n, period, amplitude, phase] of [
    [15, 4, 0.5, 0],
    [16, 4, 0.5, 45],
    [17, 6, 0.5, 60],
    [18, 8, 0.5, 67.5],
    [19, 4, 1.41, 45],
  ]) {
    test(n, n === 19 ? 3 : -6, (i) => amplitude * Math.sin(2 * Math.PI * (i / period + phase / 360)))
  }
  // Independent 257-tap low-pass at fs/2 in the 4fs domain. Preserve
  // continuous phase around a single high-amplitude, higher-frequency cycle.
  const lowpass = Float64Array.from({ length: 257 }, (_, i) => {
    const n = i - 128
    const sinc = n ? Math.sin((Math.PI * n) / 4) / (Math.PI * n) : 0.25
    return sinc * (0.42 + 0.5 * Math.cos((Math.PI * n) / 128) + 0.08 * Math.cos((2 * Math.PI * n) / 128))
  })
  for (let offset = 0; offset < 4; offset++) {
    test(20 + offset, 0, (i) => {
      let sample = 0
      for (let k = 0; k < lowpass.length; k++) {
        const n = i * 4 + offset + k - 128 - 2 * size
        const x =
          n >= 0 && n < 16
            ? Math.sin((2 * Math.PI * n) / 16)
            : 0.5 * Math.sin((2 * Math.PI * (n < 0 ? n : n - 16)) / 24)
        sample += x * lowpass[k]
      }
      return sample
    })
  }
  return results
}
