import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateResources } from '../src/engine/resources'
import { PlaybackPressure } from '../src/engine/pressure'
import { makeInstrument } from '../src/engine/instruments'
import { MODAL_BANK_BYTES, MODAL_SCRATCH_BYTES } from '../src/engine/modal'
import { PHASE_BANK_BYTES } from '../src/engine/bandlimit'
import { kernelFor } from '../src/engine/sample'
import { testClip, testEffect, testSession } from '../scripts/engine-fixtures'

test('resource estimates deduplicate resident PCM, exclude identifiers and warn without modifying sound', () => {
  const { song, sources, track } = testSession(1000)
  track.name = 'Private source name'
  track.clips.push({ ...testClip('fixture', 500), name: 'Private file name', id: 'second' })
  for (let i = 0; i < 9; i++)
    track.effects.push({ ...testEffect('saturation', { oversample: 4 }), id: 'drive-' + i })
  const before = structuredClone(song)
  const estimate = estimateResources(song, sources)
  assert.equal(estimate.residentBytes, 8000)
  assert.equal(estimate.clips, 2)
  assert.equal(estimate.oversampled, 9)
  assert.equal(estimate.maxOversample, 4)
  assert.ok(estimate.warnings.some((w) => w.includes('oversampled')))
  assert.ok(!JSON.stringify(estimate).includes('Private'))
  assert.deepEqual(song, before)
})

test('engine pressure reduces visual traffic for a bounded period after the last reported fault', () => {
  const pressure = new PlaybackPressure()
  assert.equal(pressure.update(0, 0, 0, 0), 25)
  assert.equal(pressure.update(100, 1, 0, 0), 12)
  assert.equal(pressure.update(8099, 1, 0, 0), 12)
  assert.equal(pressure.update(8100, 1, 0, 0), 25)
  assert.equal(pressure.update(12100, 1, 1, 0), 12)
  assert.equal(pressure.update(15000, 1, 1, 23), 12)
  assert.equal(pressure.update(22999, 1, 1, 23), 12)
  assert.equal(pressure.update(23000, 1, 1, 23), 25)
})

test('resource planning counts default oversampling and full moving delay buffers, excluding dry bypasses', () => {
  const { song, sources, track } = testSession(512)
  track.effects = [
    testEffect('amp'),
    testEffect('distortion'),
    testEffect('saturation'),
    testEffect('delay', { time: 0.05 }, 0),
  ]
  const first = estimateResources(song, sources)
  assert.equal(first.oversampled, 2)
  assert.equal(first.maxOversample, 2)
  assert.equal(first.processors, 3)
  track.macros = [
    {
      id: 'knob',
      name: 'Delay',
      value: 0.4,
      targets: [
        { param: 'fx:test-delay:time', amount: 0.5 },
        { param: 'fx:test-delay:wet', amount: 0.5 },
      ],
    },
  ]
  const next = estimateResources(song, sources)
  assert.equal(next.processors, 4)
  assert.equal(next.insertBytes - first.insertBytes, (2 * song.rate + 1) * 8)
})

test('worklet estimates include shared oscillator and conversion tables without double-counting repeated layers', () => {
  const { song, sources, track } = testSession(4096)
  const plain = estimateResources(song, sources)
  assert.ok(plain.tableBytes > 1800000)
  track.instrument = makeInstrument('concert-grand')
  track.instrument.layers = [
    { type: 'piano', params: {} },
    makeInstrument('vector'),
    makeInstrument('vector'),
  ]
  const layers = estimateResources(song, sources)
  assert.equal(layers.voiceBytes, MODAL_BANK_BYTES + MODAL_SCRATCH_BYTES * 2 + PHASE_BANK_BYTES)
  assert.equal(layers.workletBytes - plain.workletBytes, layers.voiceBytes)
  const converted = estimateResources(song, sources, 44100)
  assert.equal(converted.tableBytes - layers.tableBytes, kernelFor(48000 / 44100).values.byteLength)
  track.clips.push({ ...track.clips[0], id: 'copy' })
  assert.equal(estimateResources(song, sources, 44100).tableBytes, converted.tableBytes)
})
