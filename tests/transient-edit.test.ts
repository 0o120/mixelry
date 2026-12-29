import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commit, head, sliceClip, update } from '../src/domain'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { pack, unpack } from '../src/storage/archive'
import { applyComp, planComp, stop } from '../src/comp'
import { visibleClip } from '../src/folders'
import { passes } from '../src/takes'
import { applyTiming, planTiming, timingKit } from '../src/transient-edit'
import { detectKit } from '../src/transient-detect'
import {
  mergeDetections,
  placeHits,
  protect,
  timingCuts,
  timingDefaults,
  type HitSettings,
} from '../src/transient-guide'
import type { Song, Sources } from '../src/model'
import { compFixture, micDelay } from './comp-fixtures'
import { drumFixture, hitFrames, kitLength, protectTail } from './transient-fixtures'

function print(song: Song, sources: Sources, mic: number, length = kitLength) {
  const r = new Renderer({ ...song, tracks: [song.tracks[mic]] }, sources)
  const l = new Float32Array(length),
    other = l.slice()
  for (let i = 0; i < l.length; i += 511) r.render(l.subarray(i, i + 511), other.subarray(i, i + 511))
  assert.deepEqual(l, other)
  return l
}

test('two reviewed guides move 20 out of 24 hits together on eight microphones, preserve actual source fill and round-trip without changing old data', async () => {
  const { song, clips, sources, channels, asset, assets, blob, project } = await drumFixture()
  const kit = timingKit(song, clips[0].id, [], sources)
  const hits = await detectKit({
    tracks: kit.lanes.slice(0, 2).map((v) => ({ id: v.track.id, clips: v.clips })),
    sensitivity: 0.5,
    sources,
    tempo: song.tempo,
    range: kit.range,
  })
  assert.equal(hits.length, 48)
  const guide = mergeDetections(hits, 384)
  assert.equal(guide.length, 24)
  assert.ok(guide.every((h) => h.members.length === 2 && !h.selected))
  assert.deepEqual(
    guide.map((h) => h.members[0].frame),
    hitFrames,
  )
  assert.deepEqual(
    guide.map((h) => h.members[1].frame),
    hitFrames.map((v) => v + 13),
  )
  for (const hit of guide) hit.selected = true
  const cfg: HitSettings = {
    ...timingDefaults,
    grid: 480,
    curve: 'linear',
    protected: [{ start: protectTail, end: kitLength }],
  }
  const edit = planTiming(song, kit, guide, cfg, assets)
  assert.equal(edit.positions.filter((p) => p.delta).length, 20)
  assert.equal(edit.positions.filter((p) => p.protected).length, 4)
  assert.ok(edit.cuts.some((c) => c.fill) && edit.cuts.some((c) => c.trim))
  const output = update(song, (s) => applyTiming(s, edit))
  assert.deepEqual(
    output.tracks[0].clips.map((c) => [c.start, c.length, c.fadeIn, c.fadeOut]),
    output.tracks[7].clips.map((c) => [c.start, c.length, c.fadeIn, c.fadeOut]),
  )
  assert.equal(song.tracks[0].clips[0], clips[0])
  const next = commit(project, output, 'Move grouped drum hits')
  const reload = (await unpack(await pack(next, new Map([[asset.id, blob]]), true))).project
  assert.equal(reload.revisions.length, 2)
  const prior = reload.revisions.find((v) => v.id === head(reload).parent)!
  assert.deepEqual(prior.song, song)
  for (let mic = 0; mic < 8; mic++) {
    const result = print(head(reload).song, sources, mic),
      original = channels[mic]
    let transients = 0,
      gaps = 0
    for (const v of result) {
      if (v > 0.5) transients++
      if (v < 1 / 65537) gaps++
    }
    assert.equal(transients, 24)
    assert.equal(gaps, 0)
    assert.deepEqual(result.subarray(protectTail), original.subarray(protectTail))
    for (const [i, position] of edit.positions.entries()) {
      const raw = hitFrames[i] + micDelay * mic,
        expected = raw + position.delta
      assert.equal(result[expected], original[raw])
      assert.deepEqual(
        result.subarray(expected - 100, expected + 270),
        original.subarray(raw - 100, raw + 270),
      )
    }
    for (const piece of head(reload).song.tracks[mic].clips) {
      assert.ok(piece.kind === 'audio' && piece.channel === mic && piece.speed === 1)
      assert.ok(piece.offset >= 0 && piece.offset + piece.length <= asset.frames)
    }
  }
})

test('duplicate clustering is bounded, manual moves respect limits, unselected and protected hits never move', () => {
  const hits = mergeDetections(
    [1000, 1090, 1180, 5000, 13000].map((frame, i) => ({
      frame,
      track: i % 2 ? 'a' : 'b',
      strength: i === 3 ? 0.2 : 0.8,
    })),
    100,
  )
  assert.deepEqual(
    hits.map((h) => h.members.length),
    [2, 1, 1, 1],
  )
  assert.deepEqual(
    hits.map((h) => h.selected),
    [false, false, false, true],
  )
  const map = new TempoMap([
    { tick: 0, bpm: 120 },
    { tick: 960, bpm: 140 },
  ])
  hits[0].selected = true
  hits[0].target = 5000
  const positions = placeHits(
    hits,
    { ...timingDefaults, maxMove: 120, protected: [{ start: 12000, end: 14000 }] },
    map,
  )
  assert.deepEqual(
    positions.map((p) => p.delta),
    [120, 0, 0, 0],
  )
  assert.ok(positions[0].limited && positions[3].protected)
  assert.deepEqual(
    protect([
      { start: 3, end: 7 },
      { start: 4, end: 11 },
    ]),
    [{ start: 3, end: 11 }],
  )
  assert.throws(
    () => timingCuts(positions, { start: 0, end: 20000 }, timingDefaults, []),
    /Too little material/,
  )
  const half = placeHits([hits[3]], { ...timingDefaults, strength: 50 }, map)
  assert.equal(half[0].delta, -500)
})

