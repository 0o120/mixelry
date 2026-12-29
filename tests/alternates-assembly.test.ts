import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioClip, midiClip, newTrack, songTemplate, commit, newProject, head, extent } from '../src/domain'
import { Envelope } from '../src/engine/math'
import { MeterMap, TempoMap } from '../src/engine/time'
import { assemble, type Edit } from '../src/arrangements/assembly'
import { validateProject } from '../src/storage/validate'
import { pack, unpack } from '../src/storage/archive'
import { hashBlob } from '../src/storage/hash'
import type { Asset } from '../src/model'
import { compLayout, planComp } from '../src/comp'
import { makeMatrix, rangeRows, pair, outputColumns, planBatch } from '../src/media/batch/matrix'
import { compFixture } from './comp-fixtures'

function fixture() {
  const s = songTemplate('Alternate')
  s.tempo = [
    { tick: 0, bpm: 120 },
    { tick: 30720, bpm: 90 },
    { tick: 61440, bpm: 150 },
  ]
  s.keys = [
    { tick: 0, fifths: 2, minor: true },
    { tick: 53760, fifths: -2, minor: false },
    { tick: 61440, fifths: 3, minor: true },
  ]
  s.chords = [
    { tick: 0, id: 'T', root: 2, quality: 'minor', inversion: 0 },
    { tick: 53760, id: 'D', root: 3, quality: '7', inversion: 0 },
    { tick: 61440, id: 'R', root: 4, quality: 'major', inversion: 0 },
  ]
  const map = new TempoMap(s.tempo),
    meter = new MeterMap(s.meters)
  const twelve = map.tickToFrame(meter.tickAt(13)),
    sixteen = map.tickToFrame(meter.tickAt(17))
  const len = sixteen + 144000
  const asset: Asset = {
    id: '8'.repeat(64),
    name: 'Reference',
    channels: 2,
    size: len * 8,
    rate: 48000,
    frames: len,
    codec: 'float',
  }
  const a = newTrack('audio', 'Pulse')
  a.clips = [audioClip(asset)]
  a.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -11, curve: -0.7 },
        { frame: twelve + 13, value: -2, curve: 0.4 },
        { frame: sixteen + 67566, value: -4, curve: 0 },
      ],
    },
  ]
  const m = newTrack('instrument', 'Piano')
  const part = midiClip(s, sixteen, 'Tail', 1)
  part.notes = [{ id: 'keep', tick: 32, duration: 180, pitch: 62, velocity: 118 }]
  m.clips = [part]
  s.tracks = [a, m]
  s.markers = [
    { id: 'middle', frame: twelve + 110, name: 'Omit' },
    { id: 'end', frame: sixteen, name: 'After' },
  ]
  s.loop = { start: 0, end: sixteen }
  const spec: Edit = {
    target: s.loop,
    parts: [{ start: 0, end: twelve }],
    tempo: true,
    markers: true,
    picture: true,
    automation: true,
    linked: false,
  }
  return { s, twelve, sixteen, asset, map, spec, assets: { [asset.id]: asset } }
}

