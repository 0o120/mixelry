import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { testClip } from '../scripts/engine-fixtures'
import { RATE } from '../src/model'
import { rhythm, tempoCandidates } from '../src/analysis/music'
import { beatGrid } from '../src/analysis/musical/grid'

function session(seconds: number, channels = 1, rate = RATE) {
  return {
    clip: testClip('reference', seconds * RATE),
    pcm: { rate, channels: Array.from({ length: channels }, () => new Float32Array(rate * seconds)) },
  }
}
function pulse(data: Float32Array, t: number, amp: number, rate = RATE) {
  data[Math.round(t * rate)] = amp
}
function sequence(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32
}

test('fit the beat origin across observations, reject a late first attack and retain unrounded sample spacing', () => {
  const bpm = 103.714,
    beat = (RATE * 60) / bpm
  const events = Array.from({ length: 168 }, (_, i) => ({
    frame: Math.round(11032 + beat * i) + (i === 0 ? 2080 : 0),
    strength: 1,
  }))
  const c = tempoCandidates(events)[0]
  assert.equal(c.bpm, 103.71)
  assert.ok(Math.abs(c.phase - 11032) <= 1)
  const grid = beatGrid(c.phase, c.bpm, events.at(-1)!.frame + 2, c)
  assert.equal(grid.length, events.length)
  for (let i = 1; i < grid.length; i++) assert.ok(Math.abs(grid[i] - events[i].frame) <= 1)
  assert.equal(beatGrid(c.phase, 120, 50000, c)[1], c.phase + 24000)
})

test('both sides of a mapped pair resolve strong/weak accents against equal subdivisions and louder unrelated planes', async () => {
  const s = session(20, 4, 44100),
    [unrelated, quiet, loud, unused] = s.pcm.channels
  const bpm = 82.41,
    period = 60 / bpm
  s.clip.channel = 1
  s.clip.channelRight = 2
  for (let t = 0.2; t < 20; t += period) {
    pulse(quiet, t, 0.39, 44100)
    pulse(quiet, t + period / 2, 0.077, 44100)
    pulse(loud, t, 0.82, 44100)
    pulse(loud, t + period / 2, 0.81, 44100)
  }
  for (let t = 0; t < 20; t += 0.42) pulse(unrelated, t, 1, 44100)
  unused.fill(0.95)
  const r = await rhythm(s)
  assert.deepEqual(r.channels, [1, 2])
  assert.equal(r.tempos[0]?.bpm, bpm)
  assert.ok(r.tempos.some((c) => Math.abs(c.bpm - 2 * bpm) < 0.04))
  const isolated = await rhythm(s, {}, { channel: 2 })
  assert.deepEqual(isolated.channels, [2])
  assert.equal(isolated.tempos[0]?.bpm, 2 * bpm)
  await assert.rejects(rhythm(s, {}, { channel: 0 }), /channel/)
})

test('full range reaches past 120 seconds, respects selected time and cancellation, and keeps exact clip offsets', async () => {
  const s = session(154)
  s.clip.start = 32100
  const first = RATE * 121 + 567
  for (let at = first; at < s.clip.length; at += 25000) s.pcm.channels[0][at] = 0.75
  const progress: number[] = []
  const r = await rhythm(s, { progress: (p) => progress.push(p) })
  assert.equal(r.tempos[0]?.bpm, 115.2)
  assert.equal(r.tempos[0]?.phase, first)
  assert.equal(r.stop, s.clip.length)
  assert.equal(r.onsets[0].frame, first)
  assert.ok(r.onsets.at(-1)!.frame > 150 * RATE)
  assert.ok(progress.every((x, i) => x >= 0 && x <= 1 && (!i || x >= progress[i - 1])))
  assert.equal(progress.at(-1), 1)
  const silent = await rhythm(s, {}, { start: 10 * RATE + 11, end: 19 * RATE + 30 })
  assert.deepEqual(silent.tempos, [])
  assert.deepEqual(silent.suggestions, [])
  const ac = new AbortController()
  await assert.rejects(
    rhythm(s, {
      signal: ac.signal,
      progress: (f) => {
        if (f > 0.01) ac.abort()
      },
    }),
    { name: 'AbortError' },
  )
})

