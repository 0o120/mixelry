import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MidiClip } from '../src/model'
import { Renderer, tailFrames } from '../src/engine/render'
import { makeInstrument, instrumentPresets, instrumentSpecs } from '../src/engine/instruments'
import { ModalSynth, type ModalType } from '../src/engine/modal'
import { tune } from '../src/engine/tuner'
import { testSong, testTrack } from '../scripts/engine-fixtures'
import { probeModal } from '../scripts/engine-modal'

function fixture(name: string) {
  const song = testSong(),
    track = testTrack('probe', 'instrument')
  track.instrument = makeInstrument(name)
  const clip: MidiClip = {
    kind: 'midi',
    id: 'probe',
    name: 'Excitation',
    start: 0,
    startTick: 0,
    lengthTicks: 2880,
    length: 72000,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    controllers: [],
    notes: [{ id: 'test', pitch: 69, velocity: 120, tick: 7, duration: 1200 }],
  }
  track.clips = [clip]
  song.tracks.push(track)
  return { song, track, clip }
}

function read(e: Renderer, start: number, length: number, size = 1024) {
  const l = new Float32Array(length),
    r = new Float32Array(length)
  e.seek(start)
  for (let i = 0; i < length; i += size) e.render(l, r, i, Math.min(length - i, size))
  assert.equal(e.faults, 0)
  return [l, r]
}

for (const type of ['piano', 'acoustic', 'mallet'] as ModalType[]) {
  test(type + ' respects modal decay, velocity tilt, brightness, alias rejection and tuning', () => {
    const stats = probeModal(type)
    assert.ok(Math.abs(stats.decayDb - 60) < 0.01)
    assert.ok(stats.velocityTiltDb > 5)
    assert.ok(stats.brightnessTiltDb > 5)
    assert.ok(stats.worstResidualDb < -110)
    const { song, track } = fixture(type)
    const [left, right] = read(new Renderer(song, {}), 0, 48000)
    assert.ok(left.slice(0, 175).every((x) => x === 0))
    assert.ok(left.some((x, i) => Math.abs(x - right[i]) > 0.001))
    const estimate = tune(left.slice(3600, 15900), 48000)
    assert.ok(estimate && Math.abs(estimate.hz - 440) < 1.5, JSON.stringify(estimate))
    track.instrument = { type, params: {} }
    const defaults = read(new Renderer(song, {}), 0, 48000)
    assert.deepEqual(defaults[0], left)
    assert.deepEqual(defaults[1], right)
  })

  test(type + ' follows pitch, expression and pedal events across seeks and irregular block sizes', () => {
    const { song, clip } = fixture(type)
    clip.notes[0].duration = 500
    clip.controllers = [
      { tick: 100, channel: 0, cc: 64, value: 127 },
      { tick: 383, channel: 0, cc: -1, value: -8192 },
      { tick: 420, channel: 0, cc: 74, value: 80 },
      { tick: 585, channel: 0, cc: 1, value: 100 },
      { tick: 775, channel: 0, cc: 11, value: 54 },
      { tick: 882, channel: 0, cc: -1, value: 0 },
      { tick: 1100, channel: 0, cc: 64, value: 0 },
    ]
    const engine = new Renderer(song, {})
    const a = read(engine, 0, 68000)
    const start = 11801
    const b = read(engine, start, 21000, 137)
    let max = 0
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < b[j].length; i++) max = Math.max(max, Math.abs(b[j][i] - a[j][start + i]))
    assert.ok(max < 1e-7, type + ' chase discrepancy ' + max)
    assert.ok(a[0].subarray(22000, 26000).some((x) => Math.abs(x) > 1e-6))
    assert.ok(a[0].subarray(27500 + tailFrames(song)).every((x) => x === 0))
  })

  test(type + ' remains finite and fully settles at model extremes and uncommon sample rates', () => {
    for (const rate of [24000, 44100, 48000, 96000])
      for (const edge of ['min', 'max'] as const) {
        const params = Object.fromEntries(
          Object.entries(instrumentSpecs[type].params).map(([name, p]) => [name, p[edge]]),
        )
        const m = new ModalSynth(type, rate, params.tune, params)
        for (const note of [0, 21, 65, 88, 108, 127]) {
          m.begin(note, 1, 1, 0, 0)
          for (let i = 0; i < 1024; i++) {
            m.step(params.brightness)
            assert.ok(Math.abs(m.left) < 8 && Math.abs(m.right) < 8)
          }
          m.begin(note, 1, 1, 300, 300)
          m.step(params.brightness)
          assert.equal(m.left, 0)
          assert.equal(m.right, 0)
        }
      }
  })
}

test('each generated piano, pluck and bar variation produces a distinct, unclipped default excitation', () => {
  const identifiers = instrumentPresets.map((item) => item.id)
  assert.equal(new Set(identifiers).size, identifiers.length)
  for (const id of Object.keys(instrumentSpecs)) assert.equal(makeInstrument(id).type, id)
  const variations = instrumentPresets.filter((p) =>
    ['piano', 'acoustic', 'mallet'].includes(p.instrument.type),
  )
  const signatures = new Set<string>()
  for (const preset of variations) {
    const { song } = fixture(preset.id)
    const [a, b] = read(new Renderer(song, {}), 0, 16384)
    assert.ok(a.every((x) => Math.abs(x) < 1) && b.every((x) => Math.abs(x) < 1))
    assert.ok(a.some((x) => Math.abs(x) > 0.05))
    signatures.add([a[241], b[1100], a[3001], b[7000]].join('/'))
  }
  assert.ok(variations.length >= 9)
  assert.equal(signatures.size, variations.length)
})