test('16 to 12 bars across tempo changes preserves following audio, keys, chords, automation and note time', () => {
  const { s, twelve, sixteen, spec, assets, map } = fixture()
  const before = structuredClone(s)
  assert.equal(twelve, 1280000)
  assert.equal(sixteen, 1792000)
  const { song, shift } = assemble(s, s, spec, assets)
  const after = new TempoMap(song.tempo)
  assert.equal(shift, -512000)
  assert.equal(extent(song), twelve + 144000)
  assert.deepEqual(song.loop, { start: 0, end: twelve })
  assert.deepEqual(
    song.markers.map((m) => [m.name, m.frame]),
    [['After', twelve]],
  )
  assert.deepEqual(
    song.keys?.map((n) => n.fifths),
    [2, 3],
  )
  assert.deepEqual(
    song.chords?.map((n) => n.root),
    [2, 4],
  )
  const c = song.tracks[0].clips[1]
  assert.ok(c.kind === 'audio')
  assert.equal(c.start, twelve)
  assert.equal(c.offset, sixteen)
  assert.equal(c.length, 144000)
  assert.equal(after.tickToFrame(46080), twelve)
  assert.equal(after.bpmAt(46080), 150)
  const tail = song.tracks[1].clips[0]
  assert.ok(tail.kind === 'midi')
  assert.equal(after.tickToFrame(tail.startTick + tail.notes[0].tick), map.tickToFrame(61440 + 32) + shift)
  const envA = new Envelope(s.tracks[0].automation[0].points)
  const envB = new Envelope(song.tracks[0].automation[0].points)
  for (let f = 0; f < extent(song); f += 89)
    assert.ok(Math.abs(envB.at(f) - envA.at(f >= twelve ? f - shift : f)) < 1e-7, 'envelope ' + f)
  assert.deepEqual(s, before)
})
test('a source from another revision can restore its own ramp and selected meter at both joins', () => {
  const { s, spec, assets, map } = fixture()
  const other = structuredClone(s)
  other.tempo = [
    { tick: 0, bpm: 104, ramp: true, endBpm: 145 },
    { tick: 49000, bpm: 84 },
  ]
  other.meters = [{ tick: 0, unit: 4, beats: 3 }]
  const src = new TempoMap(other.tempo)
  const { song } = assemble(
    s,
    other,
    { ...spec, target: { start: 22000, end: 121001 }, parts: [{ start: 32111, end: 134711 }] },
    assets,
  )
  const result = new TempoMap(song.tempo)
  for (let f = 0; f < 400000; f += 41) {
    const actual = result.bpmAt(result.frameToTick(f))
    const expected =
      f < 22000
        ? map.bpmAt(map.frameToTick(f))
        : f < 124600
          ? src.bpmAt(src.frameToTick(f - 22000 + 32111))
          : map.bpmAt(map.frameToTick(f - 3599))
    assert.ok(Math.abs(actual - expected) < 1e-8, 'tempo ' + f)
  }
  assert.deepEqual(
    song.meters.map((m) => m.beats),
    [4, 3, 4],
  )
})
test('repeating a complete part creates separate edit IDs, only grouping when requested. Partial scope leaves other tracks alone', () => {
  const { s, spec, twelve, sixteen, assets } = fixture()
  const cfg = {
    ...spec,
    target: { start: sixteen, end: sixteen + 76800 },
    parts: [
      { start: sixteen, end: sixteen + 76800 },
      { start: sixteen, end: sixteen + 76800 },
    ],
    tracks: [s.tracks[1].id],
    tempo: false,
    markers: false,
    picture: false,
  }
  const solo = assemble(s, s, cfg, assets).song
  assert.equal(solo.tracks[0], s.tracks[0])
  assert.deepEqual(
    solo.tracks[1].clips.map((c) => c.group),
    [undefined, undefined],
  )
  const linked = assemble(s, s, { ...cfg, linked: true }, assets).song
  const [a, b] = linked.tracks[1].clips
  assert.ok(a.group)
  assert.equal(b.group, a.group)
  assert.notEqual(a.id, b.id)
  assert.throws(() => assemble(s, s, { ...cfg, tempo: true }, assets), /all tracks/)
  s.tracks[0].locked = true
  assert.throws(() => assemble(s, s, spec, assets), /Unlock/)
  assert.equal(s.tracks[0].clips[0].length, twelve + 512000 + 144000)
})
test('an independent version keeps media and the active head across both archive formats', async () => {
  const s = songTemplate()
  const t = newTrack('audio', 'Mic')
  const blob = new Blob([new Uint8Array(4096)])
  const asset = {
    id: await hashBlob(blob),
    size: 4096,
    rate: s.rate,
    frames: 512,
    channels: 2,
    name: 'Raw',
    codec: 'float',
  }
  const assets = { [asset.id]: asset }
  t.clips = [audioClip(asset)]
  s.tracks = [t]
  const base = newProject(s)
  base.assets = assets
  const { song, arrangement } = assemble(
    s,
    s,
    {
      target: { start: 0, end: 512 },
      parts: [{ start: 1, end: 199 }],
      markers: true,
      picture: false,
      automation: true,
      tempo: true,
      linked: false,
    },
    assets,
  )
  const candidate = commit(base, song, 'Try edit', { snapshot: 'Alt', arrangement })
  const dual = { ...candidate, head: base.head }
  validateProject(dual)
  for (const full of [true, false]) {
    const reopened = await unpack(await pack(dual, new Map([[asset.id, blob]]), full))
    assert.equal(reopened.project.head, base.head)
    assert.equal(extent(head(reopened.project).song), 512)
    assert.equal(reopened.project.revisions.length, full ? 2 : 1)
    if (full) assert.deepEqual(reopened.project.revisions[1].arrangement, arrangement)
  }
})

