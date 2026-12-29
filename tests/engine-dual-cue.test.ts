import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testTrack, testClip, testSession, testEffect } from '../scripts/engine-fixtures'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import type { SourceMap } from '../src/engine/pages'
import { estimateResources } from '../src/engine/resources'
import type { CueMix, Song } from '../src/model'

const half = 20 * Math.log10(0.5)
const send = (id: string, pre = true): CueMix => ({ gainDb: 0, tracks: { [id]: { db: 0, pre } } })
function stereo(n = 48000) {
  const f = testSession(n)
  const second = testTrack('second')
  second.clips = [testClip('second', n)]
  f.left.fill(0.125)
  f.right.fill(-0.0625)
  f.track.gainDb = half
  f.sources.second = {
    rate: 48000,
    channels: [new Float32Array(n).fill(-0.25), new Float32Array(n).fill(0.5)],
  }
  second.gainDb = half
  f.song.tracks.push(second)
  f.song.cue = send('audio')
  f.song.cueB = send('second', false)
  return { ...f, second }
}
function next(deck: Deck, n: number) {
  const channels = Array.from({ length: 6 }, () => new Float32Array(n))
  const [l, r, a, b, c, d] = channels
  deck.render(l, r, a, b, c, d)
  return channels
}
function matches(values: Float32Array, expected: number, from = 0) {
  for (let i = from; i < values.length; i++)
    assert.ok(
      Math.abs(values[i] - expected) < 1e-7,
      'Mismatch at ' + i + ': ' + values[i] + ' vs ' + expected,
    )
}
test('two compensated monitor paths keep independent levels and pre/post decisions while the master and capture remain identical', () => {
  for (const rate of [44100, 48000, 96000]) {
    const { song, sources, track, second } = stereo()
    song.master.effects = [testEffect('limiter', { threshold: 0, lookahead: 15 })]
    second.effects = [{ ...testEffect('limiter', { threshold: 0, lookahead: 4 }), id: 'second-delay' }]
    track.pan = 1
    const deck = new Deck(song, sources, rate)
    deck.play(8000, true)
    const print = new Renderer(song, sources, rate)
    print.seek(8000)
    const capture: number[] = []
    deck.capture('master', (l, r, n) => {
      for (let i = 0; i < n; i++) capture.push(l[i], r[i])
    })
    let at = 0
    for (const n of [31, 127, 2048, 128, 253, 3073, 89]) {
      const [l, r, a, b, c, d] = next(deck, n)
      const x = new Float32Array(n),
        y = x.slice()
      print.render(x, y)
      assert.deepEqual(l, x)
      assert.deepEqual(r, y)
      matches(a, 0.125)
      matches(b, -0.0625)
      matches(c, -0.125)
      matches(d, 0.25)
      for (let i = 0; i < n; i++) {
        assert.equal(Math.fround(capture[at++]), l[i])
        assert.equal(Math.fround(capture[at++]), r[i])
      }
    }
    assert.equal(at, capture.length)
  }
})
test('each cue can request the count-in and click without leaking into the other cue, master or printed bus', () => {
  for (const selected of ['cue', 'cueB'] as const) {
    const { song, sources } = stereo()
    for (const source of Object.values(sources)) for (const c of source.channels) c.fill(0)
    song[selected]!.click = true
    const deck = new Deck(song, sources, 48000)
    deck.play(0, true, 1)
    let frames = 0
    deck.capture('master', (l, r, n) => {
      frames += n
      for (let i = 0; i < n; i++) assert.ok(l[i] === 0 && r[i] === 0)
    })
    const [l, r, a, b, c, d] = next(deck, 26000)
    assert.equal(frames, 2000)
    matches(l, 0, 24000)
    matches(r, 0, 24000)
    assert.deepEqual(a, b)
    assert.deepEqual(c, d)
    const click = selected === 'cue' ? a : c
    const silent = selected === 'cue' ? c : a
    assert.ok(click.subarray(0, 2000).some((v) => v > 0.05))
    assert.ok(click.subarray(24000).some((v) => v > 0.05))
    matches(silent, 0)
  }
})
test('cue B controls smooth over 5 ms, survive rapid graph handoffs and can retire without disturbing A', () => {
  const { song, sources } = stereo()
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  next(deck, 128)
  deck.setCue(send('second', true), 'b')
  const transition = next(deck, 342)
  matches(transition[2], 0.125)
  assert.equal(transition[4][119], -0.1875)
  matches(transition[4], -0.25, 239)
  const hold = { ...song, cueB: send('second', true) }
  for (let i = 0; i < 10; i++) {
    deck.update({ ...hold, name: 'handoff ' + i }, sources)
    const [l, r, a, b, c, d] = next(deck, 81)
    matches(l, -0.0625)
    matches(r, 0.21875)
    matches(a, 0.125)
    matches(b, -0.0625)
    matches(c, -0.25)
    matches(d, 0.5)
  }
  deck.setCue(undefined, 'b')
  const tail = next(deck, 480)
  matches(tail[2], 0.125)
  matches(tail[4], 0, 239)
  assert.equal(deck.hasCueB, false)
  const [, , a, , c] = next(deck, 512)
  matches(c, 0)
  matches(a, 0.125)
})
test('a B-only cue follows scene switches and cancelled launches across a running clock', () => {
  const { song, sources } = stereo()
  delete song.cue
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const scene: Song = { ...song, cueB: send('audio') }
  deck.schedule(scene, sources, 442, 1)
  const [, , a, , c] = next(deck, 650)
  matches(a, 0)
  matches(c.subarray(0, 442), -0.125)
  matches(c, 0.125, 442)
  deck.cancel(1)
  const restored = next(deck, 441)
  matches(restored[2], 0)
  matches(restored[4], -0.125, 288)
  deck.seek(300)
  const sought = next(deck, 440)
  matches(sought[4], -0.125, 288)
  deck.stop()
  const stopped = next(deck, 441)
  matches(stopped[4], 0, 288)
})
test('cue scratch estimates scale with send count and retain no route or performer names', () => {
  const { song, sources } = stereo()
  const neither = estimateResources({ ...song, cue: undefined, cueB: undefined }, sources)
  const primary = estimateResources({ ...song, cueB: undefined }, sources)
  song.cueB!.name = 'Personal headphone name'
  const both = estimateResources(song, sources)
  assert.equal(neither.cueScratchBytes, 0)
  assert.equal(primary.cueRoutes, 1)
  assert.equal(both.cueRoutes, 2)
  assert.equal(both.workletBytes - neither.workletBytes, both.cueScratchBytes)
  assert.ok(!JSON.stringify(both).includes('Personal headphone name'))
})

