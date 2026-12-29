import assert from 'node:assert/strict'
import test from 'node:test'
import { testEffect, testSession, testTrack } from '../scripts/engine-fixtures'
import { fx, update } from '../src/domain'
import { Deck } from '../src/engine/deck'
import { mixerMoves } from '../src/engine/edits'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { PPQ, RATE, type Effect } from '../src/model'
import { runtimeState } from '../src/processor-state'
import { vocalLatency } from '../src/vocal/dsp/kernel'
import { VocalProcessor, MonitoredVoice } from '../src/vocal/processor'
import { ChordMasks, allowedNotes, pitchLabel, pitchMask, voiceSettings, VOCAL } from '../src/vocal/settings'
import {
  newTune,
  putTune,
  setNote,
  targetFor,
  tuneBlock,
  tuneRange,
  tuneSettings,
  vocalTracks,
  withoutTune,
} from '../src/vocal/plans'

const input = 230
function probe(rate = 48000, seconds = 2) {
  const session = testSession(Math.round(rate * seconds), rate)
  for (let i = 0; i < session.left.length; i++) {
    const a = (i * input * 2 * Math.PI) / rate
    session.left[i] = 0.24 * (Math.sin(a) + 0.2 * Math.sin(a * 2))
    session.right[i] = -session.left[i]
  }
  return session
}
function hard(props: Effect['params'] = {}) {
  return testEffect(VOCAL, {
    amount: 100,
    speed: 0,
    vibrato: 0,
    formant: 100,
    protect: 95,
    root: 9,
    scale: 1,
    ...props,
  })
}
function hz(data: Float32Array, rate: number, begin: number, end: number) {
  const edges: number[] = []
  for (let i = Math.ceil(begin * rate); i < end * rate; i++) {
    const x = data[i - 1],
      y = data[i]
    if (x <= 0 && y > 0) edges.push(i - y / (y - x))
  }
  assert.ok(edges.length > 20)
  return (rate * (edges.length - 1)) / (edges.at(-1)! - edges[0])
}
function centered(value: number, target: number, tolerance = 0.6) {
  const cents = 1200 * Math.log2(value / target)
  assert.ok(
    Math.abs(cents) < tolerance,
    'Expected ' + target + ' Hz, measured ' + value + ' (' + cents + ' cents)',
  )
}
function run(engine: Renderer, count: number, sizes = [count]) {
  const left = new Float32Array(count),
    right = new Float32Array(count)
  for (let start = 0, i = 0; start < count; i++) {
    const size = Math.min(count - start, sizes[i % sizes.length])
    engine.render(left, right, start, size)
    start += size
  }
  return { left, right }
}
test('Vocal tune is a versioned processor. The key signature is a suggestion for new inserts and a custom target can never become empty', () => {
  const { track, song, clip } = probe()
  song.keys = [
    { tick: 0, fifths: 2, minor: false },
    { tick: PPQ, fifths: -2, minor: true },
  ]
  const target = targetFor(track)
  assert.equal(tuneSettings(song, target, 0).params.root, 2)
  assert.equal(tuneSettings(song, target, PPQ).params.root, 7)
  const settings = voiceSettings({
    params: { root: 13, follow: -1, amount: NaN, range: 66, custom: 1 },
    wet: Infinity,
  })
  assert.equal(settings.params.root, 11)
  assert.equal(settings.params.amount, 85)
  assert.equal(settings.params.range, 3)
  assert.equal(settings.params.follow, 0)
  assert.equal(settings.wet, 1)
  assert.equal(allowedNotes(settings.params), 1)
  assert.equal(setNote(1, 0), 1)
  assert.equal(setNote(1, 8), 257)
  assert.equal(pitchLabel(440), 'A4')
  assert.equal(pitchLabel(NaN), '—')
  const template = newTune()
  assert.equal(template.stateVersion, 1)
  assert.equal(runtimeState(template), template)
  assert.equal(runtimeState({ ...template, stateVersion: 99 }), undefined)
  assert.deepEqual(tuneRange(track, clip.id), { start: 0, end: clip.length })
  assert.deepEqual(tuneRange(track, clip.id, { start: 12, end: 91 }), { start: 12, end: 91 })
  assert.deepEqual(vocalTracks(song), [track])
})
test('An insert and preview are transactional. Editing a selected slot preserves routing, identity, automation and all original audio', () => {
  const { track, song } = probe()
  track.effects.push(fx('delay'))
  const initial = newTune(),
    target = targetFor(track),
    settings = voiceSettings(hard())
  const next = update(song, (s) => putTune(s, target, initial, settings))
  assert.equal(next.tracks[0].effects[0].id, initial.id)
  assert.equal(next.tracks[0].effects[1], track.effects[0])
  assert.equal(track.effects.length, 1)
  const slot = targetFor(next.tracks[0])
  assert.equal(
    update(next, (s) => putTune(s, slot, newTune(), settings)),
    next,
  )
  assert.ok(tuneBlock(next, target))
  const hasLane = update(next, (s) => {
    const t = s.tracks[0]
    t.effects[0].parallel = t.effects[1].parallel = 'ab'
    t.effects[0].enabled = false
    t.automation.push({ param: 'fx:' + initial.id + ':wet', points: [{ frame: 0, value: 0.9, curve: 0 }] })
    s.tracks.push({ ...testTrack('extra'), solo: true })
  })
  const edited = update(hasLane, (s) => putTune(s, slot, newTune(), { ...settings, wet: 0.5 }))
  assert.equal(edited.tracks[0].effects[0].enabled, true)
  assert.equal(edited.tracks[0].effects[0].parallel, 'ab')
  assert.equal(edited.tracks[0].effects[0].id, initial.id)
  assert.equal(edited.tracks[0].effects[0].wet, 0.5)
  assert.equal(edited.tracks[0].automation, hasLane.tracks[0].automation)
  assert.equal(edited.tracks[0].clips, track.clips)
  const off = withoutTune(edited, slot, true)
  assert.equal(off.tracks[0].effects[0].enabled, false)
  assert.equal(edited.tracks[0].effects[0].enabled, true)
  assert.deepEqual(
    off.tracks.map((t) => t.solo),
    [true, false],
  )
  assert.deepEqual(
    edited.tracks.map((t) => t.solo),
    [false, true],
  )
  for (const guard of [{ locked: true }, { safeBypass: true }, { stateVersion: 999 }]) {
    const gated = update(edited, (s) => Object.assign(s.tracks[0].effects[0], guard))
    assert.throws(() => update(gated, (s) => putTune(s, slot, initial, settings)))
  }
})
test('Silent control, delay compensation, end trim and relative phase stay sample-exact at six engine rates', () => {
  for (const rate of [32000, 44100, 48000, 64000, 88200, 96000]) {
    const { track, song, sources, left } = testSession(rate + 49, rate)
    const dry = run(new Renderer(song, sources, rate), left.length)
    track.effects.push(hard({ amount: 0 }))
    const renderer = new Renderer(song, sources, rate)
    assert.equal(renderer.latency, vocalLatency(rate))
    const rendered = run(renderer, left.length, [121, 9, 1024, 31, 1, 512])
    assert.deepEqual(rendered, dry)
    renderer.seek(1234)
    const fresh = new Renderer(song, sources, rate)
    fresh.seek(1234)
    assert.deepEqual(run(renderer, 3052), run(fresh, 3052))
    track.effects[0] = hard()
    const inverted = testTrack('negative')
    inverted.clips = track.clips
    inverted.polarity = true
    track.effects[0].params.amount = 0
    song.tracks.push(inverted)
    const sum = run(new Renderer(song, sources, rate), left.length)
    assert.equal(
      sum.left.some((v) => Math.abs(v) > 1e-7),
      false,
    )
    assert.equal(
      sum.right.some((v) => Math.abs(v) > 1e-7),
      false,
    )
  }
})
test('Tuned rendering stays invariant to buffer segmentation and source rate, including a repeated seek', () => {
  for (const rate of [44100, 48000, 96000]) {
    const { song, track, sources, left } = probe(rate, 1)
    track.effects.push(hard())
    const renderer = new Renderer(song, sources, rate)
    const out = run(renderer, left.length)
    centered(hz(out.left, rate, 0.42, 0.94), 220)
    assert.ok(out.left.every((v, i) => Number.isFinite(v) && v === -out.right[i]))
    renderer.seek(0)
    assert.deepEqual(out, run(renderer, left.length, [71, 13, 21, 257, 9, 512]))
    const other = run(new Renderer(song, sources, RATE), RATE)
    centered(hz(other.left, RATE, 0.45, 0.92), 220)
  }
})
test('Chords select at the audible frame, fall back on no chord, and survive irregular callbacks alongside automation', () => {
  const { track, song, sources, left } = probe()
  const e = hard({ follow: 1, scale: 0 })
  track.effects.push(e)
  song.chords = [
    { tick: PPQ + 1, id: 'a', root: 9, quality: 'major', inversion: 0 },
    { tick: PPQ * 2 + 3, id: 'b', root: 0, quality: 'none', inversion: 0 },
    { tick: PPQ * 3 - 1, id: 'c', root: 9, quality: 'minor', inversion: 1 },
  ]
  const map = new TempoMap(song.tempo),
    masks = new ChordMasks(song.chords, map)
  assert.equal(masks.at(0), 0)
  assert.equal(masks.at(24024), 0)
  assert.equal(masks.at(24025), pitchMask(9, [0, 4, 7]))
  assert.equal(masks.at(48075), 0)
  assert.equal(masks.at(71975), pitchMask(9, [0, 3, 7]))
  assert.equal(masks.at(1), 0)
  for (const controls of [false, true]) {
    if (controls)
      track.automation.push({
        param: 'fx:' + e.id + ':speed',
        points: [
          { frame: 0, value: 0, curve: 0 },
          { frame: 90551, value: 9, curve: 0 },
        ],
      })
    const out = run(new Renderer(song, sources), left.length)
    const segmented = run(new Renderer(song, sources), left.length, [19, 55, 396, 3, 113, 1023, 31])
    assert.deepEqual(segmented, out)
    for (const [start, end, target] of [
      [0.25, 0.47, 233.08188],
      [0.73, 0.97, 220],
      [1.25, 1.48, 233.08188],
      [1.75, 1.98, 220],
    ]) {
      centered(hz(out.left, RATE, start, end), target, 1.4)
    }
  }
})
test('Automation is evaluated on the compensated timeline with dry recording independent of the selected input', () => {
  const { track, song, sources, left } = probe()
  const e = hard()
  track.effects.push(e)
  track.automation.push({
    param: 'fx:' + e.id + ':amount',
    points: [
      { frame: 0, value: 0, curve: 0 },
      { frame: 48000, value: 0, curve: 0 },
      { frame: 48001, value: 100, curve: 0 },
    ],
  })
  const out = run(new Renderer(song, sources), left.length, [49, 601, 77])
  centered(hz(out.left, RATE, 0.4, 0.88), input)
  centered(hz(out.left, RATE, 1.5, 1.92), 220)
  assert.ok(out.left.slice(0, 48000).every((v, i) => v === left[i]))
  const original = left.slice(),
    v = new MonitoredVoice(RATE, voiceSettings(e), 1)
  const measured = new Float32Array(left.length)
  for (let i = 0; i < left.length; i += 128) {
    const pair = [new Float32Array(128), left.subarray(i, i + 128)]
    const planes = v.run(pair, 128)!
    assert.ok(planes[0].every((x, j) => x === planes[1][j]))
    measured.set(planes[0].subarray(0, 128), i)
  }
  centered(hz(measured, RATE, 0.5, 1.7), 220)
  assert.deepEqual(left, original)
  assert.equal(v.run([new Float32Array(128)], 128), undefined)
  v.set(voiceSettings(e), 0)
  const empty = v.run([new Float32Array(128)], 128)!
  assert.ok(empty[0].slice(0, 128).every((x) => !x))
  assert.equal(v.run([], 128), undefined)
  assert.equal(v.run([left], 2048), undefined)
})
test('Only compatible controls use the scalar path. Changing a reference keeps its pitch lock and leaves the original graph dry', () => {
  const { song, sources } = probe()
  const reference = update(song, (s) => s.tracks[0].effects.push(hard()))
  const changed = update(reference, (s) => {
    s.tracks[0].effects[0].params.custom = 1 << 10
  })
  const moves = mixerMoves(reference, changed)!
  assert.equal(moves.length, 1)
  assert.equal(moves[0].effects?.length, 1)
  for (const patch of [{ follow: 1 }, { follow: 0, amount: 80 }]) {
    const structural = update(reference, (s) => Object.assign(s.tracks[0].effects[0].params, patch))
    assert.equal(mixerMoves(reference, structural), undefined)
  }
  const muted = update(reference, (s) => {
    s.tracks[0].effects[0].wet = 0
  })
  assert.equal(mixerMoves(reference, muted), undefined)
  const automated = update(reference, (s) =>
    s.tracks[0].automation.push({ param: 'fx:' + s.tracks[0].effects[0].id + ':amount', points: [] }),
  )
  assert.equal(
    mixerMoves(
      automated,
      update(automated, (s) => {
        s.tracks[0].effects[0].params.amount = 80
      }),
    ),
    undefined,
  )
  const deck = new Deck(song, sources, RATE)
  deck.setReference(reference, sources, 'b', 0)
  deck.play(0)
  const left = new Float32Array(128),
    right = left.slice()
  const pass = () => {
    for (let i = 0; i < 140; i++) deck.render(left, right)
  }
  pass()
  const key = 'vocal:' + reference.tracks[0].effects[0].id
  assert.ok(deck.meters()[key][1] < -60)
  deck.mixReference(moves, 'b', 0)
  deck.render(left, right)
  assert.ok(deck.meters()[key][0] > 200)
  pass()
  assert.ok(deck.meters()[key][1] > 20)
  deck.switch('a', 0)
  pass()
  const start = deck.frame
  deck.render(left, right)
  assert.deepEqual(left, sources.fixture.channels[0].slice(start, start + 128))
})
test('Unsupported host rates return a zero-delay dry signal and allocate no active pitch engine', () => {
  const e = new VocalProcessor(hard(), 192000, [])
  assert.equal(e.latency, 0)
  assert.equal(e.vocal.available, false)
  const a = Float64Array.of(1, -0.4, 0, 0.5)
  const bus = { l: a.slice(), r: a.slice() }
  e.process(bus, undefined, 4, 0, 0.25)
  assert.deepEqual(bus.l, a)
  assert.deepEqual(bus.r, a)
})

