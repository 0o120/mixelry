import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { RecordingPeaks } from '../src/peaks'
test('live peaks coarsen without losing polarity, timing or overload states', () => {
  const peaks = new RecordingPeaks(120, { start: 120, end: 24120 }, 64)
  let offset = 0
  for (let i = 0; i < 40; i++) {
    const n = 256 + i * 17
    const left = new Float32Array(n),
      right = new Float32Array(n)
    if (!i) {
      left[1] = 0.5
      right[5] = -1
    }
    peaks.feed({ channels: [left, right], rate: 48000 }, offset)
    offset += n
  }
  a.ok(peaks.columns <= 64)
  a.ok(peaks.stride > 128)
  a.equal(peaks.high[0][0], 0.5)
  a.equal(peaks.low[1][0], -1)
  a.equal(peaks.clipped, true)
  a.equal(peaks.written, offset)
  a.equal(peaks.bounds.end, 120 + (offset % 24000))
  peaks.feed({ channels: [new Float32Array(200), new Float32Array(200)], rate: 48000 }, offset + 320)
  a.equal(peaks.gaps, 320)
})
