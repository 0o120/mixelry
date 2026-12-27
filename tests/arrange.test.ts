import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { audioClip, newTrack, songTemplate, splitAt, update, midiClip, crossfade } from '../src/domain'
import { loopCopies, mergeSlices, placeSection, reconcileLinks, ripple } from '../src/arrange'
import { compSelection, passes, placeTake, selectPass } from '../src/takes'
import { splitIntent } from '../src/stretch-actions'
import { visibleClip } from '../src/folders'
import { thin } from '../src/automation'
import { clipFade, Envelope } from '../src/engine/math'
import type { Asset } from '../src/model'

const asset: Asset = {
  id: 'b'.repeat(64),
  channels: 2,
  size: 960044,
  name: 'Impulse.wav',
  rate: 48000,
  frames: 240000,
  codec: 'wav',
}
const assets = { [asset.id]: asset }
test('insert/remove time and compound restore leave source slices joinable', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'Pass')
  s.tracks.push(t)
  t.clips.push(audioClip(asset))
  s.markers.push({ id: 'm', frame: 39000, name: 'B' })
  const r = { start: 4800, end: 14400 }
  const expanded = update(s, (d) => ripple(d, r, true, assets))
  a.equal(expanded.tracks[0].clips[1].start, 14400)
  a.equal(expanded.markers[0].frame, 48600)
  const restored = update(expanded, (d) => {
    ripple(d, r, false, assets)
    const t = d.tracks[0]
    mergeSlices(
      t,
      t.clips.map((c) => c.id),
      assets,
    )
  })
  a.deepEqual(restored.tracks, s.tracks)
  a.deepEqual(restored.markers, s.markers)
  a.equal(s.tracks[0].clips.length, 1)
})
test('clip copies retain links until trim, section duplication carries markers and envelope points', () => {
  const s = songTemplate(),
    t = newTrack('instrument', 'Keyboard')
  s.tracks.push(t)
  t.clips.push(midiClip(s, 0, 'Keys', 1))
  t.automation.push({ param: 'gainDb', points: [{ frame: 125, value: -4, curve: 0 }] })
  s.markers.push({ id: 'x', name: 'B', frame: 300 })
  const dup = update(s, (d) =>
    placeSection(
      d,
      { start: 0, end: 96000 },
      96000,
      { duplicate: true, markers: true, linked: true, automation: true, tempo: false },
      assets,
    ),
  )
  a.equal(dup.markers[1].frame, 96300)
  a.equal(
    dup.tracks[0].automation[0].points.some((p) => p.frame === 96125),
    true,
  )
  const sync = reconcileLinks(
    dup,
    update(dup, (d) => {
      d.tracks[0].clips[1].gainDb = -3
    }),
  )
  a.equal(sync.tracks[0].clips[0].gainDb, -3)
  const split = reconcileLinks(
    sync,
    update(sync, (d) => {
      splitAt(d, [], 48000, assets)
    }),
  )
  a.equal(split.tracks[0].clips[0].group, undefined)
})
test('three loop passes on two channels, offset and non-destructive comp source offsets', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'L'),
    t2 = newTrack('audio', 'R')
  s.tracks.push(t, t2)
  const result = placeTake(
    s,
    asset,
    {
      start: 123,
      routes: [
        { id: t.id, channel: 0 },
        { id: t2.id, channel: 1 },
      ],
      loop: { start: 123, end: 96123 },
      offset: 0,
      replace: false,
    },
    assets,
  )
  a.equal(result.length, 2)
  for (const [index, item] of result.entries()) {
    a.equal(item.offset, 96000)
    a.equal(item.start, 123)
    a.equal(item.channel, index)
    a.equal(item.take?.index, 2)
    a.equal(s.tracks[index].clips.length, 3)
  }
  const other = songTemplate()
  const [c] = placeTake(
    other,
    asset,
    { start: 10, routes: [{ id: 'unavailable' }], offset: 123, replace: false },
    assets,
  )
  a.equal(c.start, 0)
  a.equal(c.offset, 113)
  a.equal(c.length, asset.frames - 113)
})
test('repeat to partial range and linear thinning stay sample-bounded', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'L')
  s.tracks.push(t)
  t.clips.push(audioClip(asset))
  loopCopies(s, t.id, t.clips[0].id, 490001, assets)
  a.equal(t.clips.at(-1)?.length, 10001)
  const points = Array.from({ length: 100 }, (_, frame) => ({
    frame,
    value: Math.sin(frame / 20),
    curve: frame === 9 ? 0.4 : 0,
  }))
  const sparse = thin(points, 0.01)
  a.ok(sparse.length < 30)
  const env = new Envelope(sparse)
  for (const p of points) a.ok(Math.abs(p.value - env.at(p.frame)) <= 0.01)
})

test('crossfade ignores a hidden loop pass at the same position and pairs only visible neighbors', () => {
  const t = newTrack('audio', 'Pass')
  const a1 = { ...audioClip(asset), length: 48000, take: { group: 'a', index: 1, rating: 1 } }
  const a2 = { ...a1, id: 'alternate', take: { group: 'a', index: 2, rating: 5 }, muted: true, offset: 48000 }
  t.clips = [a1, a2]
  const saved = structuredClone(a2)
  a.equal(crossfade(t, [a1.id]), 0)
  const next = { ...audioClip(asset, 36000), length: 48000 }
  t.clips.push(next)
  a.equal(crossfade(t, [a1.id]), 1)
  a.equal(a1.fadeOut, 12000)
  a.equal(next.fadeIn, 12000)
  a.deepEqual(a2, saved)
})

