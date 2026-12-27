import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { comparisonWindows, compareSamples, MAX_CHECK_FRAMES } from '../src/version-signal'
import { songTemplate } from '../src/domain'
import { RATE, type PCM } from '../src/model'

const pcm = (a: number[], b: number[]): PCM => ({
  rate: RATE,
  channels: [Float32Array.from(a), Float32Array.from(b)],
})
test('version null, inverted signals, over-range samples, endpoint and polarity reports', () => {
  const source = pcm([0, 0, 0.75, 1.25, 0], [0, -0.25, 0.5, 0, -0.5])
  const same = compareSamples(source, structuredClone(source), 0)
  a.equal(same.summary.changed, 0)
  a.equal(same.summary.correlation, 1)
  a.equal(same.summary.first, -1)
  a.equal(same.summary.peakAt, -1)
  a.ok(same.delta.channels.every((ch) => ch.every((x) => x === 0)))
  const inverse = pcm([0, 0, -0.75, -1.25, 0], [0, 0.25, -0.5, 0, 0.5])
  const raw = compareSamples(source, inverse, 0)
  a.equal(raw.summary.correlation, -1)
  a.equal(raw.summary.first, 1)
  a.equal(raw.summary.last, 4)
  a.equal(raw.summary.changed, 4)
  a.equal(raw.summary.peakAt, 3)
  a.equal(raw.summary.fullScale, 4)
  a.equal(raw.summary.peak, 2.5)
  a.equal(raw.summary.rms, Math.sqrt((0.25 + 2.25 + 1 + 6.25 + 1) / 10))
  a.deepEqual([...raw.delta.channels[0]], [0, 0, 1.5, 2.5, 0])
  a.equal(raw.summary.traces[2][4], 1)
  a.equal(
    compareSamples(source, pcm([0, 0, 0.375, 0.625, 0], [0, -0.125, 0.25, 0, -0.25]), 20 * Math.log10(2))
      .summary.changed,
    0,
  )
})
test('version measurements never treat silence as a valid correlation', () => {
  const z = pcm([0], [0])
  a.equal(compareSamples(z, z, 0).summary.correlation, undefined)
  a.throws(() => compareSamples(z, pcm([0, 1], [0, 1]), 0))
  a.throws(() => compareSamples(z, pcm([NaN], [1]), 0))
  a.throws(() => compareSamples(z, z, 25))
})
test('version check aligns musical starts with independent ramp integration and keeps equal sample durations', () => {
  const current = songTemplate(),
    saved = songTemplate()
  saved.tempo = [
    { tick: 0, bpm: 120, ramp: true },
    { tick: 3840, bpm: 90 },
  ]
  const range = { start: 48000, end: 96001 }
  const r = comparisonWindows(current, saved, range, true)
  const second = Math.round(((RATE * 60 * 4) / -30) * Math.log(105 / 120))
  a.equal(r.b.start, second)
  a.equal(r.b.end - second, 48001)
  a.deepEqual(comparisonWindows(current, saved, range, false), { a: range, b: range })
  a.throws(() => comparisonWindows(current, saved, { start: 1, end: MAX_CHECK_FRAMES + 2 }, false))
  a.throws(() => comparisonWindows(current, saved, { start: 7, end: 7 }, true))
})
