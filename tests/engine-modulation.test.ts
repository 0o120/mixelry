import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Renderer } from '../src/engine/render'
import { testClip, testEffect, testSession, testTrack } from '../scripts/engine-fixtures'

function controls() {
  const { song, track, sources, left, right } = testSession(4096)
  left.fill(1)
  right.fill(1)
  const key = testTrack('controls', 'instrument')
  key.muted = true
  key.clips = [
    {
      id: 'notes',
      kind: 'midi',
      name: 'Controller probe',
      start: 0,
      startTick: 0,
      lengthTicks: 160,
      length: 4000,
      fadeIn: 0,
      fadeOut: 0,
      gainDb: 0,
      notes: [
        { id: 'a', pitch: 60, velocity: 64, tick: 10, duration: 20, channel: 3 },
        { id: 'b', pitch: 62, velocity: 127, tick: 20, duration: 30, channel: 3 },
        { id: 'c', pitch: 62, velocity: 127, tick: 0, duration: 80, channel: 5 },
      ],
      controllers: [
        { channel: 3, cc: 1, value: 0, tick: 0 },
        { channel: 5, cc: 1, value: 127, tick: 2 },
        { channel: 3, cc: 1, value: 64, tick: 10 },
        { channel: 3, cc: 1, value: 127, tick: 20 },
      ],
    },
  ]
  song.tracks.push(key)
  const out = new Float32Array(2048)
  const render = (engine = new Renderer(song, sources)) => {
    engine.render(out, new Float32Array(out.length))
    assert.equal(engine.faults, 0)
    return out
  }
  return { song, track, sources, key, render }
}

test('CC and velocity inputs honor channel, onset, overlap, release and seek', () => {
  for (const source of ['cc', 'notes'] as const) {
    const { song, track, sources, key, render } = controls()
    track.automation = [
      { param: 'gainDb', points: [], mod: { source, trackId: key.id, depth: -12, channel: 3, cc: 1 } },
    ]
    const e = new Renderer(song, sources)
    const result = render(e).slice()
    assert.equal(result[249], 1)
    assert.ok(Math.abs(result[250] - 10 ** ((-12 * 64) / 127 / 20)) < 1e-7)
    assert.ok(Math.abs(result[500] - 10 ** (-12 / 20)) < 1e-7)
    assert.equal(result[750], result[500])
    assert.equal(result[1250], source === 'notes' ? 1 : result[500])
    e.seek(413)
    assert.deepEqual(render(e).subarray(0, 900), result.subarray(413, 1313))
  }
})

test('live control overrides reset cleanly on panic', () => {
  const { song, track, sources, key, render } = controls()
  track.automation = [
    { param: 'gainDb', points: [], mod: { source: 'cc', trackId: key.id, depth: -18, channel: 1, cc: 74 } },
  ]
  const engine = new Renderer(song, sources)
  engine.control(key.id, 74, 127, 1)
  assert.ok(Math.abs(render(engine)[0] - 10 ** (-18 / 20)) < 1e-7)
  engine.panic()
  assert.equal(render(engine)[0], 1)
})

test('releasing live notes restores the sequenced source and channel-local resets preserve other held notes', () => {
  const { song, track, sources, key } = controls()
  const clip = key.clips[0]
  if (clip.kind !== 'midi') throw new Error('Expected a MIDI fixture.')
  clip.notes = [clip.notes[0]]
  track.automation = [{ param: 'gainDb', points: [], mod: { source: 'notes', trackId: key.id, depth: -12 } }]
  const engine = new Renderer(song, sources)
  const l = new Float32Array(1),
    r = new Float32Array(1)
  const check = (velocity: number) => {
    engine.render(l, r)
    const expected = 10 ** ((-12 * velocity) / 127 / 20)
    assert.ok(Math.abs(expected - l[0]) < 1e-7)
    assert.equal(l[0], r[0])
  }
  engine.seek(250)
  check(64)
  engine.note(key.id, 40, 127, 0)
  engine.note(key.id, 40, 127, 0)
  engine.note(key.id, 41, 91, 1)
  check(127)
  engine.note(key.id, 40, 0, 0)
  check(127)
  engine.control(key.id, 123, 0, 0)
  check(91)
  engine.note(key.id, 41, 0, 1)
  check(64)
  engine.note(key.id, 40, 20, 0)
  check(64)
  engine.note(key.id, 40, 0, 0)
  check(64)
  engine.seek(760)
  check(0)
})

test('a skipped probabilistic key cannot modulate another track on its own', () => {
  const { song, track, sources, key, render } = controls()
  const clip = key.clips[0]
  if (clip.kind !== 'midi') throw new Error('Expected a MIDI fixture.')
  clip.notes = [{ ...clip.notes[0], id: 'skipped', probability: 0.0001 }]
  track.automation = [{ param: 'gainDb', points: [], mod: { source: 'notes', trackId: key.id, depth: -12 } }]
  const muted = render(new Renderer(song, sources))
  assert.ok(muted.every((x) => x === 1))
  key.muted = false
  const engine = new Renderer(song, sources)
  engine.tap(key.id)
  assert.ok(render(engine).every((x) => x === 0))
})