test('a timeline split keeps full takes, skips hidden rows and retains one stable replayable comp', () => {
  const s = songTemplate()
  const t = newTrack('audio', 'Input')
  const ordinary = newTrack('audio', 'Muted but visible')
  ordinary.clips = [{ ...audioClip(asset), muted: true }]
  const others = [{ hidden: true }, { locked: true }, { folder: 'Band/Room' }].map((value, i) => ({
    ...newTrack('audio', 'Hidden ' + i),
    ...value,
    clips: [audioClip(asset)],
  }))
  s.collapsedFolders = ['Band']
  s.tracks = [t, ordinary, ...others]
  const [active] = placeTake(
    s,
    asset,
    { start: 0, routes: [{ id: t.id }], loop: { start: 0, end: 120000 }, offset: 0, replace: false },
    assets,
  )
  active.take!.rating = 5
  const group = active.take!.group
  const cut = splitIntent(s, [], 48000, assets)!
  a.deepEqual(cut.ids, [active.id, ordinary.clips[0].id])
  const run = () =>
    update(s, (d) => {
      a.ok(cut.apply(d, assets))
    })
  const result = run()
  a.deepEqual(result, run())
  const [track, muted, ...hidden] = result.tracks
  a.deepEqual(hidden, others)
  a.equal(muted.clips.length, 2)
  a.ok(muted.clips.every((c) => c.muted))
  const takes = passes(track, group)
  a.equal(takes.length, 2)
  a.deepEqual(takes[0], t.clips[0])
  a.deepEqual(takes[1], { ...active, id: takes[1].id, muted: true })
  a.notEqual(takes[1].id, active.id)
  const comp = track.clips.filter(visibleClip)
  a.deepEqual(
    comp.map((c) => [c.id, c.start, c.length]),
    [
      [active.id, 0, 48000],
      [cut.descendants.get(active.id), 48000, 72000],
    ],
  )
  a.ok(comp.every((c) => c.kind === 'audio' && c.take?.index === 0 && c.take.rating === 5))
  const pass = update(result, (d) => selectPass(d.tracks[0], takes[1]))
  a.deepEqual(
    pass.tracks[0].clips.filter(visibleClip).map((c) => c.length),
    [120000],
  )
  const piece = comp[1]
  if (piece.kind !== 'audio') throw Error('Expected audio')
  const restored = update(pass, (d) => selectPass(d.tracks[0], piece))
  a.deepEqual(restored.tracks[0].clips.filter(visibleClip), comp)
  const cutAgain = splitIntent(restored, [piece.id], 96000, assets)!
  const further = update(restored, (d) => {
    cutAgain.apply(d, assets)
  })
  a.equal(further.tracks[0].clips.filter(visibleClip).length, 3)
  a.deepEqual(passes(further.tracks[0], group), takes)
  const alternateCut = splitIntent(pass, [takes[1].id], 72000, assets)!
  const other = update(pass, (d) => {
    alternateCut.apply(d, assets)
  })
  a.equal(other.tracks[0].clips.length, 4)
  a.deepEqual(
    other.tracks[0].clips.filter(visibleClip).map((c) => c.length),
    [72000, 48000],
  )
})

test('comp handles survive cuts at the exact selection boundaries and another comp inside both existing fades', () => {
  const s = songTemplate()
  const track = newTrack('audio', 'Three passes')
  s.tracks.push(track)
  const [active] = placeTake(
    s,
    asset,
    { start: 0, routes: [{ id: track.id }], loop: { start: 0, end: 80000 }, offset: 0, replace: false },
    assets,
  )
  const group = active.take!.group
  let cut = s
  for (const frame of [20000, 60000]) {
    const op = splitIntent(cut, [], frame, assets)!
    cut = update(cut, (d) => {
      op.apply(d, assets)
    })
  }
  const comp = (song: typeof s, n: number, start: number, end: number) =>
    update(song, (d) => {
      const t = d.tracks[0]
      compSelection(d, t, passes(t, group)[n], { start, end }, 240, assets)
    })
  const first = comp(cut, 1, 20000, 60000)
  const level = (song: typeof s, frame: number) => {
    const signal = [0, 0, 0]
    for (const c of song.tracks[0].clips) {
      if (c.kind !== 'audio' || c.muted || frame < c.start || frame >= c.start + c.length) continue
      const pass = (c.offset - c.start) / 80000
      signal[pass] += clipFade(c, frame - c.start)
    }
    return signal
  }
  a.ok(Math.abs(level(first, 20120)[1] - Math.SQRT1_2) < 1e-12)
  a.ok(Math.abs(level(first, 59880)[1] - Math.SQRT1_2) < 1e-12)
  const second = comp(first, 0, 20120, 59880)
  let worst = 0,
    outside = 0
  for (let frame = 0; frame < 80000; frame++) {
    const before = level(first, frame),
      after = level(second, frame)
    for (const gains of [before, after]) worst = Math.max(worst, Math.abs(Math.hypot(...gains) - 1))
    if (frame < 20120 || frame >= 59880)
      for (let i = 0; i < 3; i++) outside = Math.max(outside, Math.abs(after[i] - before[i]))
  }
  a.ok(worst < 1e-12, 'constant power through the two new transitions, max deviation ' + worst)
  a.ok(outside < 1e-12, 'no changes outside the selected range, max change ' + outside)
  a.deepEqual(level(second, 40000), [1, 0, 0])
  a.deepEqual(passes(first.tracks[0], group), passes(second.tracks[0], group))
})
