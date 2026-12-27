import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Renderer } from '../src/engine/render'
import { Deck } from '../src/engine/deck'
import { PagePlan, PageWindowTooWide } from '../src/engine/pages'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { readBlock, streamSource } from '../src/media/stream'
import { signal, testEffect, testSession } from '../scripts/engine-fixtures'

test('page lookahead straddles the loop seam only once and scene preparation requires both sides', async () => {
  const { song, sources } = testSession(16384 * 4)
  song.loop = { start: 72, end: 49150 }
  song.loopEnabled = true
  const file = recordingWave(sources.fixture)
  const source = await streamSource('fixture', file, await inspectPcm(file))
  const streaming = { fixture: source }
  const plan = new PagePlan(song, streaming, 48000)
  const seam = song.loop.end - 118
  assert.deepEqual(
    plan.playback(seam, 2048, song.loop).map((p) => p.index),
    [2, 0],
  )
  assert.deepEqual(
    plan.playback(seam, 200000, song.loop).map((p) => p.index),
    [2, 0, 1],
  )
  assert.deepEqual(
    plan.playback(song.loop.end + 10, 500, song.loop).map((p) => p.index),
    [0],
  )
  const deck = new Deck(song, sources, 48000)
  deck.play(seam - 141)
  deck.schedule(song, streaming, seam, 22)
  let error: string | undefined
  deck.onlaunch = (_id, _frame, reason) => {
    error = reason
  }
  deck.pages.feed('fixture', 2, await readBlock(source.stream!, 2))
  deck.checkLaunch()
  const l = new Float32Array(512),
    r = new Float32Array(l.length)
  deck.render(l, r)
  assert.match(error ?? '', /buffered/)
  assert.equal(deck.pages.stats.underruns, 0)
})

test('an extreme warp cannot allocate an unbounded page-key list or partially satisfy a reservation', () => {
  const { song, clip } = testSession(4096)
  const frames = 10 ** 11
  clip.warp = [
    { frame: 0, source: 0 },
    { frame: 32, source: frames - 1 },
  ]
  const source = {
    rate: 48000,
    channels: [],
    stream: { id: 'fixture', blockSize: 16384, channels: 2, frames },
  }
  const renderer = new Renderer(song, { fixture: source })
  assert.throws(() => renderer.need(0, 32), PageWindowTooWide)
  assert.deepEqual(renderer.need(0, 32, true), [{ id: 'fixture', index: 0 }])
  assert.deepEqual(renderer.reserve(0, 32), { bytes: Infinity, pages: [] })
  assert.equal(renderer.stats.blocks, 0)
})

for (const mode of ['same rate', 'mixed rates', 'reverse', 'warp', 'resample output']) {
  test('streamed audio equals resident samples through eviction, ' + mode, async () => {
    const { song, sources, clip } = testSession(128373, mode === 'mixed rates' ? 44100 : 48000)
    const rate = mode === 'resample output' ? 44100 : 48000
    const blob = recordingWave(sources.fixture)
    const source = await streamSource('fixture', blob, await inspectPcm(blob))
    const info = source.stream!
    if (mode === 'reverse') clip.reverse = true
    if (mode === 'warp') {
      clip.warp = [
        { frame: 0, source: 0 },
        { frame: 50000, source: 71000 },
        { frame: clip.length, source: info.frames },
      ]
    }
    const a = new Renderer(song, { fixture: source }, rate)
    const b = new Renderer(song, sources, rate)
    const budget = 3 * info.blockSize * 2 * 4
    a.cacheLimit(budget)
    const frames = Math.round((clip.length * rate) / song.rate)
    let count = 0
    for (let position = 0; position < frames; count++) {
      const length = Math.min(frames - position, [128, 4201, 7523, 3905, 1047][count % 5])
      const needed = a.need(a.frame, Math.ceil(length * a.step) + 1)
      for (const { id, index } of needed) a.feed(id, index, await readBlock(info, index))
      assert.deepEqual(a.need(a.frame, Math.ceil(length * a.step) + 1), [])
      const l = new Float32Array(length),
        r = new Float32Array(length)
      const x = new Float32Array(length),
        y = new Float32Array(length)
      a.render(l, r)
      b.render(x, y)
      assert.deepEqual(l, x)
      assert.deepEqual(r, y)
      assert.ok(a.stats.bytes <= budget)
      position += length
    }
    assert.equal(a.stats.underruns, 0)
    assert.equal(a.stats.missingFrames, 0)
    assert.ok(a.stats.evictions >= 4)
  })
}

