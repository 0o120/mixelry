import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commit, head, update } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { Renderer } from '../src/engine/render'
import { SceneLog } from '../src/scene-log'
import { followDecision, groupedLaunch, liveAt, occurrences, renderOverrides } from '../src/scenes'
import { envelope, unpack } from '../src/storage/archive'
import { validateProject } from '../src/storage/validate'
import { conditionalSceneFixture } from './scene-fixtures'
import { compFixture } from './comp-fixtures'
import { passes } from '../src/takes'
import type { Song, Sources } from '../src/model'

function render(s: Song, sources: Sources, n: number) {
  const engine = new Renderer(s, sources)
  const left = new Float32Array(n),
    right = left.slice()
  for (let i = 0; i < n; i += 463) engine.render(left.subarray(i, i + 463), right.subarray(i, i + 463))
  return [left, right]
}

test('four bars resolve on the exact ramp boundary, both weighted extremes agree across tracks and rolling windows', async () => {
  const f = await conditionalSceneFixture()
  const map = new TempoMap(f.song.tempo)
  const at = map.tickToFrame(4 * 3840)
  const active = new Map(groupedLaunch(f.song, f.verse, 0).map((c) => [c.trackId, { ...c, seed: 735 }]))
  for (const weight of [0, 100]) {
    for (const c of f.verse.cells) c.followRule!.weight = weight
    const plan = renderOverrides(f.song, active, 0, f.assets)
    const next = renderOverrides(f.song, active, at - 37, f.assets)
    for (let i = 0; i < 2; i++) {
      const id = f.tracks[i].id
      const windows = plan.intervals.get(id)!
      const target = (weight ? f.fill : f.verse).cells[i].id
      assert.equal(windows[0].next?.frame, at)
      for (let j = 0; j < 4; j++) {
        assert.equal(windows[j].pass, j + 1)
        assert.equal(windows[j].start, map.tickToFrame(j * 3840))
        assert.equal(windows[j].end, map.tickToFrame((j + 1) * 3840))
      }
      assert.equal(liveAt(windows, at - 1)?.cellId, f.verse.cells[i].id)
      assert.equal(liveAt(windows, at)?.cellId, target)
      assert.equal(liveAt(next.intervals.get(id), at)?.cellId, target)
      assert.equal(liveAt(next.intervals.get(id), at)?.start, at)
      if (weight) assert.equal(windows.length, 5)
    }
    const [left, right] = render(plan.song, f.sources, at + 200)
    assert.deepEqual(left, right)
    assert.equal(left[at - 1], 0.125)
    assert.equal(left[at], weight ? -0.25 : 0.125)
  }
})

test('weighted draws are stable per boundary and choose both actions, including stop, missing and clear fallbacks', async () => {
  const f = await conditionalSceneFixture()
  const cell = f.verse.cells[0]
  cell.followRule!.weight = 35
  cell.followRule!.b = { kind: 'stop' }
  const probes = Array.from({ length: 4096 }, (_, seed) => followDecision(f.song, cell, 193706, seed)!)
  const first = probes.filter((v) => v.branch === 'a')
  assert.ok(first.length > 1200 && first.length < 1650)
  assert.ok(first.every((v) => v.target === f.fill.cells[0]))
  for (const [seed, v] of probes.entries()) {
    assert.deepEqual(followDecision(f.song, cell, 193706, seed), v)
    if (v.branch === 'b') assert.equal(v.reason, 'stop')
  }
  cell.followRule!.weight = 100
  const slot = { trackId: cell.trackId, cell, frame: 0 }
  f.fill.cells.splice(0, 1)
  assert.equal(followDecision(f.song, cell, 193706)?.reason, 'empty')
  f.set.scenes.splice(1, 1)
  assert.equal(followDecision(f.song, cell, 193706)?.reason, 'missing')
  const clips = occurrences(f.song, slot, { start: 0, end: 48000 * 500 }, f.assets)
  assert.equal(clips.length, 4)
  validateProject(f.project)
  cell.followRule!.weight = 101
  assert.throws(() => validateProject(f.project), /cell configuration/)
  cell.followRule!.weight = 50
  cell.follow = 'next'
  assert.throws(() => validateProject(f.project), /cell configuration/)
})