test('incomplete, frozen, ambiguous, locked, stale or too-short microphone edits reject atomically', async () => {
  const { song, sources, assets, clips } = await drumFixture()
  const guide = mergeDetections([{ frame: 12096, track: 'kick', strength: 1 }], 384)
  const kit = timingKit(song, clips[0].id, [], sources)
  const edit = planTiming(song, kit, guide, timingDefaults, assets)
  for (const fault of ['missing', 'locked', 'frozen', 'gap', 'stale', 'overlap', 'handles']) {
    const bad = update(song, (s) => {
      const t = s.tracks[7]
      if (fault === 'missing') t.clips = []
      if (fault === 'locked') t.locked = true
      if (fault === 'frozen') t.frozen = { kind: 'audio', effects: [], automation: [], clips: [] }
      if (fault === 'stale') t.clips[0].gainDb = -4
      if (fault === 'gap') t.clips[0].start = 100
      if (fault === 'overlap') t.clips.push({ ...t.clips[0], id: 'extra' })
      if (fault === 'handles') t.clips[0].fadeIn = 11980
    })
    const copy = structuredClone(bad)
    if (fault === 'stale') assert.throws(() => update(bad, (s) => applyTiming(s, edit)), /changed/)
    else
      assert.throws(
        () => planTiming(bad, timingKit(bad, clips[0].id, [], sources), guide, timingDefaults, assets),
        /Room R/,
      )
    assert.deepEqual(bad, copy)
  }
  const originalClip = clips[0]
  const narrow = timingKit(song, originalClip.id, [], sources, { start: 12000, end: 16000 })
  assert.throws(() => planTiming(song, narrow, guide, timingDefaults, assets), /pre-roll/)
  assert.throws(
    () =>
      planTiming(song, kit, guide, { ...timingDefaults, protected: [{ start: 12000, end: 16000 }] }, assets),
    /unprotected/,
  )
})

test('a shared transient move after a linked swipe leaves all four numbered passes and the protected phrase intact', () => {
  const { song, sources, assets, chosen, group } = compFixture().make()
  const edit = planComp(
    song,
    song.tracks[0].id,
    chosen[0].id,
    { kind: 'swipe', pass: 2, range: { start: 25000, end: 57000 }, fade: 184 },
    assets,
  )
  const comp = update(song, (s) => applyComp(s, edit))
  const kit = timingKit(comp, edit.focus, [], sources)
  const guide = mergeDetections(
    [8000, 40000, 72000].map((frame) => ({ track: 'm1', frame, strength: 1 })),
    160,
  )
  guide[0].selected = false
  guide[1].target = 40641
  guide[2].selected = false
  const move = planTiming(
    comp,
    kit,
    guide,
    { ...timingDefaults, protected: [{ start: 61000, end: 96000 }] },
    assets,
  )
  const edited = update(comp, (s) => applyTiming(s, move))
  for (let mic = 0; mic < 8; mic++) {
    assert.deepEqual(passes(edited.tracks[mic], group), passes(comp.tracks[mic], group))
    const a = print(comp, sources, mic, 96000),
      b = print(edited, sources, mic, 96000)
    assert.deepEqual(b.subarray(0, 30000), a.subarray(0, 30000))
    assert.deepEqual(b.subarray(61000), a.subarray(61000))
    const from = 40000 + micDelay * mic
    assert.deepEqual(b.subarray(from + 641 - 90, from + 641 + 230), a.subarray(from - 90, from + 230))
    assert.ok(
      edited.tracks[mic].clips.filter(visibleClip).every((c) => c.kind === 'audio' && c.take?.index === 0),
    )
  }
})

test('a zero-length fade joined at an exact clip boundary still fills from the correct retained handle', async () => {
  const { song, sources, assets, clips } = await drumFixture()
  const s = update(song, (d) => {
    for (const t of d.tracks) {
      const clip = t.clips[0],
        map = new TempoMap(d.tempo)
      t.clips = [
        sliceClip(clip, { start: 0, end: 11616 }, map, assets),
        sliceClip(clip, { start: 11616, end: stop(clip) }, map, assets, true),
      ]
    }
  })
  const guide = mergeDetections([{ frame: 12096, track: 'kick', strength: 1 }], 20)
  guide[0].target = 12600
  const kit = timingKit(s, s.tracks[0].clips[1].id, [], sources)
  assert.throws(() => planTiming(s, kit, guide, { ...timingDefaults, fade: 0 }, assets), /material/)
  const complete = timingKit(song, clips[0].id, [], sources)
  const edited = update(song, (d) =>
    applyTiming(d, planTiming(song, complete, guide, { ...timingDefaults, fade: 0 }, assets)),
  )
  const x = print(edited, sources, 0)
  assert.ok(x.every((v) => v > 0))
  assert.equal(x[12600], sources[clips[0].assetId].channels[0][12096])
})