test('starvation ramps into silence, reports exact missing frames and fades back in', async () => {
  const { song, sources } = testSession(65536)
  sources.fixture.channels[0].fill(0.5)
  const blob = recordingWave(sources.fixture)
  const streamed = await streamSource('fixture', blob, await inspectPcm(blob))
  const info = streamed.stream!
  const engine = new Renderer(song, { fixture: streamed })
  assert.throws(() => engine.feed('unknown', 0, [new Float32Array(2)]))
  assert.throws(() => engine.feed('fixture', 1, [new Float32Array(2)]))
  engine.feed('fixture', 0, await readBlock(info, 0))
  const l = new Float32Array(info.blockSize + 128),
    r = new Float32Array(l.length)
  engine.render(l, r)
  assert.equal(engine.stats.underruns, 1)
  assert.equal(engine.stats.missingFrames, 128)
  assert.equal(l[info.blockSize - 1], 0.5)
  assert.equal(l[info.blockSize + 63], 0)
  assert.equal(l[info.blockSize + 127], 0)
  engine.feed('fixture', 1, await readBlock(info, 1))
  engine.render(l, r, 0, 128)
  assert.equal(l[0], 0.5 / 64)
  assert.equal(l[63], 0.5)
  assert.equal(l[127], 0.5)
  assert.equal(engine.stats.missingFrames, 128)
})

test('unready scene launch keeps old audio running, then activates after prefetch', async () => {
  const { song, sources, left } = testSession(48000)
  const blob = recordingWave(sources.fixture)
  const streamed = await streamSource('fixture', blob, await inspectPcm(blob))
  const next = structuredClone(song)
  next.tracks[0].polarity = true
  const deck = new Deck(song, sources, 48000)
  deck.play(0, false, 0, true)
  let error: string | undefined
  deck.onlaunch = (_token, _frame, reason) => {
    error = reason
  }
  deck.schedule(next, { fixture: streamed }, 37, 1)
  const l = new Float32Array(200),
    r = new Float32Array(200)
  deck.render(l, r)
  assert.match(error ?? '', /not buffered/)
  assert.deepEqual(l, left.subarray(0, 200))
  deck.schedule(next, { fixture: streamed }, 310, 2)
  deck.pages.feed('fixture', 0, await readBlock(streamed.stream!, 0))
  deck.checkLaunch()
  deck.render(l, r)
  assert.equal(error, undefined)
  assert.equal(l[109], left[309])
  assert.equal(l[110], -left[310])
})

test('reserve counts multichannel lookahead and short pages, protecting held samples from LRU eviction', async () => {
  const block = 16384,
    length = block * 3 + 67
  const { song, sources, clip } = testSession(length)
  for (let i = 2; i < 6; i++) sources.fixture.channels.push(signal(length, i * 85))
  clip.channel = 5
  clip.channelRight = 3
  song.master.effects = [testEffect('limiter', { lookahead: 5 })]
  const file = recordingWave(sources.fixture)
  const streamed = await streamSource('fixture', file, await inspectPcm(file))
  const info = streamed.stream!
  const e = new Renderer(song, { fixture: streamed })
  const size = block * 6 * 4
  e.cacheLimit(2 * size)
  e.feed('fixture', 0, await readBlock(info, 0))
  e.feed('fixture', 2, await readBlock(info, 2))
  assert.deepEqual(e.reserve(block - 100, 1), { bytes: 2 * size, pages: [{ id: 'fixture', index: 1 }] })
  e.feed('fixture', 1, await readBlock(info, 1))
  assert.deepEqual(e.reserve(0, block), { bytes: 2 * size, pages: [] })
  assert.deepEqual(e.reserve(block * 3, 1), { bytes: 67 * 6 * 4, pages: [{ id: 'fixture', index: 3 }] })
  assert.equal(e.reserve(0, length).bytes, length * 6 * 4)
  e.releaseSources(block)
  assert.equal(e.reserve(block - 1, 1000).bytes, size)
  const a = new Float32Array(block),
    b = new Float32Array(block)
  e.render(a, b)
  assert.equal(e.stats.underruns, 0)
  assert.deepEqual(a, sources.fixture.channels[5].slice(0, block))
  assert.deepEqual(b, sources.fixture.channels[3].slice(0, block))
})

test('the anti-alias cutoff follows each local warp ratio without dulling later unity segments', () => {
  const { song, sources, left, right, clip } = testSession(84000)
  clip.length = 72000
  clip.warp = [
    { frame: 0, source: 0 },
    { frame: 12000, source: 24000 },
    { frame: 72000, source: 84000 },
  ]
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.sin((i * 2 * Math.PI * 15000) / 48000)
    right[i] = -left[i]
  }
  for (const reverse of [false, true]) {
    clip.reverse = reverse
    const a = new Float32Array(clip.length),
      b = new Float32Array(a.length)
    const renderer = new Renderer(song, sources)
    renderer.render(a, b)
    if (reverse) {
      a.reverse()
      b.reverse()
    }
    let alias = 0
    for (let i = 1024; i < 11008; i++) alias += a[i] * a[i]
    assert.ok(10 * Math.log10((2 * alias) / (11008 - 1024)) < -95)
    assert.deepEqual(a.slice(12048), left.slice(24048))
    assert.deepEqual(b.slice(12048), right.slice(24048))
    renderer.seek(16513)
    const x = new Float32Array(2000)
    renderer.render(x, new Float32Array(x.length))
    if (reverse) a.reverse()
    assert.deepEqual(x, a.slice(16513, 18513))
  }
})
