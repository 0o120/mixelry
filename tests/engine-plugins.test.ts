import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  localPlugins,
  phaseSynth,
  PLUGIN_API,
  restorePlugin,
  serializePlugin,
  tremolo,
} from '../src/engine/plugins'
import { Renderer, tailFrames } from '../src/engine/render'
import { Deck } from '../src/engine/deck'
import { estimateResources } from '../src/engine/resources'
import { makeInstrument, instrumentPresets } from '../src/engine/instruments'
import { testEffect, testSession } from '../scripts/engine-fixtures'

test('bundled plug-in contracts round-trip states, migrate old IDs, and bypass unknown modules', () => {
  for (const plugin of localPlugins) {
    assert.equal(plugin.api, PLUGIN_API)
    assert.ok(plugin.offline)
    for (const preset of plugin.presets) {
      const state = serializePlugin(plugin, preset.params)
      const restored = restorePlugin(JSON.parse(JSON.stringify(state)))
      assert.equal(restored.module, plugin)
      assert.deepEqual(restored.state, state)
    }
    const future = { id: plugin.id, version: plugin.version + 1, params: { experimental: 0.7 } }
    assert.deepEqual(restorePlugin(future), { state: future, module: undefined })
  }
  const old = { id: tremolo.id, version: 0, params: { depthPercent: 83 } }
  assert.equal(restorePlugin(old).state.params.depth, 0.83)
  const synth = { id: phaseSynth.id, version: 0, params: { tone: 0.27 } }
  assert.equal(restorePlugin(synth).state.params.color, 0.27)
  const unsupported = { id: 'unknown', version: 3, params: { marker: 1 } }
  assert.equal(restorePlugin(unsupported).module, undefined)
  assert.deepEqual(restorePlugin(unsupported).state, unsupported)
  assert.throws(() => serializePlugin(tremolo, { depth: NaN }))
})

test('public tremolo plug-in follows its audio-rate stereo control and resets on seek', () => {
  const { song, sources, left, right, track } = testSession(48000)
  left.fill(1)
  right.fill(1)
  track.effects.push(testEffect(tremolo.id, { rate: 1, depth: 1, spread: 1 }))
  track.automation.push({
    param: 'fx:test-tremolo:depth',
    points: [
      { frame: 0, value: 1, curve: 0 },
      { frame: 24000, value: 1, curve: 0 },
      { frame: 24001, value: 0, curve: 0 },
    ],
  })
  const engine = new Renderer(song, sources)
  const l = new Float32Array(48000),
    r = new Float32Array(48000)
  engine.render(l, r)
  assert.equal(l[0], 1)
  assert.equal(r[0], 0)
  assert.equal(l[12000], 0.5)
  assert.equal(l[24000], 0)
  assert.equal(r[24000], 1)
  assert.equal(l[24001], 1)
  engine.seek(0)
  engine.render(l, r, 0, 1)
  assert.equal(r[0], 0)
})

test('legacy and future effect states resolve at graph preparation without modifying project data', () => {
  const { song, track, sources, left, right } = testSession(12288)
  const legacy = { ...testEffect('tremolo', { rate: 4, spread: 1, depthPercent: 75 }), stateVersion: 0 }
  track.effects = [legacy]
  const before = structuredClone(song)
  const a = new Float32Array(left.length),
    b = new Float32Array(right.length)
  new Renderer(song, sources).render(a, b)
  assert.deepEqual(song, before)
  assert.ok(a.some((x, i) => Math.abs(x - left[i]) > 0.03))
  track.effects = [testEffect('tremolo', { rate: 4, spread: 1, depth: 0.75 })]
  const c = new Float32Array(left.length),
    d = new Float32Array(right.length)
  new Renderer(song, sources).render(c, d)
  assert.deepEqual(a, c)
  assert.deepEqual(b, d)
  track.effects = [{ ...legacy, stateVersion: tremolo.version + 1 }]
  new Renderer(song, sources).render(c, d)
  assert.deepEqual(c, left)
  assert.deepEqual(d, right)
  assert.equal(estimateResources(song, sources).processors, 0)
})

test('phase v0 migration preserves host controls and a future instrument keeps its independently supported layers', () => {
  const { song, track, sources, left, right } = testSession(12000)
  const current = makeInstrument('vector')
  assert.equal(current.stateVersion, phaseSynth.version)
  assert.equal(makeInstrument('phase').stateVersion, phaseSynth.version)
  assert.equal(instrumentPresets.find((p) => p.id === 'vector')!.instrument.stateVersion, phaseSynth.version)
  track.kind = 'instrument'
  track.clips = [
    {
      kind: 'midi',
      id: 'clip',
      name: 'Impulse',
      start: 0,
      length: 12000,
      startTick: 0,
      lengthTicks: 480,
      gainDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      controllers: [],
      notes: [{ id: 'probe', pitch: 60, tick: 0, duration: 360, velocity: 100 }],
    },
  ]
  const host = { skew: 0.37, attack: 0.001, release: 0.015, gainDb: -7, voices: 5 }
  track.instrument = { type: 'phase', params: { ...host, tone: 0.23 }, stateVersion: 0 }
  const before = structuredClone(song)
  const a = new Float32Array(left.length),
    b = new Float32Array(right.length)
  new Renderer(song, sources).render(a, b)
  assert.deepEqual(song, before)
  assert.ok(a.some((x) => Math.abs(x) > 0.1))
  track.instrument = { type: 'phase', params: { ...host, color: 0.23 }, stateVersion: phaseSynth.version }
  const c = new Float32Array(left.length),
    d = new Float32Array(right.length)
  new Renderer(song, sources).render(c, d)
  assert.deepEqual(a, c)
  assert.deepEqual(b, d)
  const layer = track.instrument
  track.instrument = { type: 'phase', params: { ...host, release: 3 }, stateVersion: phaseSynth.version + 1 }
  new Renderer(song, sources).render(c, d)
  assert.ok(c.every((x) => x === 0) && d.every((x) => x === 0))
  assert.equal(tailFrames(song), 0)
  assert.equal(estimateResources(song, sources).voices, 0)
  track.instrument.layers = [layer]
  const future = structuredClone(song)
  new Renderer(song, sources).render(c, d)
  assert.deepEqual(a, c)
  assert.deepEqual(b, d)
  assert.equal(tailFrames(song), 720)
  assert.equal(estimateResources(song, sources).voices, 5)
  const deck = new Deck(song, sources, 48000)
  deck.note(track.id, 60, 100)
  deck.render(c, d)
  assert.deepEqual(c.slice(0, 9000), a.slice(0, 9000))
  assert.deepEqual(song, future)
})
