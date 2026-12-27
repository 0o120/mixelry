import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sliceClip, sourceFrame } from '../src/domain'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { sourceAt, PageCache } from '../src/engine/pages'
import { Scrubber } from '../src/engine/scrub'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { readBlock, streamSource } from '../src/media/stream'
import { testSession } from '../scripts/engine-fixtures'
import type { AudioClip, Song } from '../src/model'
import type { SourceMap } from '../src/engine/pages'

const rates = [24000, 44100, 48000, 88200, 96000, 192000]
function render(song: Song, sources: SourceMap, rate: number, length: number, start = 0, chunk = 179) {
  const engine = new Renderer(song, sources, rate)
  engine.seekOutputSample(start)
  const l = new Float32Array(length),
    r = new Float32Array(length)
  for (let i = 0; i < length; i += chunk) engine.render(l, r, i, Math.min(chunk, length - i))
  assert.equal(engine.faults, 0)
  return [l, r]
}

function compare(a: Float32Array[], b: Float32Array[], label: string, tolerance = 0) {
  let peak = 0,
    where = -1
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < a[c].length; i++) {
      const error = Math.abs(a[c][i] - b[c][i])
      if (error > peak) {
        peak = error
        where = i
      }
    }
  assert.ok(peak <= tolerance, label + ' error ' + peak + ' at ' + where)
}

test('native reverse includes the exact first and final impulses at six rates, resident and streamed', async () => {
  for (const rate of rates) {
    const { song, sources, clip, left, right } = testSession(rate, rate)
    clip.reverse = true
    left[0] = 0.5
    left[rate - 1] = 1.125
    right[0] = -0.25
    right[rate - 1] = -0.75
    const expected = [left.slice().reverse(), right.slice().reverse()]
    const file = recordingWave(sources.fixture)
    const stream = await streamSource('fixture', file, await inspectPcm(file))
    for (const warped of [false, true]) {
      if (warped)
        clip.warp = [
          { frame: 0, source: 0 },
          { frame: 24000, source: rate / 2 },
          { frame: 48000, source: rate },
        ]
      const resident = render(song, sources, rate, rate)
      assert.equal(resident[0][0], 1.125)
      assert.equal(resident[1][rate - 1], -0.25)
      compare(resident, expected, 'resident ' + rate)
      const engine = new Renderer(song, { fixture: stream }, rate)
      const l = new Float32Array(rate),
        r = new Float32Array(rate)
      for (let i = 0; i < rate; i += 3111) {
        const n = Math.min(3111, rate - i)
        for (const page of engine.need(engine.frame, Math.ceil(n * engine.step))) {
          engine.feed('fixture', page.index, await readBlock(stream.stream!, page.index))
        }
        engine.render(l, r, i, n)
      }
      assert.equal(engine.stats.missingFrames, 0)
      compare([l, r], expected, 'streamed ' + rate)
      const start = rate - 500
      compare(
        render(song, sources, rate, 500, start, 103),
        expected.map((p) => p.slice(start)),
        'late seek ' + rate,
      )
    }
  }
})

test('a reverse rendered at a different rate mirrors the forward samples on that output clock', () => {
  for (const [source, rate] of [
    [44100, 48000],
    [48000, 44100],
    [48000, 96000],
    [96000, 44100],
    [88200, 96000],
  ]) {
    const { song, clip, sources } = testSession(source, source)
    const forward = render(song, sources, rate, rate)
    clip.reverse = true
    const backward = render(song, sources, rate, rate, 0, 211)
    compare(
      backward,
      forward.map((p) => p.reverse()),
      source + '/' + rate,
      1e-7,
    )
    for (const frame of [0, 129, 9000, 47999]) {
      assert.ok(Math.abs(sourceAt(clip, frame, source / 48000) - sourceFrame(clip, source, frame)) < 1e-8)
    }
  }
})

test('fractional durations use one rounded native window, including project edge padding', () => {
  for (const rate of rates)
    for (const extra of [1, 3, 11]) {
      const { song, sources, clip } = testSession(rate / 2 + extra, rate)
      const length = Math.round((clip.length * rate) / 48000)
      const forward = render(song, sources, rate, length)
      clip.reverse = true
      compare(
        render(song, sources, rate, length),
        forward.map((p) => p.reverse()),
        rate + ' +' + extra,
      )
    }
})

test('a split reverse matches uninterrupted playback at a nonzero project start with late selections', () => {
  for (const rate of [44100, 48000, 88200, 96000])
    for (const output of [44100, 48000, 96000]) {
      const frames = rate / 2 + 3
      const { song, track, clip, sources } = testSession(frames, rate)
      clip.reverse = true
      clip.start = 137
      const assets = {
        fixture: {
          id: 'fixture',
          name: 'probe',
          rate,
          channels: 2,
          frames,
          codec: 'PCM',
          bits: 32,
          size: frames * 8,
        },
      }
      const map = new TempoMap(song.tempo)
      const length = Math.round(((clip.start + clip.length) * output) / song.rate)
      const full = render(song, sources, output, length)
      const cuts = [137, 139, 6247, 15901, 16384, clip.start + clip.length]
      track.clips = cuts.slice(1).map((end, i) => ({
        ...sliceClip(clip, { start: cuts[i], end }, map, assets),
        id: 'slice-' + i,
      }))
      const label = rate + ' to ' + output
      compare(
        render(song, sources, output, length, 0, 267),
        full,
        'split ' + label,
        rate === output ? 0 : 1e-7,
      )
      const start = Math.floor(length * 0.64)
      compare(
        render(song, sources, output, length - start, start),
        full.map((x) => x.slice(start)),
        'seek ' + label,
        1e-7,
      )
    }
})

test('fractional slips stay fractional and dry scrubbing follows the same native reversal', () => {
  for (const rate of [44100, 96000]) {
    const { song, clip, sources, left } = testSession(rate, rate)
    clip.reverse = true
    const scrub = new Scrubber(1, song, sources, new PageCache(), new TempoMap(song.tempo), rate, {
      clipIds: [clip.id],
      frame: 0,
      speed: 1,
      gainDb: 0,
    })
    const l = new Float32Array(1024),
      r = new Float32Array(l.length)
    scrub.render(l, r)
    for (let i = 600; i < l.length; i++) assert.equal(l[i], left[rate - 1 - i])
    const moved: AudioClip = { ...clip, offset: 0.3125 }
    song.tracks[0].clips = [moved]
    const shifted = render(song, sources, rate, 1000)
    assert.ok(shifted[0].some((x, i) => Math.abs(x - left[rate - 1 - i]) > 0.01))
  }
})