test('a subdivided accelerando keeps its measured beat intervals and does not become a fast steady grid', async () => {
  const s = session(52)
  const at: number[] = []
  for (let i = 0, t = 0.23; t < 52; i++) {
    const p = 60 / (91 + 0.27 * t)
    at.push(Math.round(t * RATE))
    pulse(s.pcm.channels[0], t, i % 4 ? 0.78 : 1)
    pulse(s.pcm.channels[0], t + p / 2, 0.22)
    t += p
  }
  const r = await rhythm(s)
  assert.ok(r.tempos[0]?.grid)
  assert.ok(r.tempos[0].lastBpm > r.tempos[0].firstBpm + 8)
  assert.deepEqual(r.tempos[0].grid, at)
})

test('incompatible sections supply review choices without an automatic tempo and narrowing the selection resolves it', async () => {
  const s = session(48),
    data = s.pcm.channels[0]
  for (const [start, bpm] of [
    [0, 100],
    [24, 154],
  ]) {
    for (let t = start + 0.2; t < start + 24; t += 60 / bpm) pulse(data, t, 0.92)
  }
  const r = await rhythm(s)
  assert.equal(r.varying, true)
  assert.deepEqual(r.tempos, [])
  assert.deepEqual(
    r.suggestions?.map((c) => c.bpm),
    [100, 154],
  )
  assert.ok(r.suggestions?.every((c) => c.tentative))
  const target = await rhythm(s, {}, { start: 24 * RATE, end: 48 * RATE })
  assert.equal(target.tempos[0]?.bpm, 154)
  assert.equal(target.tempos[0]?.phase, 24 * RATE + 9600)
})

test('band repetition recovers a regular pulse buried in extra attacks without relaxing the standalone onset gate', async () => {
  const s = session(24)
  const data = s.pcm.channels[0]
  const rand = sequence(129)
  for (let i = 0; i < data.length; i++) data[i] = 0.08 * (rand() - 0.5)
  for (let i = 0; i < 40; i++) data[10550 + i * 27375] = 0.95
  for (let j = 0; j < 168; j++) data[Math.floor(rand() * data.length)] = 0.6 + 0.3 * rand()
  const result = await rhythm(s)
  assert.equal(tempoCandidates(result.onsets).length, 0)
  assert.ok(Math.abs(result.tempos[0]?.bpm - (60 * RATE) / 27375) < 0.06)
  assert.equal(result.tempos[0].matches, 40)
  assert.ok(result.tempos[0].score >= 0.64)
})

test('quiet drift-free stereo pulses are not cancelled and noise, isolated notes and irregular hits stay unconfirmed', async () => {
  const s = session(12, 2),
    [left, right] = s.pcm.channels
  for (let t = 0.123; t < 12; t += 0.5) {
    pulse(left, t, 0.01)
    pulse(right, t, -0.01)
  }
  const beat = await rhythm(s)
  assert.equal(beat.tempos[0]?.bpm, 120)
  assert.equal(beat.onsets.length, 24)
  const random = sequence(314)
  for (let i = 0; i < left.length; i++) {
    left[i] = (random() - 0.5) * 0.12
    right[i] = 0.4 * Math.sin((440 * 2 * Math.PI * i) / RATE)
  }
  const noise = await rhythm(s)
  assert.deepEqual(noise.tempos, [])
  assert.deepEqual(noise.suggestions, [])
  for (let test = 0; test < 5; test++) {
    left.fill(0)
    for (let t = 0.16; t < 12; t += 0.15 + 0.47 * random()) pulse(left, t, 0.9)
    assert.deepEqual((await rhythm(s, {}, { channel: 0 })).tempos, [])
  }
})
