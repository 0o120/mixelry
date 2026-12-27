import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import { testEffect, testSession } from '../scripts/engine-fixtures'

const half = 20 * Math.log10(0.5)

test('aux cue is post-insert, selects pre/post fader, and remains aligned with a latent main bus', () => {
  const { song, sources, track, left, right } = testSession(24000)
  track.gainDb = half
  track.pan = 1
  track.polarity = true
  song.master.effects = [testEffect('limiter', { lookahead: 12 })]
  for (const pre of [true, false]) {
    song.cue = { gainDb: half, tracks: { [track.id]: { db: half, pre } } }
    const l = new Float32Array(8192),
      r = new Float32Array(l.length)
    const a = new Float32Array(l.length),
      b = new Float32Array(l.length)
    const deck = new Deck(song, sources, 48000)
    deck.play(0)
    deck.render(l, r, a, b)
    for (let i = 0; i < l.length; i++) {
      assert.equal(Math.abs(l[i]), 0)
      assert.equal(r[i], -right[i] * 0.5)
      if (pre) assert.equal(a[i], -left[i] * 0.25)
      else assert.equal(Math.abs(a[i]), 0)
      assert.equal(b[i], -right[i] * (pre ? 0.25 : 0.125))
    }
    const print = new Renderer(song, sources)
    print.render(a, b)
    assert.deepEqual(a, l)
    assert.deepEqual(b, r)
  }
})

test('independent cue click stays out of the main and printed samples, even in count-in', () => {
  const { song, sources, left, right } = testSession(24000)
  left.fill(0)
  right.fill(0)
  song.cue = { gainDb: half, click: true, tracks: {} }
  const deck = new Deck(song, sources, 48000)
  deck.play(0, true, 1)
  const l = new Float32Array(25000),
    r = new Float32Array(l.length)
  const a = new Float32Array(l.length),
    b = new Float32Array(l.length)
  let printed = 0
  deck.capture('master', (x, y, n) => {
    printed += n
    for (let i = 0; i < n; i++) assert.ok(x[i] === 0 && y[i] === 0)
  })
  deck.render(l, r, a, b)
  assert.equal(printed, 1000)
  assert.ok(l.slice(24000).every((v) => v === 0))
  assert.ok(a.slice(24000).some((v) => v > 0.05))
  assert.ok(a.slice(0, 1000).some((v) => v > 0.05))
  assert.deepEqual(a, b)
})

test('cue fader moves are smoothed and do not change the master or a previously rendered frame', () => {
  const { song, sources, left, right, track } = testSession(2500)
  left.fill(1)
  right.fill(-1)
  track.gainDb = -120
  song.cue = { gainDb: 0, tracks: { [track.id]: { db: 0, pre: true } } }
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const l = new Float32Array(512),
    r = new Float32Array(l.length)
  const a = new Float32Array(l.length),
    b = new Float32Array(l.length)
  deck.render(l, r, a, b)
  assert.ok(a.every((v) => v === 1))
  deck.setCue({ gainDb: 0, tracks: { [track.id]: { db: 0, pre: false } } })
  deck.render(l, r, a, b)
  assert.ok(l.every((v) => v === 0))
  assert.ok(Math.abs(a[119] - 0.5) < 1e-6)
  assert.ok(a.slice(239).every((v) => v === 0))
  assert.equal(deck.frame, 1024)
})
