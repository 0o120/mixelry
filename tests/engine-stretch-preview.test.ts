import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testSession, testEffect } from '../scripts/engine-fixtures'
import { Deck } from '../src/engine/deck'
import { PageCache, type SourceMap } from '../src/engine/pages'
import { Renderer } from '../src/engine/render'
import type { AudioClip, Song } from '../src/model'
import { previewTiming } from '../src/clip-time'

const ids = new Set(['fixture'])

function tone(hz: number, factor: number, native = 48000, seconds = 1) {
  const f = testSession(native * seconds, native)
  for (let i = 0; i < f.left.length; i++) {
    f.left[i] = 0.35 * Math.sin(0.16 + (2 * Math.PI * hz * i) / native)
    f.right[i] = -f.left[i]
  }
  f.clip.length = Math.round(f.clip.length * factor)
  f.clip.speed = 1 / factor
  return f
}
function listen(renderer: Renderer | Deck, n: number, block = 128) {
  const left = new Float32Array(n),
    right = new Float32Array(n)
  for (let i = 0; i < n; i += block)
    renderer.render(left.subarray(i, i + block), right.subarray(i, i + block))
  return [left, right]
}
function frequency(samples: Float32Array, rate: number) {
  let n = 0,
    first = 0,
    last = 0,
    sum = 0
  const skip = Math.floor(rate * 0.05)
  for (let i = skip; i < samples.length - skip; i++) {
    const v = samples[i]
    if (v > 0 && samples[i - 1] <= 0) {
      last = i - v / (v - samples[i - 1])
      if (!n++) first = last
    }
    sum += v * v
  }
  assert.ok(sum / (samples.length - 2 * skip) > 0.04, 'Unexpected level drop in sustained audio.')
  return ((n - 1) * rate) / (last - first)
}
function preview(song: Song, sources: SourceMap, rate = 48000) {
  return new Renderer(song, sources, rate, new PageCache(), undefined, ids)
}
function streamed(id: string, n: number, rate: number, channels = 2, blockSize = 4096): SourceMap {
  return { [id]: { rate, channels: [], stream: { id, frames: n, channels, blockSize } } }
}

test('duration preview preserves pitch across native/device rates, opposite stereo and independent harmonics', () => {
  for (const [native, rate, hz] of [
    [48000, 48000, 55],
    [44100, 48000, 220],
    [48000, 44100, 440],
    [96000, 48000, 997],
    [48000, 96000, 2200],
  ]) {
    for (const factor of [0.5, 0.75, 1.125, 1.5, 2]) {
      const { song, sources } = tone(hz, factor, native)
      const [l, r] = listen(preview(song, sources, rate), Math.floor(rate * factor), 137)
      assert.ok(l.every((v, i) => Number.isFinite(v) && v === -r[i]))
      const cents = 1200 * Math.log2(frequency(l, rate) / hz)
      assert.ok(Math.abs(cents) < 2, JSON.stringify({ native, rate, factor, hz, cents }))
    }
  }
  const { song, sources, right } = tone(440, 1.25)
  for (let i = 0; i < right.length; i++) right[i] = 0.35 * Math.sin((i * 2 * Math.PI * 660) / 48000)
  const [l, r] = listen(preview(song, sources), 60000)
  assert.ok(Math.abs(frequency(l, 48000) - 440) < 0.1)
  assert.ok(Math.abs(frequency(r, 48000) - 660) < 0.1)
})

test('temporary audition uses linked and independent pitch and varispeed without losing stereo coherence', () => {
  for (const [factor, speed, semitones, expected] of [
    [1.5, 1, 12, 880],
    [1.5, 1, 0, 440 / 1.5],
    [2, 0.75, 12, 660],
    [0.75, 1, -12, 220],
  ]) {
    const { song, sources, clip } = tone(440, factor)
    const base = { ...clip, length: Math.round(48000 / speed), speed }
    Object.assign(
      clip,
      previewTiming(base, clip, false, { pitch: { semitones }, preservePitch: !!semitones }),
    )
    const [l, r] = listen(preview(song, sources), clip.length, 111)
    const hz = frequency(l, 48000)
    assert.ok(l.every((x, i) => Number.isFinite(x) && x === -r[i]))
    assert.ok(
      Math.abs(1200 * Math.log2(hz / expected)) < 3,
      JSON.stringify({ factor, speed, semitones, hz, expected }),
    )
  }
})

