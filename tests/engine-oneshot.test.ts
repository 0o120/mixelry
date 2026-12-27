import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MidiClip, Sources } from '../src/model'
import { Deck } from '../src/engine/deck'
import { Renderer, tailFrames, tailSamples } from '../src/engine/render'
import { testSong, testTrack } from '../scripts/engine-fixtures'

function session() {
  const song = testSong(),
    track = testTrack('pads', 'instrument')
  const clip: MidiClip = {
    id: 'test',
    kind: 'midi',
    name: 'Hit',
    start: 0,
    startTick: 0,
    length: 2000,
    lengthTicks: 80,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    controllers: [],
    notes: [{ id: 'probe', tick: 0, pitch: 46, duration: 1, velocity: 127 }],
  }
  const sample = Float32Array.from({ length: 6000 }, (_, i) => 0.25 + (i % 64) / 1024)
  const sources: Sources = {
    long: { rate: 48000, channels: [sample] },
    short: { rate: 48000, channels: [new Float32Array(225).fill(-0.5)] },
  }
  track.clips = [clip]
  track.instrument = {
    type: 'sampler',
    params: { oneShot: 1, attack: 0, release: 0.001, gainDb: 0, bendRange: 12 },
    zones: [
      { assetId: 'long', root: 46, low: 46, high: 46, group: 1, minVelocity: 60 },
      { assetId: 'short', root: 46, low: 46, high: 46, group: 1, maxVelocity: 59 },
      { assetId: 'short', root: 42, low: 42, high: 42, group: 1 },
    ],
  }
  song.tracks = [track]
  return { song, track, clip, sources, sample }
}
test('an unlooped one-shot plays to its native end after key-up or a print boundary, excluding later attacks', () => {
  const { song, track, clip, sources, sample } = session()
  clip.notes.push({ id: 'after', tick: 10, pitch: 42, duration: 1, velocity: 127 })
  assert.equal(tailFrames(song, sources), 6000)
  assert.equal(tailSamples(song, sources, 44100), 5513)
  const e = new Renderer(song, sources)
  e.releaseSources(250)
  const a = new Float32Array(6200),
    b = new Float32Array(a.length)
  e.render(a, b)
  assert.deepEqual(a.slice(0, sample.length), sample)
  assert.ok(a.slice(sample.length).every((x) => x === 0))
  delete track.instrument!.params.oneShot
  const old = new Renderer(song, sources)
  old.releaseSources(250)
  old.render(a, b)
  assert.ok(a.slice(73).every((x) => x === 0))
  track.instrument!.params.oneShot = 1
  Object.assign(track.instrument!.zones![0], { loopStart: 100, loopEnd: 500 })
  const loop = new Renderer(song, sources)
  loop.releaseSources(250)
  loop.render(a, b)
  assert.ok(a.slice(73).every((x) => x === 0))
})

test('one-shot live and arranged voices share the integrated bend clock through natural release and seek', () => {
  const { song, track, clip, sources } = session()
  clip.controllers = [{ tick: 40, channel: 0, cc: -1, value: -8192 }]
  assert.equal(tailFrames(song, sources), 11000)
  const e = new Renderer(song, sources)
  const a = new Float32Array(11200),
    b = new Float32Array(a.length)
  e.render(a, b)
  assert.ok(a[10999] > 0.05)
  assert.ok(a.slice(11000).every((x) => x === 0))
  e.seek(10417)
  const late = new Float32Array(450)
  e.render(late, new Float32Array(late.length))
  assert.deepEqual(late, a.slice(10417, 10867))
  track.clips = []
  const deck = new Deck(song, sources, 48000)
  const live = new Float32Array(a.length)
  deck.note(track.id, 46, 127)
  deck.note(track.id, 46, 0)
  deck.render(live.subarray(0, 1000), b.subarray(0, 1000))
  assert.ok(deck.renderer.pendingNotes)
  deck.control(track.id, -1, -8192)
  deck.render(live.subarray(1000), b.subarray(1000))
  assert.deepEqual(live, a)
  assert.equal(deck.renderer.pendingNotes, false)
})

test('choke groups, quiet layers, panic and stop retain priority over one-shot mode', () => {
  const { song, track, clip, sources } = session()
  clip.notes.push({ id: 'hat', tick: 10, pitch: 42, duration: 1, velocity: 127 })
  const a = new Float32Array(2048),
    b = new Float32Array(a.length)
  new Renderer(song, sources).render(a, b)
  assert.equal(a[347], -0.5)
  assert.ok(a.slice(475).every((x) => x === 0))
  clip.notes.length = 1
  clip.notes[0].velocity = 58
  assert.equal(tailFrames(song, sources), 225)
  new Renderer(song, sources).render(a, b)
  assert.ok(a[224] < 0)
  assert.equal(a[225], 0)
  track.clips = []
  for (const message of ['stop', 'panic'] as const) {
    const deck = new Deck(song, sources, 48000)
    deck.note(track.id, 46, 120)
    deck.render(a, b)
    assert.ok(a[1800] > 0.1)
    deck[message]()
    deck.render(a, b)
    assert.ok(a.slice(290).every((x) => x === 0))
    assert.equal(deck.renderer.pendingNotes, false)
  }
})
