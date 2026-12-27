import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CaptureRing } from '../src/engine/capture-ring'
import { CHUNK } from '../src/engine/protocol'
import { Deck } from '../src/engine/deck'
import { Renderer } from '../src/engine/render'
import { testEffect, testSession } from '../scripts/engine-fixtures'

test('shared queue preserves slot ownership under pressure, counter overflow and short final packets', () => {
  const producer = new CaptureRing(2)
  const consumer = new CaptureRing(2, producer.memory)
  const count = producer.free
  const counter = new Uint32Array(producer.memory)
  const start = 0xfffffff9
  counter[0] = counter[16] = start
  for (let i = 0; i < count; i++) {
    const [a, b] = producer.writable()!
    a.fill(i + 1)
    b.fill(-i - 1)
    producer.publish()
  }
  assert.equal(producer.free, 0)
  assert.equal(producer.writable(), undefined)
  const first = consumer.read(start, CHUNK)
  const reused = producer.writable()!
  reused[0].fill(32)
  reused[1].fill(-32)
  producer.publish()
  assert.ok(first[0].every((x) => x === 1))
  for (let i = 1; i < count; i++) {
    const block = consumer.read(start + i, CHUNK)
    assert.ok(block[0].every((x) => x === i + 1))
    assert.ok(block[1].every((x) => x === -i - 1))
  }
  const tail = consumer.read(start + count, 3)
  assert.equal(tail[0].length, 3)
  assert.ok(tail[0].every((x) => x === 32))
  assert.equal(producer.free, count)
  assert.throws(() => consumer.read(start + count + 1, 3))
})

test('post-fader internal recording excludes count-in and click, is PDC aligned, and survives a graph edit', () => {
  const { song, track, sources } = testSession(12000)
  track.pan = 0.35
  track.effects = [testEffect('eq', { freq: 2000, q: 1.4, gain: 2 })]
  song.master.effects = [testEffect('limiter', { lookahead: 7 })]
  const deck = new Deck(song, sources, 48000)
  deck.click = true
  deck.play(121, true, 1)
  const l = new Float32Array(8192),
    r = new Float32Array(8192)
  let written = 0
  deck.capture(track.id, (a, b, count) => {
    l.set(a.subarray(0, count), written)
    r.set(b.subarray(0, count), written)
    written += count
  })
  const count = new Float32Array(24000)
  deck.render(count, new Float32Array(24000))
  assert.equal(written, 0)
  assert.ok(count.some((v) => v !== 0))
  const output = new Float32Array(4096)
  deck.render(output, new Float32Array(4096))
  const changed = structuredClone(song)
  changed.master.gainDb = -3
  deck.update(changed, sources)
  deck.render(output, new Float32Array(4096))
  assert.equal(written, 8192)
  const expected = new Renderer(song, sources)
  expected.tap(track.id)
  expected.seek(121)
  const a = new Float32Array(l.length),
    b = new Float32Array(l.length)
  expected.render(a, b)
  assert.deepEqual(l, a)
  assert.deepEqual(r, b)
  deck.stop()
  deck.render(output, new Float32Array(4096))
  assert.equal(written, 8192)
})

test('a pre-armed graph with lookahead prints the exact first sample to a later-attached bus tap', () => {
  const { song, sources, track, left } = testSession(8192)
  const launch = structuredClone(song)
  launch.tracks[0].polarity = true
  launch.master.effects = [testEffect('limiter', { lookahead: 18, threshold: -1 })]
  const deck = new Deck(song, sources, 48000)
  deck.play(0, false, 0, true)
  deck.schedule(launch, sources, 320, 3)
  const output = new Float32Array(2048),
    capture = new Float32Array(2048)
  let n = 0
  deck.capture(track.id, (a, _b, length) => {
    capture.set(a.subarray(0, length), n)
    n += length
  })
  deck.render(output, new Float32Array(output.length))
  assert.equal(n, output.length)
  for (let i = 0; i < n; i++) {
    const expected = i < 320 ? left[i] : -left[i]
    assert.equal(capture[i], expected)
    assert.equal(output[i], expected)
  }
})
