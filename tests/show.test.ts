import { test } from 'node:test'
import assert from 'node:assert/strict'
import { midiClip, newTrack, songTemplate } from '../src/domain'
import { Renderer } from '../src/engine/render'
import type { Asset, Sources } from '../src/model'
import { checkShow, checkPages, playPlan } from '../src/show/plan'
import { validShow, type Show } from '../src/show/state'

function scenario() {
  const s = songTemplate('Session')
  const assets: Record<string, Asset> = {},
    sources: Sources = {}
  const set: Show = {
    name: 'Show',
    items: [91, 135, 83].map((bpm, i) => {
      const key = String(i + 1).repeat(64)
      const frames = 10241 + i * 127
      assets[key] = {
        id: key,
        name: 'Signal ' + i,
        frames,
        channels: 2,
        codec: 'float',
        size: frames * 8,
        rate: 48000,
      }
      const left = Float32Array.from({ length: frames }, (_, f) => ((f % 31) - 10) / 256)
      sources[key] = { rate: 48000, channels: [left, left.map((x) => -x)] }
      return {
        id: 'cue' + i,
        assetId: key,
        title: 'Cue ' + i,
        artist: '',
        gainDb: 0,
        after: 'advance',
        spacing: 0,
        notes: '',
        link: {
          project: 'p' + i,
          revision: 'v' + i,
          portable: false,
          title: 'Mix',
          tempo: [{ tick: 0, bpm }],
          meters: [{ tick: 0, beats: i + 3, unit: 4 }],
        },
      }
    }),
  }
  return { s, set, assets, sources }
}
test('three independent cue clocks render adjacent native material with no missing, duplicated or click samples', async () => {
  const { s, set, assets, sources } = scenario()
  assert.ok(validShow(set, assets))
  const ready = checkShow(set, s, assets, sources)
  const plan = playPlan(set, ready, 0)
  assert.equal(plan.active.length, 3)
  await checkPages(plan, sources)
  const render = new Renderer(plan.song, sources)
  const left = new Float32Array(plan.end),
    right = new Float32Array(plan.end)
  render.render(left, right)
  let cursor = 0
  for (const cue of set.items) {
    const x = sources[cue.assetId].channels[0]
    const tick = plan.clock.frameToTick(cursor)
    assert.ok(Math.abs(plan.clock.bpmAt(tick) - cue.link!.tempo[0].bpm) < 1e-7)
    assert.equal(plan.meter.position(tick).beat, 1)
    for (let i = 0; i < x.length; i++) {
      assert.ok(left[cursor + i] === x[i])
      assert.ok(right[cursor + i] === -x[i])
    }
    cursor += x.length
  }
  assert.equal(cursor, plan.end)
  assert.equal(render.stats.missingFrames, 0)
})
test('hold, missing media, budget pressure and withheld note carry stop before the unsafe cue', async () => {
  const { s, set, assets, sources } = scenario()
  const build = () => checkShow(set, s, assets, sources)
  const usage = build()
  assert.equal(playPlan(set, usage, 0, usage[0].memory).active.length, 1)
  assert.throws(() => playPlan(set, usage, 0, 1), /budget/)
  const live = newTrack('instrument', 'Stage')
  live.clips = [midiClip(s, 0, 'Not part of show')]
  s.tracks = [live]
  set.items[0].patchId = live.id
  set.items[1].patchId = live.id
  let rig = playPlan(set, build(), 0)
  assert.equal(rig.active.length, 1)
  assert.match(rig.hold!, /Release the instrument/)
  set.items[0].carry = true
  rig = playPlan(set, build(), 0)
  assert.equal(rig.active.length, 2)
  assert.match(rig.hold!, /Change instruments/)
  assert.equal(rig.song.tracks[1].clips.length, 0)
  assert.ok(rig.entry)
  assert.equal(rig.song.tracks.filter((t) => t.kind === 'instrument').length, 1)
  const late = set.items[1].assetId
  delete sources[late]
  await assert.rejects(checkPages(rig, sources), /Missing media/)
  assert.equal(playPlan(set, build(), 0).active.length, 1)
  assert.throws(() => playPlan(set, build(), 1), /Missing or incomplete media/)
  set.items[0].after = 'hold'
  assert.match(playPlan(set, build(), 0).hold!, /Manual hold/)
  set.items[0].patchId = 'missing'
  assert.throws(() => playPlan(set, build(), 0), /unavailable/)
})
test('tempo ramps remain local and invalid cue data is rejected before publication', () => {
  const { s, set, assets, sources } = scenario()
  set.items[0].link!.tempo = [
    { tick: 0, bpm: 123, ramp: true },
    { tick: 200, bpm: 186 },
  ]
  const plan = playPlan(set, checkShow(set, s, assets, sources), 0)
  const first = plan.active[0]
  assert.ok(plan.clock.bpmAt(110) > 150)
  assert.equal(plan.clock.bpmAt(plan.clock.frameToTick(first.end)), 135)
  set.items[0].bpm = 0
  assert.equal(validShow(set, assets), false)
  set.items[0].bpm = 120
  assert.ok(validShow(set, assets))
  set.items[1].id = set.items[0].id
  assert.equal(validShow(set, assets), false)
})
