import { strict as assert } from 'node:assert'
import test from 'node:test'
import { detectOnsets, rhythm, tempoCandidates, tonalKey, type Onset } from '../src/analysis/music'
import {
  applyGroove,
  beatGrid,
  closest,
  groovePattern,
  markGrid,
  moveGridPoint,
  snapGrid,
  warpGrid,
} from '../src/analysis/musical/grid'
import { audioClip, mapSource, midiClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { RATE, PPQ, type Asset } from '../src/model'
import { snapFrame } from '../src/snapping'

function reference(length: number, rate = RATE): Asset {
  return {
    id: '7'.repeat(64),
    name: 'Pulse.wav',
    rate,
    channels: 1,
    frames: length,
    size: length * 4,
    codec: 'float',
  }
}
function noise(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}
function pulses(masked = false) {
  const random = noise(357159)
  const samples = Float32Array.from({ length: 20 * RATE }, (_, i) =>
    masked ? 0.022 * Math.sin((i * 2 * Math.PI * 131) / RATE) + 0.002 * random() : 0,
  )
  const positions: number[] = []
  for (let i = 0; i < 37; i++) {
    const at = 7313 + i * 24000
    positions.push(at)
    const level = i % 4 === 1 ? 0.9 : 0.21
    for (let j = 0; j < 7000; j++)
      samples[at + j] +=
        level *
        Math.exp(-j / 700) *
        (j === 0 ? 1 : 0.32 * random() + 0.35 * Math.sin((j * 2 * Math.PI * 72) / RATE))
  }
  return { samples, positions }
}
test('four-band attacks align on the first sample through unequal transients, noise and a sustained carrier', () => {
  for (const masked of [false, true]) {
    const { samples, positions } = pulses(masked)
    const hits = detectOnsets(samples, RATE)
    // The sustained carrier itself starts in the first millisecond.
    assert.deepEqual(
      hits.filter((hit) => hit.frame >= RATE * 0.01).map((hit) => hit.frame),
      positions,
    )
    const suggestions = tempoCandidates(hits)
    assert.equal(suggestions[0].bpm, 120)
    assert.equal(suggestions[0].phase, 31313)
    assert.equal(suggestions[0].matches, 37)
    assert.ok(suggestions[0].score > 0.8 && suggestions[0].accent > 0.5)
    assert.ok(suggestions.some((p) => p.bpm === 60))
    assert.ok(suggestions.some((p) => p.bpm === 240))
  }
  assert.throws(() => detectOnsets(new Float32Array([NaN]), RATE), /finite/)
})

test('tempo confidence rejects isolated clicks and shuffled intervals but follows soft subdivisions and drift', () => {
  const random = noise(552711)
  assert.deepEqual(tempoCandidates([]), [])
  assert.deepEqual(tempoCandidates([0, 1, 2].map((i) => ({ frame: 1400 + i * 24000, strength: 1 }))), [])
  for (let j = 0; j < 15; j++) {
    let cursor = 500
    const shuffled = Array.from({ length: 36 }, () => ({
      strength: 1,
      frame: (cursor += Math.round(27000 + random() * 21800)),
    }))
    assert.deepEqual(tempoCandidates(shuffled), [])
  }
  for (const bpm of [65, 88, 120, 145, 181]) {
    const events: Onset[] = []
    for (let i = 0; i < 43; i++) {
      const period = (60 * RATE) / bpm
      const at = 37511 + i * period
      events.push({ frame: Math.round(at), strength: i % 4 ? 0.6 : 1 })
      events.push({ frame: Math.round(at + period / 2), strength: 0.23 })
    }
    const hit = tempoCandidates(events)[0]
    assert.ok(Math.abs(hit.bpm - bpm) < 0.03)
    assert.equal(hit.phase, 37511)
  }
  const events = Array.from({ length: 39 }, (_, i) => ({
    frame: 7313 + 24000 * i - 60 * i * i,
    strength: i % 4 ? 0.55 : 1,
  }))
  const [top] = tempoCandidates(events.filter((_, i) => i !== 21))
  assert.ok(top.grid)
  assert.equal(top.firstBpm, 120)
  assert.equal(top.lastBpm, 148.15)
  assert.equal(top.matches, 38)
  assert.equal(top.grid.length, 39)
  assert.ok(top.grid.every((at, i) => Math.abs(at - events[i].frame) <= (i === 21 ? 60 : 0)))
  const edited = beatGrid(top.phase + 10, top.bpm, events.at(-1)!.frame + 3000, top)
  assert.deepEqual(
    edited,
    top.grid.map((frame) => frame + 10),
  )
})

test('region analysis retains clip-local frames, chooses the loudest selected channel and rejects invalid ranges', async () => {
  const { samples, positions } = pulses()
  const clip = audioClip(reference(samples.length), 197)
  const left = new Float32Array(samples.length).fill(0.65, 0, 5 * RATE)
  const source = { clip, pcm: { rate: RATE, channels: [left, samples] } }
  const progress: number[] = []
  const result = await rhythm(
    source,
    { progress: (f) => progress.push(f) },
    { start: 5 * RATE, end: 15 * RATE },
  )
  assert.equal(result.channel, 1)
  assert.equal(result.start, 5 * RATE)
  assert.equal(result.stop, 15 * RATE)
  assert.deepEqual(
    result.onsets.map((o) => o.frame),
    positions.filter((frame) => frame >= 5 * RATE && frame < 15 * RATE),
  )
  assert.equal(result.tempos[0].bpm, 120)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((value, i) => !i || value >= progress[i - 1]))
  const silent = await rhythm(source, {}, { start: 5 * RATE, end: 7 * RATE, channel: 0 })
  assert.deepEqual(silent.onsets, [])
  assert.equal(silent.key, 'Uncertain')
  await assert.rejects(rhythm(source, {}, { start: 5, end: 3 }), /interval/)
  await assert.rejects(rhythm(source, {}, { channel: 2 }), /channel/)
  await assert.rejects(rhythm(source, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('tonal evidence requires distinct pitch classes and rejects single-tone harmonics and noise', () => {
  const signal = (pitches: number[]) =>
    Float32Array.from({ length: RATE }, (_, i) =>
      pitches.reduce(
        (x, m, j) =>
          x + [0.29, 0.2, 0.15][j] * Math.sin((i * 2 * Math.PI * 440 * 2 ** ((m - 69) / 12)) / RATE),
        0,
      ),
    )
  for (const [pitches, label] of [
    [[60, 64, 67], 'C major'],
    [[57, 60, 64], 'A minor'],
  ] as const) {
    const result = tonalKey(signal([...pitches]))
    assert.equal(result.key, label)
    assert.ok(result.keyScore > 0.85)
    assert.equal(result.keys.length, 3)
    assert.ok(result.keys[0].score > result.keys[1].score)
    assert.ok(Math.abs(result.chroma.reduce((a, b) => a + b) - 1) < 1e-8)
  }
  const random = noise(325)
  for (const samples of [
    new Float32Array(RATE),
    signal([69]),
    Float32Array.from({ length: RATE }, random),
    Float32Array.from(
      { length: RATE },
      (_, i) => 0.24 * Math.sin(i * 0.018) + 0.11 * Math.sin(i * 0.036) + 0.04 * Math.sin(i * 0.054),
    ),
  ]) {
    assert.equal(tonalKey(samples).key, 'Uncertain')
  }
})

test('editable beat movement preserves ordering and source keys, ramp-aware warping, snap positions and gain points', () => {
  const song = songTemplate()
  const asset = reference(44100 * 8, 44100)
  const clip = audioClip(asset, 731)
  const initial = [4800, 29700, 53100, 79100, 102300]
  assert.equal(closest(initial, 25000), 1)
  assert.equal(closest([], 123), -1)
  assert.equal(moveGridPoint(initial, 1, 70000, 0, clip.length)[1], 53099)
  assert.equal(moveGridPoint(initial, 1, 3, 0, clip.length)[1], 4801)
  const moved = moveGridPoint(initial, 1, 28820, 0, clip.length)
  assert.equal(moved[1], 28820)
  assert.equal(initial[1], 29700)
  assert.deepEqual(
    snapGrid(
      moved,
      initial.map((frame) => ({ frame, strength: 1 })),
      120,
    ),
    initial,
  )
  markGrid(song, clip, initial)
  markGrid(song, clip, initial)
  assert.equal(song.markers.length, 5)
  assert.equal(song.markers[3].frame, 79831)
  song.tempo = [
    { tick: 0, bpm: 128, ramp: true },
    { tick: 7 * PPQ, bpm: 90 },
  ]
  const map = new TempoMap(song.tempo)
  const first = map.frameToTick(clip.start + initial[0])
  clip.hits = [...initial]
  clip.fadeIn = initial[1]
  clip.fadeOut = 4500
  clip.automation = [{ param: 'gainDb', points: initial.map((frame, i) => ({ frame, value: -i, curve: 0 })) }]
  clip.warp = [
    { frame: 0, source: 0 },
    { frame: 46800, source: 42000 },
    { frame: clip.length, source: asset.frames },
  ]
  const original = structuredClone(clip)
  const next = warpGrid(clip, asset, map, initial, 100)
  assert.deepEqual(clip, original)
  for (const [i, point] of initial.entries()) {
    const q = map.tickToFrame(first + i * PPQ) - clip.start
    assert.equal(next.hits![i], q)
    assert.equal(next.automation![0].points[i].frame, q)
    assert.ok(Math.abs(mapSource(next, asset.rate, q) - mapSource(clip, asset.rate, point)) < 1e-6)
    if (i === 1) assert.equal(next.fadeIn, q)
  }
  assert.equal(next.fadeOut, 4500)
  assert.ok(next.warp?.some((p) => p.source === 42000))
  assert.equal(next.length - next.hits!.at(-1)!, clip.length - initial.at(-1)!)
  assert.equal(snapFrame(song, map, song.markers[1].frame + 10, -2), song.markers[1].frame)
  assert.equal(warpGrid(clip, asset, map, initial, 0), clip)
  assert.throws(() => warpGrid({ ...clip, reverse: true }, asset, map, initial, 100), /forward/)
  assert.throws(() => warpGrid(clip, asset, map, [7313, 7314], 100), /too close/)
})

test('groove uses a measured beat grid, independently interpolates strength and velocity, clamps note endings', () => {
  const song = songTemplate()
  const pattern = Array.from({ length: 9 }, (_, i) => 4800 + 24000 * i - 67 * i * i)
  const onsets: Onset[] = []
  for (let i = 0; i < 8; i++) {
    const width = pattern[i + 1] - pattern[i]
    onsets.push({ frame: pattern[i], strength: 1 })
    onsets.push({ frame: pattern[i] + width * 0.28, strength: 0.5 })
  }
  const groove = groovePattern(onsets, pattern, 120)
  assert.equal(groove.length, 16)
  assert.equal(groove[1].hits, 2)
  assert.ok(Math.abs(groove[1].ticks - 28.8) < 1e-7)
  assert.equal(groove[1].velocity, 64)
  assert.equal(groove[2].hits, 0)
  const notes = midiClip(song, 0, 'Reference')
  notes.notes = [
    { id: 'a', pitch: 69, duration: 120, tick: 240, velocity: 104 },
    { id: 'b', pitch: 69, duration: 110, tick: notes.lengthTicks - 110, velocity: 72 },
    { id: 'c', pitch: 69, duration: 110, tick: 0, velocity: 45 },
  ]
  applyGroove(notes, groove, 50, 10, 50)
  assert.equal(notes.notes[0].tick, 0)
  assert.equal(notes.notes[0].velocity, 86)
  assert.ok(Math.abs(notes.notes[1].tick - 266.4) < 1e-7)
  assert.equal(notes.notes[1].velocity, 84)
  assert.ok(notes.notes.at(-1)!.tick + 110 <= notes.lengthTicks)
})
