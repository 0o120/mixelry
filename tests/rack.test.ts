import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { fx, newProject, newTrack, songTemplate, update } from '../src/domain'
import {
  appendRack,
  localRacks,
  MAX_RACK_BYTES,
  moveStage,
  readRack,
  saveRack,
  stage,
  toggleParallel,
} from '../src/rack-preset'
import { validateProject } from '../src/storage/validate'

function setup() {
  const t = newTrack('audio', 'Private source')
  t.effects = [fx('eq'), fx('compressor'), fx('lowpass'), fx('highShelf'), fx('tremolo')]
  t.effects[0].params.gain = -4.5
  t.effects[1].sidechain = 'private-track'
  t.effects[2].wet = 0.58
  t.effects[3].enabled = false
  toggleParallel(t, 1)
  toggleParallel(t, 3)
  const [eq, comp] = t.effects
  t.macros = [
    {
      id: 'private-macro',
      name: 'Sweep',
      value: 0.8,
      targets: [
        { param: 'fx:' + eq.id + ':gain', amount: -18 },
        { param: 'fx:' + comp.id + ':wet', amount: 0.3 },
        { param: 'gainDb', amount: 6 },
      ],
    },
  ]
  return t
}
test('portable racks restore exact DSP parameters and only their own macro and branch references', () => {
  const source = setup()
  source.effects[3].locked = true
  const raw = JSON.stringify(saveRack(source, 'Shaping'))
  for (const node of source.effects) a.ok(!raw.includes(node.id))
  a.ok(!raw.includes('private') && !raw.includes('sidechain'))
  const stored = readRack(raw)
  const song = songTemplate()
  const t = newTrack('audio', 'Output')
  song.tracks = [t]
  appendRack(t, stored)
  appendRack(t, stored)
  a.equal(source.macros![0].targets.length, 3)
  a.equal(t.effects.length, 10)
  a.equal(new Set(t.effects.map((e) => e.id)).size, 10)
  for (let i = 0; i < 2; i++) {
    const ix = i * 5
    a.equal(t.effects[ix].params.gain, -4.5)
    a.equal(t.effects[ix + 1].sidechain, undefined)
    a.equal(t.effects[ix + 2].wet, 0.58)
    a.equal(t.effects[ix + 3].locked, true)
    a.equal(t.effects[ix + 3].enabled, false)
    a.equal(t.effects[ix].parallel, t.effects[ix + 1].parallel)
    a.notEqual(t.effects[ix].parallel, t.effects[ix + 2].parallel)
    const m = t.macros![i]
    a.equal(m.value, 0.8)
    a.deepEqual(m.targets, [
      { param: 'fx:' + t.effects[ix].id + ':gain', amount: -18 },
      { param: 'fx:' + t.effects[ix + 1].id + ':wet', amount: 0.3 },
    ])
  }
  a.deepEqual(
    t.macros?.map((m) => m.name),
    ['Sweep', 'Sweep 2'],
  )
  a.notEqual(t.effects[0].parallel, t.effects[5].parallel)
  validateProject(newProject(song))
})
test('a rack boundary connects or splits whole stages and reorders them without changing effect IDs', () => {
  const song = songTemplate()
  const s = setup()
  song.tracks = [s]
  delete s.effects[1].sidechain
  const moved = update(song, (d) => moveStage(d.tracks[0], 0, 1))
  const t = moved.tracks[0]
  a.deepEqual(
    t.effects.map((n) => n.type),
    ['lowpass', 'highShelf', 'eq', 'compressor', 'tremolo'],
  )
  a.deepEqual(stage(t.effects, 3), { start: 2, end: 4, locked: false })
  a.deepEqual(t.macros, s.macros)
  a.deepEqual(
    s.effects.map((n) => n.type),
    ['eq', 'compressor', 'lowpass', 'highShelf', 'tremolo'],
  )
  const joined = update(moved, (d) => toggleParallel(d.tracks[0], 2))
  a.deepEqual(stage(joined.tracks[0].effects, 1), { start: 0, end: 4, locked: false })
  const split = update(joined, (d) => toggleParallel(d.tracks[0], 2))
  a.deepEqual(stage(split.tracks[0].effects, 1), { start: 0, end: 2, locked: false })
  a.deepEqual(stage(split.tracks[0].effects, 2), { start: 2, end: 4, locked: false })
  const locked = update(split, (d) => {
    d.tracks[0].effects[0].locked = true
  })
  a.throws(() => update(locked, (d) => moveStage(d.tracks[0], 2, -1)), /Unlock/)
  a.throws(() => update(locked, (d) => toggleParallel(d.tracks[0], 1)), /Unlock/)
  validateProject(newProject(split))
})
test('legacy local rack data is isolated from malformed entries and unavailable inserts', () => {
  const source = setup()
  a.equal(
    localRacks([
      { name: 'Old', effects: source.effects },
      { name: 'Bad', effects: [{ type: 'eq', params: null }] },
      null,
    ]).length,
    1,
  )
  const rack = saveRack(source, 'Portable')
  for (const bad of [
    { ...rack, version: 2 },
    { ...rack, url: 'https://invalid.example/' },
    { ...rack, effects: [{ ...rack.effects[0], assetId: 'external' }] },
    { ...rack, effects: [{ ...rack.effects[0], params: { gain: 999 } }] },
    { ...rack, effects: [{ ...rack.effects[0], params: { script: 1 } }] },
    { ...rack, effects: [{ ...rack.effects[0], type: 'constructor' }] },
    { ...rack, macros: [{ ...rack.macros[0], targets: [{ param: 'macro:other', amount: 4 }] }] },
    { ...rack, effects: [rack.effects[0], rack.effects[0]] },
    { ...rack, effects: [{ ...rack.effects.at(-1), stateVersion: 700 }] },
  ])
    a.throws(() => readRack(JSON.stringify(bad)))
  a.throws(() => readRack('{'))
  a.throws(() => readRack('x'.repeat(MAX_RACK_BYTES + 1)), /MiB/)
})