test('count-in follows each cue fader, click switch and removal within its ramp', () => {
  const { song, sources } = stereo()
  song.cue!.click = song.cueB!.click = true
  const deck = new Deck(song, sources, 48000)
  deck.play(0, true, 3)
  next(deck, 24)
  deck.setCue({ ...song.cue!, gainDb: -120 })
  deck.setCue(undefined, 'b')
  const [main, , a, , b] = next(deck, 512)
  assert.ok(main.subarray(240).some((x) => Math.abs(x) > 0.001))
  assert.ok(Math.abs(a[0]) > 0.9 * Math.abs(main[0]))
  assert.ok(Math.abs(b[0]) > 0.9 * Math.abs(main[0]))
  matches(a, 0, 239)
  matches(b, 0, 239)
  assert.equal(deck.hasCueB, false)
  const [nextClick, , x, , y] = next(deck, 24576)
  assert.ok(nextClick.some((v) => v > 0.01))
  matches(x, 0)
  matches(y, 0)
})

test('unrelated edits leave cue send and output ramps on the same absolute sample', () => {
  const { song, sources } = stereo()
  const a = { ...song.cue!, gainDb: half },
    b = send('second', true)
  const ref = new Deck(song, sources, 48000),
    live = new Deck(song, sources, 48000)
  for (const d of [ref, live]) {
    d.play(0)
    next(d, 64)
    d.setCue(a)
    d.setCue(b, 'b')
    next(d, 64)
  }
  live.setCue({ ...b, name: 'Performer' }, 'b')
  live.update({ ...song, cue: a, cueB: b, name: 'Graph change' }, sources)
  const expected = next(ref, 256),
    actual = next(live, 256)
  for (const channel of [0, 1, 2, 3, 4, 5]) matchesAgainst(actual[channel], expected[channel])
})
function matchesAgainst(actual: Float32Array, expected: Float32Array) {
  for (let i = 0; i < expected.length; i++)
    assert.ok(
      Math.abs(actual[i] - expected[i]) < 1e-7,
      'Mismatch at ' + i + ' · ' + actual[i] + ' vs ' + expected[i],
    )
}

test('a cue removed just before stop is not rearmed during a later take', () => {
  const { song, sources } = stereo()
  song.cueB!.click = true
  const d = new Deck(song, sources, 48000)
  d.play(0)
  next(d, 256)
  d.setCue(undefined, 'b')
  d.stop()
  next(d, 1024)
  assert.equal(d.hasCueB, false)
  d.play(0, true, 2)
  const [main, , , , b] = next(d, 1500)
  assert.ok(main.some((v) => v > 0.01))
  matches(b, 0)
})

test('a delayed media replacement cannot restore an obsolete cue level or removed send', () => {
  const f = testSession(32768)
  f.song.cue = send('audio')
  f.song.cueB = send('audio')
  f.left.fill(0.5)
  f.right.fill(-0.5)
  const d = new Deck(f.song, f.sources, 48000)
  d.play(0)
  next(d, 128)
  const changed = structuredClone(f.song)
  const clip = changed.tracks[0].clips[0]
  if (clip.kind !== 'audio') throw Error('Missing audio')
  clip.assetId = 'new'
  const sources: SourceMap = {
    new: { rate: 48000, channels: [], stream: { id: 'new', frames: 32768, channels: 2, blockSize: 16384 } },
  }
  d.update(changed, sources, undefined, new Set([clip.id]))
  assert.equal(d.renderer.song, f.song)
  d.setCue({ ...f.song.cue, gainDb: half }, 'a')
  d.setCue(undefined, 'b')
  const passed = next(d, 600)
  matches(passed[2], 0.25, 239)
  matches(passed[4], 0, 239)
  for (let i = 0; i < 2; i++) {
    d.pages.feed('new', i, [new Float32Array(16384).fill(0.25), new Float32Array(16384).fill(-0.25)])
    d.checkLaunch()
  }
  assert.equal(d.renderer.song, changed)
  assert.equal(d.hasCueB, false)
  const activated = next(d, 700)
  matches(activated[2], 0.125, 288)
  matches(activated[4], 0)
})