test('post-fader follower keeps its key inaudible in solo and compensates a latent trigger', () => {
  const { song, track, sources, key, render } = controls()
  key.kind = 'audio'
  key.muted = false
  key.effects = [testEffect('limiter', { threshold: 0, lookahead: 4 })]
  key.clips = [testClip('key', 4096)]
  const pulse = new Float32Array(4096)
  pulse.fill(0.75, 241, 461)
  sources.key = { channels: [pulse], rate: 48000 }
  track.solo = true
  track.automation = [
    {
      param: 'gainDb',
      points: [],
      mod: { source: 'follower', trackId: key.id, depth: -12, attack: 0, release: 0 },
    },
  ]
  const engine = new Renderer(song, sources)
  assert.equal(engine.latency, 192)
  const out = render(engine)
  assert.equal(out[240], 1)
  assert.ok(Math.abs(out[241] - 10 ** (-9 / 20)) < 1e-7)
  assert.equal(out[460], out[241])
  assert.equal(out[461], 1)
  key.automation = [{ param: 'pan', points: [], mod: { source: 'follower', trackId: track.id, depth: 1 } }]
  assert.throws(() => new Renderer(song, sources), /feedback/)
})

test('macro targets combine stably with base values, insert automation and multiple envelopes', () => {
  const { song, track, sources, render } = controls()
  track.effects = [testEffect('imaging', { width: 1, mid: -2 })]
  track.macros = [
    {
      id: 'control',
      name: 'Width and output',
      value: 0.5,
      targets: [
        { param: 'fx:test-imaging:mid', amount: 4 },
        { param: 'gainDb', amount: -6 },
      ],
    },
  ]
  const initial = render(new Renderer(song, sources))
  assert.ok(Math.abs(initial[0] - 10 ** (-3 / 20)) < 1e-7)
  track.automation = [
    {
      param: 'macro:control',
      points: [
        { frame: 125, value: 0, curve: 0 },
        { frame: 126, value: 1, curve: 0 },
      ],
    },
  ]
  const controlled = render()
  assert.ok(Math.abs(controlled[125] - 10 ** (-2 / 20)) < 1e-7)
  assert.ok(Math.abs(controlled[126] - 10 ** (-4 / 20)) < 1e-7)
})

test('metered control values include every additive source and stay separate from audio peaks', () => {
  const { song, track, key, sources } = controls()
  track.effects = [testEffect('eq', { freq: 1800, gain: 0 })]
  track.automation = [
    {
      param: 'gainDb',
      points: [{ frame: 0, value: -5, curve: 0 }],
      lfo: { shape: 'square', depth: 1, periodTicks: 480 },
      mod: { source: 'cc', trackId: key.id, cc: 1, channel: 3, depth: -3 },
    },
  ]
  track.macros = [
    {
      id: 'm',
      name: 'Filter',
      value: 0.5,
      targets: [
        { param: 'gainDb', amount: 4 },
        { param: 'fx:test-eq:freq', amount: 12000 },
      ],
    },
  ]
  const engine = new Renderer(song, sources)
  const l = new Float32Array(501),
    r = new Float32Array(l.length)
  engine.render(l, r)
  const meters = engine.meters()
  assert.deepEqual(meters['mod:audio:gainDb'], [-5, 500])
  assert.deepEqual(meters['mod:audio:fx:test-eq:freq'], [7800, 500])
  assert.ok(Math.abs(l[500] - 10 ** (-5 / 20)) < 1e-7)
  assert.ok(Math.abs(meters.master[0] - 10 ** (-2 / 20)) < 1e-12)
  assert.equal(meters.master[0], meters.audio[0])
  assert.equal(meters['pre:audio'][1], 1)
  assert.equal(engine.meters()['mod:audio:gainDb'], undefined)
  engine.seek(0)
  assert.equal(engine.meters()['mod:audio:fx:test-eq:freq'], undefined)
  const plain = new Renderer(song, sources)
  const a = new Float32Array(1024),
    b = new Float32Array(a.length)
  plain.render(a, b)
  for (let i = 0; i < 1024; i++) {
    engine.render(l, r, 0, 1)
    assert.equal(l[0], a[i])
    assert.equal(r[0], b[i])
    assert.equal(engine.meters()['mod:audio:gainDb'][1], i)
  }
})

test('a follower meter reflects the actual compensated control rather than an unaligned detector peak', () => {
  const { song, track, sources, key } = controls()
  key.kind = 'audio'
  key.muted = false
  key.effects = [testEffect('limiter', { threshold: 0, lookahead: 5 })]
  key.clips = [testClip('pulse', 4096)]
  const pulse = new Float32Array(4096)
  pulse[250] = 0.75
  sources.pulse = { rate: 48000, channels: [pulse] }
  track.solo = true
  track.automation = [
    {
      param: 'gainDb',
      points: [],
      mod: { source: 'follower', trackId: key.id, depth: -12, attack: 0, release: 0 },
    },
  ]
  const engine = new Renderer(song, sources)
  const l = new Float32Array(251),
    r = new Float32Array(251)
  engine.render(l, r)
  assert.deepEqual(engine.meters()['mod:audio:gainDb'], [-9, 250])
  assert.ok(Math.abs(l[250] - 10 ** (-9 / 20)) < 1e-7)
  engine.render(l, r, 0, 1)
  assert.deepEqual(engine.meters()['mod:audio:gainDb'], [0, 251])
})
