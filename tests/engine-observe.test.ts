import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChannelWindow, WINDOW_FRAMES } from '../src/engine/observe'
import { Renderer } from '../src/engine/render'
import { testEffect, testSession } from '../scripts/engine-fixtures'

test('channel analysis gets exact post-insert stereo windows with a zero fader and stays isolated from rendering', () => {
  const { song, track, sources } = testSession(32768)
  track.effects = [testEffect('eq', { freq: 2710, q: 1.5, gain: 8 })]
  const reference = new Renderer(song, sources)
  const l = new Float32Array(8192),
    r = new Float32Array(l.length)
  reference.render(l, r)
  track.gainDb = -120
  const e = new Renderer(song, sources)
  const packets: { l: Float32Array; r: Float32Array }[] = []
  const observer = new ChannelWindow(track.id, 1, 48000, (_token, left, right) => {
    packets.push(structuredClone({ l: left, r: right }, { transfer: [left.buffer, right.buffer] }))
  })
  e.observe(observer)
  const a = new Float32Array(8192),
    b = new Float32Array(a.length)
  e.render(a, b)
  assert.ok(a.every((x) => x === 0) && b.every((x) => x === 0))
  assert.equal(packets.length, 1)
  assert.deepEqual(packets[0].l, l.slice(0, WINDOW_FRAMES))
  assert.deepEqual(packets[0].r, r.slice(0, WINDOW_FRAMES))
  assert.equal(observer.dropped, 1)
  observer.recycle(1, packets[0].l.slice(), packets[0].r.slice())
  e.seek(0)
  e.render(a, b)
  assert.equal(packets.length, 2)
  assert.deepEqual(packets[1].l, packets[0].l)
  e.observe()
  observer.recycle(1, packets[1].l.slice(), packets[1].r.slice())
  e.render(a, b)
  assert.equal(packets.length, 2)
})

test('observer throttles without queueing stale windows and requires a fresh complete frame history after suspension', () => {
  const snapshots: Float32Array[] = []
  const observer = new ChannelWindow('out', 18, 48000, (_token, l) => {
    snapshots.push(l.slice())
  })
  let offset = 0
  const send = (count: number) => {
    const x = Float64Array.from({ length: count }, (_, i) => offset + i)
    observer.push(x, x, count)
    offset += count
  }
  for (let i = 0; i < 150; i++) send(128)
  assert.equal(snapshots.length, 1)
  assert.ok(observer.dropped >= 4)
  observer.recycle(18, new Float32Array(WINDOW_FRAMES), new Float32Array(WINDOW_FRAMES))
  observer.enable(false)
  for (let i = 0; i < 12; i++) send(1024)
  observer.enable(true)
  const expected = offset
  for (let i = 0; i < 31; i++) send(128)
  assert.equal(snapshots.length, 1)
  send(128)
  assert.equal(snapshots.length, 2)
  assert.deepEqual(
    snapshots[1],
    Float32Array.from({ length: WINDOW_FRAMES }, (_, i) => expected + i),
  )
})