test('a captured branch survives target removal, cross-window refreshes, manual overrides and archive reload without rerolling', async () => {
  const f = await conditionalSceneFixture()
  const map = new TempoMap(f.song.tempo),
    at = map.tickToFrame(4 * 3840),
    end = map.tickToFrame(5 * 3840)
  const log = new SceneLog()
  const active = new Map(groupedLaunch(f.song, f.verse, 0).map((c) => [c.trackId, { ...c, seed: 1413 }]))
  const live = renderOverrides(f.song, active, 0, f.assets)
  log.confirm(0, live.song, active)
  const refreshed = renderOverrides(f.song, active, 34212, f.assets)
  log.confirm(34212, refreshed.song, active)
  const replacement = new Map(groupedLaunch(f.song, f.breakdown, at).map((c) => [c.trackId, c]))
  const override = renderOverrides(f.song, replacement, at, f.assets)
  log.confirm(at, override.song, replacement)
  log.finish(end)
  const deleted = update(f.song, (s) => {
    s.liveSets![0].scenes.splice(1, 2)
  })
  const printed = update(deleted, (s) => log.write(s, f.assets))
  for (const t of printed.tracks) {
    assert.equal(t.clips.length, 5)
    assert.equal(t.clips[4].name, 'Break probe')
    assert.equal(t.clips[4].start, at)
    assert.deepEqual(
      t.clips.map((v) => v.start),
      Array.from({ length: 5 }, (_, i) => map.tickToFrame(i * 3840)),
    )
  }
  const project = commit(f.project, printed, 'Capture performance')
  const original = render(live.song, f.sources, at),
    extra = render(override.song, f.sources, end)
  for (const layout of [1, 2] as const) {
    const recovered = await unpack(new Blob([...envelope(project, true, layout), f.blob]))
    const result = render(head(recovered.project).song, f.sources, end)
    for (let c = 0; c < 2; c++) {
      assert.deepEqual(result[c].subarray(0, at), original[c])
      assert.deepEqual(result[c].subarray(at), extra[c].subarray(at))
    }
  }
})

test('locked and hidden lanes are excluded from launches and prevent partial capture writes', async () => {
  for (const kind of ['lock', 'hidden', 'collapse']) {
    const f = await conditionalSceneFixture()
    const launch = new Map(groupedLaunch(f.song, f.verse, 0).map((c) => [c.trackId, c]))
    const plan = renderOverrides(f.song, launch, 0, f.assets),
      log = new SceneLog()
    log.confirm(0, plan.song, launch)
    log.finish(8000)
    const t = f.song.tracks[1]
    if (kind === 'lock') t.locked = true
    if (kind === 'hidden') t.hidden = true
    if (kind === 'collapse') {
      t.folder = 'Band/Room'
      f.song.collapsedFolders = ['Band']
    }
    assert.equal(groupedLaunch(f.song, f.verse, 0).length, 1)
    assert.equal(followDecision(f.song, f.verse.cells[1], 100)?.reason, 'blocked')
    const before = structuredClone(f.song)
    assert.throws(() => log.write(f.song, f.assets), /Right/)
    assert.deepEqual(f.song, before)
    t.locked = t.hidden = false
    f.song.collapsedFolders = []
    assert.equal(update(f.song, (s) => log.write(s, f.assets)).tracks[0].clips.length, 1)
  }
})

test('a printed silence keeps alternate loop takes and their ratings available', () => {
  const f = compFixture(1).make()
  f.chosen[0].take!.rating = 4
  const key = f.song.tracks[0].id
  const launch = new Map([[key, { trackId: key, frame: 12000 }]])
  const plan = renderOverrides(f.song, launch, 12000, f.assets),
    log = new SceneLog()
  log.confirm(12000, plan.song, launch)
  log.finish(24000)
  const output = update(f.song, (s) => log.write(s, f.assets))
  const list = passes(output.tracks[0], f.group)
  assert.equal(list.length, 4)
  assert.ok(list.every((v) => v.muted && v.length === 96000))
  assert.equal(list[3].take!.rating, 4)
  assert.deepEqual(
    output.tracks[0].clips.filter((v) => !v.muted).map((c) => [c.start, c.length]),
    [
      [0, 12000],
      [24000, 72000],
    ],
  )
})
test('resolved conditional choices survive later edits to the probability and destination without a second draw', async () => {
  for (const chance of [0, 37, 100]) {
    const f = await conditionalSceneFixture()
    for (const c of f.verse.cells) c.followRule!.weight = chance
    const at = new TempoMap(f.song.tempo).tickToFrame(15360)
    const active = new Map(groupedLaunch(f.song, f.verse, 0).map((c) => [c.trackId, { ...c, seed: 7315 }]))
    const plan = renderOverrides(f.song, active, 0, f.assets)
    const actual = plan.song.tracks[0].clips[4].name
    const log = new SceneLog()
    log.confirm(0, plan.song, active)
    log.finish(at + 127)
    const altered = update(f.song, (s) => {
      for (const c of s.liveSets![0].scenes[0].cells) {
        c.followRule = { a: { kind: 'scene', sceneId: f.breakdown.id }, weight: 100 }
      }
    })
    const saved = update(altered, (s) => log.write(s, f.assets))
    for (const t of saved.tracks) {
      assert.equal(t.clips[4].name, actual)
      assert.equal(t.clips[4].length, 127)
    }
  }
})