test('only an explicit temporary selection changes playback and the old varispeed graph returns on cancellation', () => {
  const { song, sources, clip } = tone(440, 2)
  Object.assign(clip, { stretchPreview: true })
  Object.assign(song, { stretchPreview: ['fixture'] })
  const original = structuredClone(song)
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  assert.ok(Math.abs(frequency(listen(deck, 22500)[0], 48000) - 220) < 0.01)
  deck.update(song, sources, undefined, ids)
  const [active] = listen(deck, 22500)
  assert.ok(Math.abs(frequency(active, 48000) - 440) < 0.02)
  deck.update(song, sources)
  const [ordinary] = listen(deck, 22500)
  const offline = new Renderer(song, sources)
  offline.seek(45000)
  const [expected] = listen(offline, 22500)
  assert.deepEqual(ordinary.subarray(288), expected.subarray(288))
  assert.equal(deck.frame, 67500)
  assert.deepEqual(song, original)
})

test('warped reverse explicit pairs use the same native samples across stream pages, seeks and irregular host blocks', () => {
  const n = 132211,
    rate = 88200,
    output = 48000
  const f = testSession(n, rate)
  const planes = [new Float32Array(n).fill(2), new Float32Array(n).fill(-2), f.left, f.right]
  Object.assign(f.clip, {
    length: 91000,
    offset: 619,
    channel: 3,
    channelRight: 2,
    reverse: true,
    fadeIn: 850,
    fadeOut: 590,
    warp: [
      { frame: 0, source: 619 },
      { frame: 30711, source: 80095 },
      { frame: 91000, source: n - 201 },
    ],
  })
  f.sources.fixture.channels = planes
  const block = 4096
  const a = preview(f.song, f.sources, output)
  const b = preview(f.song, streamed('fixture', n, rate, 4, block), output)
  b.cacheLimit(8 * block * 4 * 4)
  for (const frame of [0, 13311, 51139, 89654]) {
    a.seek(frame)
    b.seek(frame)
    const count = Math.min(43013, 91000 - frame)
    const [l, r] = listen(a, count, 113)
    const x = new Float32Array(count),
      y = new Float32Array(count)
    for (let i = 0; i < count; i += 341) {
      const wanted = b.reserve(b.frame, Math.min(count - i, 341))
      assert.ok(wanted.bytes <= b.stats.limit)
      for (const p of wanted.pages)
        b.feed(
          p.id,
          p.index,
          planes.map((c) => c.slice(p.index * block, (p.index + 1) * block)),
        )
      b.render(x.subarray(i, i + 341), y.subarray(i, i + 341))
    }
    assert.equal(b.stats.missingFrames, 0)
    assert.ok(l.every((v) => Math.abs(v) < 0.25) && r.every((v) => Math.abs(v) < 0.25))
    assert.deepEqual(x, l)
    assert.deepEqual(y, r)
  }
  assert.ok(b.stats.evictions > 0)
})

test('a pending streamed edit keeps playing, can be cancelled, and waits for all pages before the HQ handoff', () => {
  const n = 96000,
    { song, sources, clip, left, right } = testSession(n)
  left.fill(0.5)
  right.fill(-0.5)
  const deck = new Deck(song, sources, 48000)
  const changed = structuredClone(song)
  const resized = changed.tracks[0].clips[0] as AudioClip
  resized.assetId = 'stretched'
  resized.length = n * 2
  resized.speed = 0.5
  const pages = streamed('stretched', n, 48000)
  const feed = (id: string, index: number, value: number) => {
    deck.pages.feed(id, index, [new Float32Array(4096).fill(value), new Float32Array(4096).fill(-value)])
    deck.checkLaunch()
  }
  deck.play(12543)
  listen(deck, 512)
  deck.update(changed, pages, undefined, ids)
  assert.equal(deck.renderer.song, song)
  assert.ok(listen(deck, 768)[0].every((v) => v === 0.5))
  deck.update(song, sources)
  for (let i = 0; i < 5; i++) feed('stretched', i, 0.25)
  assert.ok(listen(deck, 1024)[0].every((v) => v === 0.5))
  assert.equal(deck.renderer.stretchPreview, undefined)
  deck.update(changed, pages, undefined, ids)
  const [transition] = listen(deck, 1024)
  assert.equal(transition[0], 0.5)
  assert.equal(transition[288], 0.25)
  assert.ok(transition.every((v) => v >= 0.25 && v <= 0.5))
  const printed = structuredClone(changed)
  const target = printed.tracks[0].clips[0] as AudioClip
  target.assetId = 'hq'
  target.speed = 1
  deck.update(printed, streamed('hq', n * 2, 48000))
  assert.equal(deck.renderer.song, changed)
  assert.ok(listen(deck, 512)[0].every((v) => v === 0.25))
  for (let i = 2; i < 8; i++) feed('hq', i, 0.125)
  assert.equal(deck.renderer.song, printed)
  assert.equal(deck.renderer.stretchPreview, undefined)
  const [handoff] = listen(deck, 1024)
  assert.ok(handoff.every((v) => v >= 0.125 && v <= 0.25))
  assert.equal(handoff[288], 0.125)
  assert.equal(deck.renderer.stats.missingFrames, 0)
  assert.equal(clip.assetId, 'fixture')
})

