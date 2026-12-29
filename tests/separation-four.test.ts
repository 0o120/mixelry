import assert from 'node:assert/strict'
import test from 'node:test'
import { decodePcm, inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { downloadModels } from '../src/separation/download'
import {
  checkSelection,
  ELEMENTS,
  FOUR,
  FOUR_BYTES,
  FOUR_DELIVERY,
  FOUR_REVISION,
  FOUR_URLS,
  fourRoles,
  MODEL_DELIVERY,
  MODEL_URLS,
  type FourPredictions,
} from '../src/separation/model'
import { separateFour } from '../src/separation/pipeline'
import { delivery, profiles, revision } from './separation-four-model'
import { calibration, frames, recover } from './separation-four-signal'

function controlled(): FourPredictions {
  function values(f: number) {
    return Float32Array.from({ length: ELEMENTS }, (_, i) => 0.15 + ((Math.imul(i, f) + f) % 257) / 400)
  }
  return { vocals: values(73), drums: values(97), bass: values(127), other: values(233) }
}

test('four-part model lock matches the assessed release and the offline picker distinguishes model families', () => {
  assert.equal(FOUR_REVISION, revision)
  assert.equal(FOUR_DELIVERY, delivery)
  assert.equal(FOUR_BYTES, 157444012)
  for (const [i, key] of fourRoles.entries()) {
    const profile = profiles[i]
    assert.equal(key, profile.name)
    assert.equal(FOUR_URLS[key], profile.url)
    assert.equal(FOUR[key].size, profile.bytes)
    assert.equal(FOUR[key].digest, profile.sha256)
  }
  // Only the picker uses lengths. Full digests determine the order.
  const files = profiles.map((p) => Object.defineProperty(new Blob(), 'size', { value: p.bytes }))
  checkSelection([...files].reverse(), 'four')
  assert.throws(() => checkSelection(files, 'pair'), /both original/)
  assert.throws(() => checkSelection(files.slice(1), 'four'), /four original/)
  assert.throws(() => checkSelection([files[0], files[0], files[1], files[2]], 'four'), /four original/)
})

test('four-part download rejects swapped releases, truncated replies and oversized bodies without issuing a second GET', async (t) => {
  const fake = (url: string, extra?: HeadersInit) =>
    Object.defineProperty(new Response('short', { headers: extra }), 'url', { value: url })
  const queue = [
    fake(MODEL_URLS.vocals),
    fake(MODEL_DELIVERY + 'blob'),
    fake(FOUR_DELIVERY + 'blob'),
    fake(FOUR_URLS.vocals, { 'content-length': String(FOUR.vocals.size + 1) }),
  ]
  const request = t.mock.method(globalThis, 'fetch', () => queue.shift())
  for (const error of [/unexpected address/, /unexpected address/, /Unexpected size/, /Unexpected size/]) {
    await assert.rejects(
      downloadModels(new AbortController().signal, () => {}, 'four'),
      error,
    )
  }
  assert.equal(request.mock.callCount(), 4)
  for (const call of request.mock.calls) {
    const [url, options] = call.arguments as [string, RequestInit]
    assert.equal(url, FOUR_URLS.vocals)
    assert.equal(options.method, 'GET')
    assert.equal(options.body, undefined)
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.headers, undefined)
  }
})

test('four-part synthesis agrees with independent full-spectrum mask reconstruction, including high percussion bins', async () => {
  const probe = calibration(321)
  const graphs = controlled()
  const expected = recover(
    probe,
    fourRoles.map((role) => graphs[role]),
  )
  const result = await separateFour({ rate: 44100, channels: probe.input }, async () => graphs)
  assert.equal(result.windows, 1)
  assert.equal(result.frames, frames)
  assert.ok(result.metrics.reconstructionPeak < 1e-7)
  for (const [s, role] of fourRoles.entries()) {
    const { pcm } = await decodePcm(result[role])
    let peak = 0
    for (let c = 0; c < 2; c++) {
      assert.equal(pcm.channels[c].length, frames)
      for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(expected[s][c][i] - pcm.channels[c][i]))
    }
    assert.ok(peak < 3e-7, role + ' differed by ' + peak)
  }
})

test('overlapped four-part output retains every streamed 48 kHz mono sample and never renders peak previews', async () => {
  const rate = 48000
  const n = rate * 13 + 7
  const mono = Float32Array.from({ length: n }, (_, i) =>
    i % 47999 === 0 ? 0.9 : 0.1 * Math.sin(i * (0.06 + i * 0.0000009)),
  )
  const blob = recordingWave({ rate, channels: [mono] })
  const stream = await streamSource('probe', blob, await inspectPcm(blob))
  stream.channels[0].fill(0)
  const signals = controlled()
  const out = await separateFour(stream, async () => signals)
  assert.equal(out.windows, 2)
  const sum = new Float64Array(n)
  for (const role of fourRoles) {
    const { pcm } = await decodePcm(out[role])
    assert.equal(pcm.channels.length, 1)
    assert.equal(pcm.rate, rate)
    assert.equal(pcm.channels[0].length, n)
    for (let i = 0; i < n; i++) sum[i] += pcm.channels[0][i]
  }
  let peak = 0
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(sum[i] - mono[i]))
  assert.ok(peak < 1e-7, String(peak))
})

test('a bad fourth prediction and a cancellation both prevent four-part publication', async () => {
  const src = { rate: 44100, channels: [new Float32Array(100)] }
  const graphs = controlled()
  await assert.rejects(
    separateFour(src, async () => ({ ...graphs, other: new Float32Array(1) })),
    /output length/,
  )
  graphs.other[0] = NaN
  await assert.rejects(
    separateFour(src, async () => graphs),
    /prediction/,
  )
  const cancel = new AbortController()
  await assert.rejects(
    separateFour(
      src,
      async () => {
        cancel.abort()
        return graphs
      },
      { signal: cancel.signal },
    ),
    { name: 'AbortError' },
  )
})
