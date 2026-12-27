import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Deck } from '../src/engine/deck'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { readBlock, streamSource } from '../src/media/stream'
import { testEffect, testSession, testTrack } from '../scripts/engine-fixtures'

test('the monitored meter follows B and the difference, and switching away from B has no silent hole', () => {
  const { song, sources, left, right } = testSession(48000)
  left.fill(0.25)
  right.fill(-0.5)
  const other = structuredClone(song)
  other.tracks[0].polarity = true
  const deck = new Deck(song, sources, 48000)
  deck.setReference(other, sources, 'b', 20 * Math.log10(0.5))
  deck.play(0)
  const a = new Float32Array(1024),
    b = new Float32Array(1024)
  deck.render(a, b)
  assert.equal(a[100], -0.125)
  assert.equal(b[100], 0.25)
  assert.deepEqual(deck.meters().master, [0.125, 0.25])
  deck.switch('difference', 0)
  deck.render(a, b)
  assert.equal(a[400], 0.5)
  assert.equal(b[400], -1)
  assert.deepEqual(deck.meters().master, [0.5, 1])
  deck.switch('b', 0)
  deck.render(a, b)
  deck.setReference(null, {}, 'a', 0)
  deck.render(a, b)
  assert.ok(Math.abs(a[0] + 0.25) < 0.002)
  for (let i = 1; i < a.length; i++) assert.ok(Math.abs(a[i] - a[i - 1]) < 0.002)
  assert.equal(a[400], 0.25)
  assert.ok(deck.referenceSettled)
})

test('replacing a playing reference crossfades from the previous B, preserves the longer timeline and keeps the exact clock', () => {
  const { song, sources, left, right } = testSession(8000)
  left.fill(0.25)
  right.fill(0.25)
  const b = structuredClone(song),
    c = structuredClone(song)
  b.tracks[0].polarity = true
  c.tracks[0].gainDb = 20 * Math.log10(2)
  song.tracks[0].clips[0].length = 1200
  const deck = new Deck(song, sources, 48000)
  deck.setReference(b, sources, 'b', 0)
  deck.play(0)
  const out = new Float32Array(1000),
    tmp = new Float32Array(1000)
  deck.render(out, tmp)
  deck.setReference(c, sources, 'b', 0)
  deck.render(out, tmp)
  assert.ok(out[0] < -0.24)
  assert.equal(out[299], 0.5)
  assert.equal(out[999], 0.5)
  assert.equal(deck.frame, 2000)
  assert.ok(deck.playing)
  assert.ok(deck.referenceSettled)
})

test('mid-song difference against a cloned revision nulls after one switch ramp, including tails and latency state', () => {
  const { song, sources, track } = testSession(60000)
  track.effects = [
    testEffect('eq', { freq: 845, gain: -12, q: 4 }),
    testEffect('delay', { time: 0.02, feedback: 0.33 }, 0.41),
    testEffect('reverb', { decay: 1.5, size: 0.55 }, 0.4),
    testEffect('limiter', { threshold: -8, lookahead: 5 }),
  ]
  const clone = structuredClone(song)
  clone.name = 'New version name'
  clone.tracks[0].color = '#00aaee'
  const same = sameRenderState(song, clone)
  assert.ok(same)
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const l = new Float32Array(10240),
    r = new Float32Array(l.length)
  deck.render(l, r)
  deck.setReference(clone, sources, 'difference', 0, same)
  deck.render(l, r)
  assert.ok(l.subarray(288).every((v) => v === 0))
  assert.ok(r.subarray(288).every((v) => v === 0))
  clone.tracks[0].effects[1].params.feedback = 0.3
  assert.equal(sameRenderState(song, clone), false)
})

test('a comparison during active mix, clip and send ramps preserves each compensated route independently', () => {
  const { song, track, sources, clip } = testSession(24000)
  const silent = testTrack('silent')
  silent.effects = [testEffect('limiter', { lookahead: 15 })]
  song.tracks.push(silent)
  track.sends = [{ to: 'master', db: -15, pre: false }]
  track.effects = [testEffect('eq', { freq: 1200, q: 1, gain: 9 })]
  song.master.effects = [testEffect('delay', { time: 0.01, feedback: 0.8 }, 0.45)]
  const next = {
    ...song,
    tracks: [
      {
        ...track,
        gainDb: -9,
        trimDb: 3,
        pan: 0.35,
        width: 0.67,
        clips: [{ ...clip, gainDb: -6 }],
        sends: [{ ...track.sends[0], db: -6 }],
        effects: [testEffect('eq', { freq: 2100, q: 10, gain: -3 })],
      },
      silent,
    ],
  }
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const l = new Float32Array(4000),
    r = new Float32Array(l.length)
  deck.render(l, r)
  deck.mix(mixerMoves(song, next)!)
  deck.render(l.subarray(0, 31), r.subarray(0, 31))
  deck.setReference(structuredClone(next), sources, 'difference', 0, true)
  deck.render(l, r)
  assert.ok(l.subarray(288).every((v) => v === 0))
  assert.ok(r.subarray(288).every((v) => v === 0))
})

test('visual color edits are equivalent but phase instrument color edits are audible', () => {
  const { song, track } = testSession(128)
  track.instrument = { type: 'phase', params: { color: 0.4 } }
  const next = structuredClone(song)
  next.tracks[0].color = '#abcdef'
  assert.ok(sameRenderState(song, next))
  next.tracks[0].instrument!.params.color = 0.6
  assert.equal(sameRenderState(song, next), false)
})

test('a streamed reference becomes audible only after its pages arrive, with no starvation or displaced playhead', async () => {
  const { song, sources, left, right } = testSession(48000)
  left.fill(0.5)
  right.fill(0.25)
  const response = structuredClone(song)
  response.tracks[0].polarity = true
  const blob = recordingWave(sources.fixture)
  const streamed = await streamSource('fixture', blob, await inspectPcm(blob))
  const deck = new Deck(song, sources, 48000)
  deck.play(0)
  const l = new Float32Array(2048),
    r = new Float32Array(l.length)
  deck.setReference(response, { fixture: streamed }, 'b', 0)
  assert.ok(deck.referenceWaiting)
  deck.render(l, r)
  assert.ok(l.every((v) => v === 0.5))
  deck.pages.feed('fixture', 0, await readBlock(streamed.stream!, 0))
  deck.checkLaunch()
  assert.ok(!deck.referenceWaiting)
  deck.render(l, r)
  assert.equal(l[288], -0.5)
  assert.equal(deck.frame, 4096)
  assert.equal(deck.pages.stats.underruns, 0)
})
