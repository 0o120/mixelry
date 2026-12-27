import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkStretch, processStretch } from '../src/engine/stretch-core'

const raw = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
const rate = 48000

function tone(frequency: number) {
  return Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * frequency * i) / rate) * 0.5)
}
function max(x: Float32Array) {
  let at = 0
  for (let i = 1; i < x.length; i++) if (Math.abs(x[i]) > Math.abs(x[at])) at = i
  return { at, level: Math.abs(x[at]) }
}
function frequency(data: Float32Array, from: number, to: number) {
  let first = 0,
    last = 0,
    count = 0
  for (let i = from; i < to; i++) {
    if (data[i] > 0 && data[i - 1] <= 0) {
      last = i - data[i] / (data[i] - data[i - 1])
      if (!count) first = last
      count++
    }
  }
  return ((count - 1) * rate) / (last - first)
}

test('Signalsmith offline bounce keeps duration and pitch independent with coherent stereo', () => {
  const signal = tone(440)
  for (const semitones of [-7, 0, 12]) {
    for (const length of [24000, 48000, 72000]) {
      const result = processStretch(raw, { rate, channels: [signal, signal] }, { length, semitones })
      const [a, b] = result.channels
      assert.equal(a.length, length)
      assert.equal(a.length, b.length)
      assert.equal(result.rate, rate)
      const expected = 440 * 2 ** (semitones / 12)
      const actual = frequency(a, Math.floor(length * 0.2), Math.floor(length * 0.8))
      const cents = 1200 * Math.log2(actual / expected)
      assert.ok(Math.abs(cents) < 3, 'Frequency offset ' + cents + ' cents')
      let delta = 0
      for (let i = 0; i < length; i++) delta = Math.max(delta, Math.abs(a[i] - b[i]))
      assert.ok(delta < 0.00002, 'Stereo phase error ' + delta)
    }
  }
})

test('native anchor positions, leading edge and final transient survive both studio and preview flush', () => {
  const x = new Float32Array(rate)
  for (const quality of ['studio', 'draft'] as const) {
    for (const position of [127, 12000, 24000, 47900]) {
      x.fill(0)
      x[position] = 1
      const result = processStretch(
        raw,
        { rate, channels: [x] },
        {
          length: 64000,
          semitones: 0,
          quality,
          anchors: [
            { source: 12000, frame: 24000 },
            { source: 24000, frame: 36000 },
          ],
        },
      )
      const expected =
        position <= 12000
          ? 2 * position
          : position <= 24000
            ? 12000 + position
            : 36000 + (position - 24000) * (28000 / 24000)
      const { at, level } = max(result.channels[0])
      assert.ok(level > 0.05, quality + ' lost impulse at ' + position)
      assert.ok(Math.abs(at - expected) < 24, quality + ' peak offset ' + (at - expected))
    }
  }
})

test('manual pitch transitions and formant control change the printed signal without touching the source', () => {
  const signal = tone(220)
  for (let i = 0; i < signal.length; i++) signal[i] += 0.2 * Math.sin((2 * Math.PI * i * 880) / rate)
  const original = signal.slice()
  const opts = { length: rate, semitones: 3, fundamentalHz: 220 }
  const normal = processStretch(raw, { rate, channels: [signal] }, opts)
  const fixed = processStretch(raw, { rate, channels: [signal] }, { ...opts, formant: -5 })
  assert.ok(fixed.channels[0].some((v, i) => Math.abs(v - normal.channels[0][i]) > 0.001))
  assert.deepEqual(signal, original)
  const shifted = processStretch(
    raw,
    { rate, channels: [tone(330)] },
    {
      ...opts,
      pitch: [
        { frame: 0, semitones: 0 },
        { frame: 20000, semitones: 0 },
        { frame: 28000, semitones: 12 },
        { frame: 48000, semitones: 12 },
      ],
    },
  )
  assert.ok(Math.abs(frequency(shifted.channels[0], 6000, 17000) - 330) < 1)
  assert.ok(Math.abs(frequency(shifted.channels[0], 31500, 42000) - 660) < 1)
})

test('stretch validates malformed anchors, cancellation, kernel version and retry', () => {
  const pcm = { rate, channels: [tone(440)] }
  const opts = { length: rate * 2, semitones: 0 }
  assert.throws(() =>
    checkStretch(pcm, {
      ...opts,
      anchors: [
        { frame: 40000, source: 43000 },
        { frame: 21000, source: 44000 },
      ],
    }),
  )
  assert.throws(() => checkStretch(pcm, { ...opts, formant: Infinity }))
  assert.throws(() => processStretch('invalid', pcm, opts))
  const controller = new AbortController()
  assert.throws(
    () => processStretch(raw, pcm, opts, { signal: controller.signal, progress: () => controller.abort() }),
    { name: 'AbortError' },
  )
  const retry = processStretch(raw, pcm, opts)
  assert.equal(retry.channels[0].length, rate * 2)
})