test('a middle replacement leaves all three pieces swipeable across eight microphones', () => {
  const { song, assets } = compFixture().make()
  const start = 24000,
    end = 72000
  const edit = {
    target: { start, end },
    parts: [{ start: 12000, end: 36000 }],
    automation: true,
    markers: true,
    picture: false,
    tempo: true,
    linked: false,
  }
  const next = assemble(song, song, edit, assets).song
  const lead = next.tracks[0]
  const active = lead.clips.filter((c) => !c.muted)
  assert.equal(active.length, 3)
  const groups = new Set<string>()
  for (const [i, c] of active.entries()) {
    assert.ok(c.kind === 'audio' && c.take)
    const key = c.take.group
    groups.add(key)
    assert.equal(c.start, i * 24000)
    const plan = planComp(
      next,
      lead.id,
      c.id,
      { kind: 'swipe', pass: 2, range: { start: c.start + 6000, end: c.start + 18000 }, fade: 32 },
      assets,
    )
    assert.equal(plan.tracks.length, 8)
    for (const [j, t] of plan.tracks.entries()) {
      const layout = compLayout({ ...next.tracks[j], clips: t.clips }, key, assets)
      assert.deepEqual(
        layout.layers.map((p) => p.pass),
        [4, 2, 4],
      )
      assert.deepEqual(
        layout.seams.map((s) => s.frame),
        [c.start + 6000, c.start + 18000],
      )
    }
  }
  assert.equal(groups.size, 3)
  assert.equal(song.tracks[0].clips.length, 4)
})
test('unique moved regions preserve saved delivery targets while repeats require explicit review', () => {
  const { s, assets, spec } = fixture()
  const one = { id: 'first', frame: 0, end: 48000, name: 'First' },
    two = { id: 'second', frame: 48000, end: 96000, name: 'Second' }
  s.markers = [one, two]
  const job = makeMatrix(s)
  job.game = { family: job.id, platform: 'desktop', loop: true, variant: 1 }
  job.cells = [pair(rangeRows(s)[2], outputColumns(s)[0])]
  s.renderSets = [job]
  const id = planBatch(s, [job]).files[0].matrix!.game!.id
  const a = { start: 0, end: 48000 },
    b = { start: 48000, end: 96000 }
  const edit = { ...spec, target: { start: 0, end: 96000 }, parts: [b, a] }
  const reordered = assemble(s, s, edit, assets).song
  const printed = planBatch(reordered, reordered.renderSets!).files[0]
  assert.equal(printed.start, 48000)
  assert.equal(printed.matrix!.game!.id, id)
  assert.deepEqual(
    reordered.markers.map((m) => m.id),
    ['second', 'first'],
  )
  const repeat = assemble(s, s, { ...edit, parts: [a, a] }, assets).song
  assert.equal(new Set(repeat.markers.map((m) => m.id)).size, 2)
  assert.throws(() => planBatch(repeat, [job]), /missing range/)
  const copied = assemble(s, s, { ...edit, target: b, parts: [a] }, assets).song
  assert.equal(planBatch(copied, [job]).files[0].start, 0)
  assert.notEqual(copied.markers[0].id, copied.markers[1].id)
})
