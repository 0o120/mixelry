import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PCM, Zone } from '../src/model'
import { Renderer } from '../src/engine/render'
import { PageCache } from '../src/engine/pages'
import { Scrubber } from '../src/engine/scrub'
import { TempoMap } from '../src/engine/time'
import { mixerMoves } from '../src/engine/edits'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { readBlock, streamSource } from '../src/media/stream'
import { signal, testSession } from '../scripts/engine-fixtures'
import { testSong, testTrack } from '../scripts/engine-fixtures'
import { Deck } from '../src/engine/deck'

test('native channel selection survives direct, reverse, warp, FIR, fractional and streamed rendering', async () => {
  for (const rate of [48000, 44100, 96000]) {
    const { song, clip, sources } = testSession(38571, rate)
    const source = sources.fixture
    for (let i = 2; i < 6; i++) source.channels.push(signal(38571, 42565 + i))
    const file = recordingWave(source)
    const stream = await streamSource('fixture', file, await inspectPcm(file))
    for (const shape of ['plain', 'reverse', 'fractional', 'warp']) {
      const c = { ...clip, reverse: shape === 'reverse', offset: shape === 'fractional' ? 0.3 : 0 }
      if (shape === 'warp')
        c.warp = [
          { frame: 0, source: 0 },
          { frame: 9000, source: 6500 },
          { frame: c.length, source: 38571 },
        ]
      const render = async (source: PCM, left?: number, right?: number) => {
        const plan = {
          ...song,
          tracks: [{ ...song.tracks[0], clips: [{ ...c, channel: left, channelRight: right }] }],
        }
        const renderer = new Renderer(plan, { fixture: source })
        if (source.stream) {
          for (const request of renderer.need(0, c.length))
            renderer.feed(request.id, request.index, await readBlock(source.stream, request.index))
        }
        const a = new Float32Array(c.length),
          b = new Float32Array(c.length)
        renderer.render(a, b)
        assert.equal(renderer.stats.missingFrames, 0)
        return [a, b]
      }
      const expected = await render({ rate, channels: [source.channels[5], source.channels[2]] })
      for (const pcm of [source, stream]) {
        assert.deepEqual(await render(pcm, 5, 2), expected)
        if (shape === 'plain') {
          const [a, b] = await render(pcm, 5)
          assert.deepEqual(a, expected[0])
          assert.deepEqual(b, expected[0])
        }
      }
    }
  }
})

test('reverse dry scrubbing uses the selected pair and right-channel changes require a new plan', () => {
  const { song, clip, sources, track } = testSession(16000)
  sources.fixture.channels.push(signal(16000, 123), signal(16000, 3442))
  clip.channel = 3
  clip.channelRight = 1
  const preview = new Scrubber(1, song, sources, new PageCache(), new TempoMap(song.tempo), 48000, {
    clipIds: [clip.id],
    frame: 5817,
    gainDb: 0,
    speed: -1,
  })
  const a = new Float32Array(2048),
    b = new Float32Array(a.length)
  preview.render(a, b)
  for (let i = 240; i < a.length; i++) {
    assert.equal(a[i], sources.fixture.channels[3][5817 - i])
    assert.equal(b[i], sources.fixture.channels[1][5817 - i])
  }
  const next = { ...song, tracks: [{ ...track, clips: [{ ...clip, channelRight: 0 }] }] }
  assert.equal(mixerMoves(song, next), undefined)
  clip.channelRight = 7
  assert.throws(() => new Renderer(song, sources), /channel/)
  delete clip.channel
  clip.channelRight = 0
  assert.throws(() => new Renderer(song, sources), /channel/)
})

test('sample zones and sliced pads carry the original native pair throughout playback and preview', () => {
  const song = testSong(),
    track = testTrack('pads', 'instrument')
  const channels = Array.from({ length: 6 }, (_, i) => signal(1024, 8621 + i))
  const sources = { pads: { rate: 48000, channels } }
  const zone: Zone = {
    assetId: 'pads',
    low: 64,
    high: 64,
    root: 64,
    channel: 4,
    channelRight: 2,
    offset: 128,
    end: 768,
  }
  track.instrument = { type: 'sampler', params: { gainDb: 0, attack: 0 }, zones: [zone] }
  track.clips = [
    {
      kind: 'midi',
      id: 'trigger',
      start: 0,
      length: 12000,
      startTick: 0,
      lengthTicks: 480,
      name: 'Zone fixture',
      gainDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      controllers: [],
      notes: [{ id: 'key', tick: 0, duration: 120, pitch: 64, velocity: 127 }],
    },
  ]
  song.tracks.push(track)
  const l = new Float32Array(640),
    r = new Float32Array(640)
  new Renderer(song, sources).render(l, r)
  assert.deepEqual(l, channels[4].slice(128, 768))
  assert.deepEqual(r, channels[2].slice(128, 768))
  delete zone.channelRight
  const deck = new Deck(song, sources, 48000)
  deck.note(track.id, 64, 127)
  deck.render(l, r)
  assert.deepEqual(l, channels[4].slice(128, 768))
  assert.deepEqual(l, r)
  delete zone.channel
  new Renderer(song, sources).render(l, r)
  assert.deepEqual(l, channels[0].slice(128, 768))
  assert.deepEqual(r, channels[1].slice(128, 768))
})