test('compensated updates, looping and cancellation preserve the same running playhead', () => {
  const { song, sources, clip } = tone(440, 1, 48000, 2)
  song.loopEnabled = true
  song.loop = { start: 700, end: 7700 }
  song.master.effects = [testEffect('limiter', { lookahead: 10, threshold: 0 })]
  const deck = new Deck(song, sources, 48000)
  deck.play(5500)
  for (let i = 0; i < 12; i++) {
    const temp = structuredClone(song)
    const next = temp.tracks[0].clips[0] as AudioClip
    next.length = Math.round(clip.length * (1 + i * 0.07))
    next.speed = clip.length / next.length
    deck.update(temp, sources, undefined, ids)
    const [l, r] = listen(deck, 901, 73)
    assert.ok(l.every((v, j) => Number.isFinite(v) && v === -r[j]))
    assert.ok(l.some((v) => Math.abs(v) > 0.2))
  }
  deck.update(song, sources)
  listen(deck, 2800)
  assert.equal(deck.frame, 700 + ((5500 - 700 + 901 * 12 + 2800) % 7000))
  assert.equal(deck.wraps, 2)
  assert.equal(deck.transitioning, false)
  assert.equal(deck.renderer.stretchPreview, undefined)
})

test('starting a fader write while a streamed duration edit is preparing cannot switch it back to varispeed', () => {
  const { song, sources, clip } = tone(440, 1)
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  listen(deck, 512)
  const changed = structuredClone(song)
  const next = changed.tracks[0].clips[0] as AudioClip
  next.assetId = 'original'
  next.length = 96000
  next.speed = 0.5
  const data = streamed(next.assetId, 48000, 48000)
  deck.update(changed, data, undefined, ids)
  const entry = {
    trackId: 'audio',
    param: 'gainDb',
    value: -6,
    trim: false,
    start: 0,
    end: 91000,
    min: -100,
    max: 12,
  }
  deck.writeMonitor([entry], 44, 0, data, changed)
  listen(deck, 1024)
  assert.equal(deck.renderer.song, song)
  for (let i = 0; i < 7; i++) {
    deck.pages.feed(
      next.assetId,
      i,
      sources[clip.assetId].channels.map((c) => c.slice(i * 4096, (i + 1) * 4096)),
    )
    deck.checkLaunch()
  }
  assert.ok(deck.renderer.stretchPreview?.has(next.id))
  const [out] = listen(deck, 9000)
  assert.ok(out.subarray(300).every((v) => Math.abs(v) < 0.18))
  deck.writeMonitor([], 44, 0, data)
  const [released] = listen(deck, 18000)
  assert.ok(Math.abs(frequency(released, 48000) - 440) < 0.01)
  assert.equal(deck.renderer.stats.missingFrames, 0)
})

test('short stretched fragments never expose samples outside their native bounds', () => {
  for (const n of [1, 2, 3, 7, 63, 256, 4096])
    for (const reverse of [false, true]) {
      const { song, sources, left, right, clip } = testSession(n + 50)
      left.fill(1)
      right.fill(-1)
      left.fill(0.25, 20, 20 + n)
      right.fill(-0.25, 20, 20 + n)
      Object.assign(clip, { offset: 20, length: n * 4, speed: 0.25, reverse })
      const [a, b] = listen(preview(song, sources), clip.length + 32)
      assert.ok(a.every((v, i) => v === (i < clip.length ? 0.25 : 0) && b[i] === -v))
    }
})

test('isolated stereo percussion markers survive ordinary compression and expansion once at the intended time', () => {
  const hits = [6400, 11001, 17777, 24000, 36705]
  for (const factor of [0.5, 0.75, 1.25, 1.5, 2, 4])
    for (const reverse of [false, true]) {
      const { song, sources, left, right, clip } = tone(110, factor)
      clip.reverse = reverse
      left.fill(0)
      right.fill(0)
      for (const i of hits) {
        const at = reverse ? left.length - 1 - i : i
        left[at] = 0.5
        right[at] = -0.25
      }
      const [a, b] = listen(preview(song, sources), clip.length, 97)
      const peaks = []
      for (let i = 0; i < a.length; i++) {
        assert.ok(b[i] === -a[i] / 2)
        if (Math.abs(a[i]) > 0.0001) peaks.push(i)
      }
      assert.deepEqual(
        peaks,
        hits.map((i) => Math.round(i * factor)),
      )
      assert.ok(peaks.every((i) => Math.abs(a[i] - 0.5) < 1e-6))
    }
})
