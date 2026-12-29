/** Generated noise only. No device, Web Audio context or file destination. */
import assert from 'node:assert/strict'
import { signal } from '../scripts/engine-fixtures'
import { newTrack } from '../src/domain'
import { Renderer } from '../src/engine/render'
import type { Song } from '../src/model'
import { layouts } from '../src/spatial/model'
import { renderSpatial } from '../src/spatial/render'
import { spatialFixture } from './spatial-fixtures'

const rate = 48000
const duration = 12
const frames = duration * rate
const f = await spatialFixture('7.1.4', rate, 12, rate, (channels) => {
  for (const [i, c] of channels.entries()) c.set(signal(rate, 87228 + i))
})
const order = layouts['7.1.4']
for (const feed of f.profile.routes) feed.gainDb = -18
f.profile.objects = []
f.song.tracks = []
for (let i = 0; i < 32; i++) {
  const t = newTrack('audio', 'Probe ' + i, i)
  t.gainDb = -24
  t.clips = Array.from({ length: duration }, (_, n) => ({
    ...f.clip,
    id: 'plane-' + i + '-' + n,
    start: n * rate,
    channel: i % 12,
    channelRight: (i + 1) % 12,
  }))
  f.song.tracks.push(t)
  if (i === 0) for (const feed of f.profile.routes) feed.trackId = t.id
  for (const side of [0, 1])
    f.profile.routes.push({
      id: 'print-' + i + '-' + side,
      trackId: t.id,
      signal: side ? 'right' : 'left',
      to: order[(2 * i + side) % 12],
      gainDb: -6,
    })
  if (i < 16)
    f.profile.objects.push({
      id: 'motion-' + i,
      name: 'Motion ' + i,
      signal: 'mid',
      trackId: t.id,
      gainDb: 0,
      points: Array.from({ length: 49 }, (_, j) => ({
        frame: j * 12000,
        azimuth: ((i * 31 + j * 43) % 360) - 180,
        elevation: (j * 13 + i * 27) % 90,
      })),
    })
}
const ordinary = { ...f.song, spatial: undefined }
function stereo(song: Song, length: number) {
  const r = new Renderer(song, f.sources)
  const left = new Float32Array(128),
    right = new Float32Array(128)
  const durations: number[] = []
  let checksum = 0
  for (let i = 0; i < length; i += 128) {
    const start = performance.now()
    r.render(left, right)
    durations.push(performance.now() - start)
    checksum += left[17] + right[105]
  }
  assert.equal(r.faults, 0)
  durations.sort((a, b) => a - b)
  const percentile = (q: number) => +durations[Math.floor(durations.length * q)].toFixed(4)
  return {
    checksum,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: +durations.at(-1)!.toFixed(4),
  }
}
stereo(ordinary, rate)
stereo(f.song, rate)
for (const reverse of [false, true]) {
  const a = stereo(reverse ? f.song : ordinary, frames),
    b = stereo(reverse ? ordinary : f.song, frames)
  assert.equal(a.checksum, b.checksum)
  console.log('128-sample stereo quanta (ms)', reverse ? { profile: a, plain: b } : { plain: a, profile: b })
}
for (const action of ['bed', 'adm'] as const) {
  let size = 0,
    writes = 0,
    largest = 0
  const started = performance.now()
  const result = await renderSpatial(
    f.song,
    f.sources,
    { profileId: f.profile.id, action },
    {},
    async (bytes, at) => {
      assert.equal(size, at)
      largest = Math.max(largest, bytes.length)
      writes++
      size += bytes.length
    },
  )
  const seconds = (performance.now() - started) / 1000
  assert.equal(result.bytes, size)
  assert.equal(result.frames, frames)
  assert.equal(result.levels.length, 12)
  assert.equal(result.objects.length, 16)
  assert.ok(result.levels.every((m) => m.peak > 0 && m.truePeak < 1))
  console.log(action, {
    seconds: +seconds.toFixed(3),
    timesRealtime: +(duration / seconds).toFixed(2),
    size,
    writes,
    largest,
  })
}
