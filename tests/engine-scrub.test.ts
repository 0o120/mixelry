import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PageCache } from '../src/engine/pages'
import { Scrubber } from '../src/engine/scrub'
import { TempoMap } from '../src/engine/time'
import { tune } from '../src/engine/tuner'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { readBlock, streamSource } from '../src/media/stream'
import { testClip, testEffect, testSession } from '../scripts/engine-fixtures'

test('reverse jog follows the same bounded sample grid as forward at mixed output and travel rates', () => {
  for (const rate of [44100, 48000, 96000])
    for (const speed of [0.5, 1, 2]) {
      const { song, sources, clip } = testSession(rate, rate)
      const start = 4800,
        end = 15127
      const n = Math.ceil(((end - start) * rate) / (48000 * speed))
      const read = (back: boolean) => {
        const cursor = new Scrubber(1, song, sources, new PageCache(), new TempoMap(song.tempo), rate, {
          clipIds: [clip.id],
          speed: back ? -speed : speed,
          frame: back ? end : start,
          destination: back ? start : end,
          gainDb: 0,
        })
        const l = new Float32Array(n + 48),
          r = new Float32Array(n + 48)
        cursor.render(l, r)
        assert.equal(cursor.finished, true)
        assert.ok(l.subarray(n).every((value) => value === 0))
        return l.subarray(0, n)
      }
      const a = read(false),
        b = read(true)
      let max = 0
      for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(a[i] - b[n - i - 1]))
      assert.ok(max < 1e-6, rate + ' Hz, ' + speed + '× discrepancy ' + max)
    }
})

test('signed scrubbing reads exact dry clip samples, excluding inserts, category faders, click and unrelated clips', () => {
  const { song, track, sources, left, right, clip } = testSession(48000)
  clip.start = 1000
  clip.offset = 303
  clip.length = 20000
  clip.gainDb = 20 * Math.log10(0.5)
  track.gainDb = -120
  track.effects = [testEffect('limiter', { threshold: -24, lookahead: 3 })]
  track.clips.push({ ...testClip('fixture', 10000), id: 'other' })
  for (const speed of [1, -1]) {
    const cursor = new Scrubber(1, song, sources, new PageCache(), new TempoMap(song.tempo), 48000, {
      clipIds: [clip.id],
      frame: 11234,
      gainDb: 0,
      speed,
    })
    const l = new Float32Array(5300),
      r = new Float32Array(l.length)
    cursor.render(l, r)
    for (let i = 240; i < l.length; i++) {
      const index = 11234 + i * speed - clip.start + clip.offset
      assert.equal(l[i], 0.5 * left[index])
      assert.equal(r[i], 0.5 * right[index])
    }
    assert.equal(cursor.frame, 11234 + speed * l.length)
    cursor.finish(2500)
    cursor.render(l, r)
    assert.equal(cursor.destination, 2500)
    assert.ok(cursor.finished && l.subarray(240).every((x) => x === 0))
  }
})

test('signed varispeed preserves pitch ratio and avoids abrupt steps across repeated pointer relocation', () => {
  const { song, sources, left, right, clip } = testSession(96000)
  for (let i = 0; i < left.length; i++) left[i] = right[i] = Math.sin((2 * Math.PI * 320 * i) / 48000) * 0.5
  const cursor = new Scrubber(1, song, sources, new PageCache(), new TempoMap(song.tempo), 48000, {
    clipIds: [clip.id],
    frame: 32000,
    gainDb: 0,
    speed: 0.5,
  })
  const l = new Float32Array(12000),
    r = new Float32Array(l.length)
  cursor.render(l, r)
  assert.ok(Math.abs(tune(l, 48000)!.hz - 160) < 0.1)
  cursor.request(52000, -2, 1)
  cursor.render(l, r)
  assert.ok(Math.abs(tune(l, 48000)!.hz - 640) < 0.1)
  left.fill(0.5, 0, 48000)
  left.fill(-0.5, 48000)
  cursor.request(2000, 1, 2)
  cursor.render(l, r)
  cursor.request(72000, -1, 3)
  cursor.render(l, r)
  let change = 0
  for (let i = 1; i < l.length; i++) change = Math.max(change, Math.abs(l[i] - l[i - 1]))
  assert.ok(change < 0.008)
  cursor.request(1234, 0, 4)
  cursor.render(l, r)
  assert.equal(cursor.frame, 1234)
  assert.ok(l.subarray(240).every((x) => x === 0))
})

test('streamed reverse jog waits for complete pages and lands exactly on the committed boundary', async () => {
  const { song, sources, left, clip } = testSession(48000)
  const blob = recordingWave(sources.fixture)
  const source = await streamSource('fixture', blob, await inspectPcm(blob))
  const pages = new PageCache()
  const cursor = new Scrubber(3, song, { fixture: source }, pages, new TempoMap(song.tempo), 48000, {
    clipIds: [clip.id],
    frame: 17000,
    destination: 14500,
    gainDb: 0,
    speed: -1,
  })
  const l = new Float32Array(4096),
    r = new Float32Array(l.length)
  cursor.render(l, r)
  assert.ok(cursor.waiting && !cursor.finished && l.every((x) => x === 0))
  for (let index = 0; index < 2; index++) pages.feed('fixture', index, await readBlock(source.stream!, index))
  cursor.ready()
  cursor.render(l, r)
  assert.ok(cursor.finished)
  assert.equal(cursor.destination, 14500)
  for (let i = 240; i < 2260; i++) assert.equal(l[i], left[16999 - i])
  assert.ok(l.subarray(2500).every((x) => x === 0))
  assert.equal(pages.stats.underruns, 0)
})