test('silent deck warmup leaves no prior audio, delay, pending crossfade or visible clock advancement', () => {
  for (const mode of ['play', 'take', 'edit', 'different start', 'bounded', 'seek', 'tap', 'repeat']) {
    const { song, sources, track } = probe()
    track.effects = [hard()]
    const plain = new Deck(song, sources, RATE),
      warm = new Deck(song, sources, RATE)
    warm.renderer.warm()
    warm.warmVocalPath()
    assert.equal(warm.frame, 0)
    assert.equal(warm.renderer.primed, false)
    assert.equal(warm.playing, false)
    assert.equal(warm.recording, false)
    const l = new Float32Array(128),
      r = l.slice()
    warm.render(l, r)
    assert.ok(!l.some(Boolean) && !r.some(Boolean))
    assert.equal(warm.frame, 0)
    if (mode === 'edit') {
      const moved = update(song, (s) => {
        s.tracks[0].effects[0].params.root = 5
      })
      const moves = mixerMoves(song, moved)!
      for (const d of [plain, warm]) d.mix(moves)
    }
    if (mode === 'seek') for (const d of [plain, warm]) d.seek(0)

    const from = mode === 'different start' ? 12777 : 0
    const output = (d: Deck) => {
      const data = new Float32Array(128),
        b = data.slice(),
        history: number[] = []
      d.play(from, mode === 'take' || mode === 'tap', 0, false, mode === 'bounded' ? 12433 : undefined)
      if (mode === 'tap')
        d.capture('master', (a, _b, n) => {
          for (let i = 0; i < n; i++) history.push(a[i])
        })
      for (let i = 0; i < 107; i++) {
        d.render(data, b)
        history.push(...data)
        if (i === 44 && mode === 'repeat') {
          d.stop()
          d.play(0)
        }
      }
      return history
    }
    const a = output(plain),
      b = output(warm)
    assert.equal(a.length, b.length, mode)
    assert.equal(
      a.findIndex((v, i) => v !== b[i]),
      -1,
      mode,
    )
    assert.equal(plain.frame, warm.frame)
  }
})
