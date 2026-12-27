import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkStretchGroup, type StretchOptions, type StretchTake } from '../src/engine/stretch-plan'
import { processStretch } from '../src/engine/stretch-core'
import {
  StretchBlob,
  fileInput,
  printTogether,
  copyStretchWindow,
  STRETCH_PAGE_BYTES,
} from '../src/engine/stretch-file'
import { decodePcm, inspectPcm, recordingWave } from '../src/media/pcm'
import { readWindow, streamSource } from '../src/media/stream'
import type { Job } from '../src/model'

const raw = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
const rate = 48000,
  frames = 117000

function microphones() {
  let seed = 123
  const direct = Float32Array.from({ length: frames }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 0.25 * Math.sin(i * 0.187222) + 0.16 * Math.cos(i * 0.03018) + 0.17 * (seed / 2147483648 - 1)
  })
  const distant = Float32Array.from(
    { length: frames },
    (_, i) => 0.67 * (direct[i - 13] ?? 0) + 0.023 * Math.sin(0.0571 * i),
  )
  return { direct, distant }
}
async function take(planes: Float32Array[], startNative: number, stream = false): Promise<StretchTake> {
  const channels = planes.map((p) => {
    const result = new Float32Array(frames + startNative + 50)
    result.fill(5)
    result.set(p, startNative)
    return result
  })
  let pcm: StretchTake['pcm'] = { rate, channels }
  if (stream) {
    const file = recordingWave(pcm)
    pcm = await streamSource('mic', file, await inspectPcm(file))
    for (const c of pcm.channels) c.fill(NaN)
  }
  return { startNative, endNative: startNative + frames, pcm }
}
async function group(
  takes: StretchTake[],
  options: StretchOptions,
  job: Job = {},
  completed?: (i: number) => void,
) {
  const info = checkStretchGroup(takes, options)
  const descriptions = takes.map((t) => fileInput(t.pcm, t.startNative, t.endNative, options))
  const files = takes.map(() => new StretchBlob())
  const bytes = await printTogether(
    raw,
    descriptions,
    takes.map((t) => async (start, end, reuse) => {
      assert.ok(start >= t.startNative && end <= t.endNative)
      assert.ok((end - start) * info.channels * 4 <= STRETCH_PAGE_BYTES)
      return t.pcm.stream
        ? readWindow(t.pcm.stream, start, end, reuse)
        : copyStretchWindow(t.pcm, start, end, reuse)
    }),
    files.map((f, i) => async (page) => {
      f.append(page)
      completed?.(i)
      return page.buffer
    }),
    job,
  )
  return Promise.all(files.map(async (f, i) => (await decodePcm(await f.finish(bytes[i]))).pcm.channels))
}

function coherence(a: Float32Array, b: Float32Array) {
  let lag = 0,
    best = -1
  for (let shift = 0; shift <= 34; shift++) {
    let xx = 0,
      yy = 0,
      xy = 0
    for (let i = 14000; i < a.length - 14000; i++) {
      xx += a[i] ** 2
      yy += b[i + shift] ** 2
      xy += a[i] * b[i + shift]
    }
    const coeff = xy / Math.sqrt(xx * yy)
    if (coeff > best) {
      best = coeff
      lag = shift
    }
  }
  return { lag, best }
}

test('one phase calculation preserves the microphone offset for correlated, nonidentical takes across four duration changes', async () => {
  const { direct, distant } = microphones()
  const tracks = [await take([direct], 41), await take([distant], 143, true)]
  for (const ratio of [0.55, 0.8, 1.25, 1.8]) {
    const options = { length: Math.round(frames * ratio), semitones: 0 }
    const [[a], [b]] = await group(tracks, options)
    const joint = coherence(a, b)
    assert.equal(joint.lag, 13)
    assert.ok(joint.best > 0.99, JSON.stringify(joint))
    const separate = [direct, distant].map(
      (x) => processStretch(raw, { rate, channels: [x] }, options).channels[0],
    )
    assert.ok(joint.best - coherence(separate[0], separate[1]).best > 0.1)
  }
})

test('mixed layouts and offsets split back into the original channel order with exact duplicate and polarity nulls', async () => {
  const { direct, distant } = microphones()
  const independent = Float32Array.from({ length: frames }, (_, i) => 0.33 * Math.sin(i * 0.042234))
  const routes = [
    await take([direct, distant], 121, true),
    await take([direct.map((v) => -v), distant.map((v) => -v)], 0),
    await take([independent], 2500, true),
    await take([distant, independent, direct], 71),
  ]
  const options = { length: 148123, semitones: 0, anchors: [{ source: 51024, frame: 83736 }] }
  const result = await group(routes, options)
  assert.deepEqual(
    result.map((t) => t.length),
    [2, 2, 1, 3],
  )
  const [[x, y], [nx, ny], [signal], [yy, alternate, xx]] = result
  assert.equal(signal.length, options.length)
  assert.ok(x.every((v, i) => v === -nx[i] && v === xx[i]))
  assert.ok(y.every((v, i) => v === -ny[i] && v === yy[i]))
  assert.deepEqual(signal, alternate)
  assert.ok(signal.some((v, i) => Math.abs(v - x[i]) > 0.05))
})

test('group preflight rejects mismatched clocks, bounds and more than eight channels without touching a sample', async () => {
  const { direct } = microphones()
  const first = await take([direct], 17)
  const options = { length: frames * 2, semitones: 0 }
  assert.deepEqual(checkStretchGroup([first, first], options), { rate, frames, channels: 2 })
  assert.throws(() => checkStretchGroup([], options), RangeError)
  assert.throws(
    () => checkStretchGroup([first, { ...first, endNative: first.endNative - 1 }], options),
    /equal native/,
  )
  assert.throws(
    () => checkStretchGroup([first, { ...first, pcm: { ...first.pcm, rate: 44100 } }], options),
    /equal native/,
  )
  assert.throws(
    () =>
      checkStretchGroup(
        [first, { ...first, pcm: { rate, channels: Array(8).fill(first.pcm.channels[0]) } }],
        options,
      ),
    /eight/,
  )
  assert.throws(
    () => checkStretchGroup([first], { ...options, anchors: [{ frame: 100, source: 2000 }] }),
    /anchors/,
  )
})

test('cancellation discards the entire linked edit and a retry can still read both original sources', async () => {
  const { direct, distant } = microphones()
  const tracks = [await take([direct], 33), await take([distant], 67, true)]
  const options = { length: 161003, semitones: 0 }
  const stop = new AbortController(),
    touched: number[] = []
  await assert.rejects(
    group(tracks, options, { signal: stop.signal }, (i) => {
      touched.push(i)
      stop.abort()
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(touched, [0])
  const printed = await group(tracks, options)
  assert.equal(printed.length, 2)
  assert.equal(printed[0][0].length, options.length)
  assert.equal(printed[1][0][0], distant[0])
  assert.equal(tracks[0].pcm.channels[0][33], direct[0])
})
