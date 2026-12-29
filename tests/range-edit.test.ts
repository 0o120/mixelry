import { strict as a } from 'node:assert'
import { test } from 'node:test'
import { testSong, testTrack, testSession, testClip } from '../scripts/engine-fixtures'
import { head, newProject, update, midiClip, sourceFrame } from '../src/domain'
import { copyRange, eraseRange, pasteParts, copyWhole, rangeDragIds } from '../src/range-edit'
import { type Asset, type AudioClip, type Song, RATE } from '../src/model'
import { Renderer } from '../src/engine/render'
import { visibleClip } from '../src/folders'
import { caretFrame, gridFrame, timelineGrid } from '../src/timeline-grid'
import { TempoMap, MeterMap } from '../src/engine/time'
const asset = (frames = 200000, rate = 48000): Asset => ({
  id: 'fixture',
  name: 'Dry.wav',
  rate,
  frames,
  size: frames * 8 + 44,
  channels: 2,
  codec: 'wav',
})
const assets = { fixture: asset() }
const span = { start: 20000, end: 68000 }
function rows(...names: string[]) {
  const s = testSong()
  for (const key of names) {
    const t = testTrack(key)
    t.clips = [{ ...testClip('fixture', 120000), id: 'clip-' + key }]
    s.tracks.push(t)
  }
  return s
}
const regions = (s: Song) =>
  s.tracks.map((t) =>
    t.clips
      .filter(visibleClip)
      .map((c) => [c.start, c.start + c.length])
      .sort((x, y) => x[0] - y[0]),
  )
test('a title drag takes overlapping whole clips only from the selected rows and keeps its anchor first', () => {
  const s = rows('lead', 'drums', 'outside')
  const [lead, drums, outside] = s.tracks
  const anchor = drums.clips[0]
  anchor.start = span.start + 400
  const first = lead.clips[0]
  const left = { ...first, id: 'left', length: span.start }
  const right = { ...first, id: 'right', start: span.end }
  lead.clips.push(left, right, { ...first, id: 'inside', start: 24200, length: 2400 })
  const region = { range: span, tracks: [lead.id, drums.id] }
  a.deepEqual(rangeDragIds(s, region, anchor), [anchor.id, first.id, 'inside'])
  a.deepEqual(rangeDragIds(s, region, first), [first.id, 'inside', anchor.id])
  a.equal(rangeDragIds(s, region, outside.clips[0]), undefined)
  a.equal(rangeDragIds(s, region, left), undefined)
  a.equal(rangeDragIds(s, region, right), undefined)
  a.deepEqual(rangeDragIds(s, { range: span }, anchor), [anchor.id, first.id, 'inside', outside.clips[0].id])
})
test('range delete and paste leave time, markers, envelopes, locked, frozen, collapsed and hidden rows untouched', () => {
  const s = rows('voice', 'hidden', 'locked', 'folder', 'muted', 'frozen')
  s.tracks[1].hidden = true
  s.tracks[2].locked = true
  s.tracks[3].folder = 'References/Sub'
  s.collapsedFolders = ['References']
  s.tracks[4].clips[0].muted = true
  s.tracks[5].frozen = { kind: 'audio', clips: [], effects: [], automation: [] }
  s.tracks[0].automation = [{ param: 'pan', points: [{ frame: 32341, value: 0.5, curve: 0 }] }]
  s.markers = [{ id: 'keep', frame: 44000, name: 'Cue' }]
  const data = copyRange(s, { range: span }, assets)
  a.deepEqual(rangeDragIds(s, { range: span }, s.tracks[0].clips[0]), ['clip-voice', 'clip-muted'])
  for (const i of [1, 2, 3, 5]) a.equal(rangeDragIds(s, { range: span }, s.tracks[i].clips[0]), undefined)
  a.deepEqual(
    data.parts.map((p) => p.trackId),
    ['voice', 'muted'],
  )
  const w = update(s, (d) => a.equal(eraseRange(d, { range: span }, assets), 2))
  for (const i of [1, 2, 3, 5]) a.equal(w.tracks[i], s.tracks[i])
  a.equal(w.tracks[0].automation, s.tracks[0].automation)
  a.equal(w.markers, s.markers)
  a.equal(w.loop, s.loop)
  a.equal(w.tempo, s.tempo)
  a.equal(
    w.tracks[4].clips.every((c) => c.muted),
    true,
  )
  const restored = update(w, (d) => pasteParts(d, data, assets, span.start))
  for (const i of [0, 4])
    a.deepEqual(regions(restored)[i], [
      [0, 20000],
      [20000, 68000],
      [68000, 120000],
    ])
  a.equal(s.tracks[0].clips.length, 1)
})
test('half-open overlaps keep exact fragments, envelope continuity, source offsets, fades, reversed warp, and stretch references', () => {
  for (const reverse of [false, true]) {
    const { song, clip, track, sources } = testSession(132300, 44100)
    const media = { fixture: asset(132300, 44100) }
    clip.start = 377
    clip.reverse = reverse
    clip.warp = [
      { frame: 0, source: 0 },
      { frame: 60000, source: 59000.25 },
      { frame: clip.length, source: 132300 },
    ]
    clip.fadeIn = 37562
    clip.fadeOut = 100015
    clip.hits = [524, 40442, 75761]
    clip.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -8, curve: 0.5 },
          { frame: clip.length, value: 0, curve: 0 },
        ],
      },
    ]
    clip.stretchSource = {
      assetId: 'raw',
      rendered: clip.assetId,
      renderedLength: clip.length,
      length: clip.length / 2,
      speed: 1,
      offset: 0,
    }
    const region = { range: { start: 23031, end: 71175 }, tracks: [track.id] }
    const data = copyRange(song, region, media)
    const w = update(song, (s) => eraseRange(s, region, media))
    const pair = w.tracks[0].clips as AudioClip[]
    a.equal(pair.length, 2)
    a.equal(new Set(pair.map((c) => c.id)).size, 2)
    a.equal(pair[0].id, clip.id)
    for (const c of [...pair, data.parts[0].clip as AudioClip]) {
      a.deepEqual(c.stretchSource, clip.stretchSource)
      for (const i of [0, Math.floor(c.length * 0.47), c.length - 1])
        a.ok(Math.abs(sourceFrame(c, 44100, i) - sourceFrame(clip, 44100, c.start + i - clip.start)) < 1e-7)
    }
    const restored = update(w, (s) => pasteParts(s, data, media, region.range.start))
    function print(s: Song) {
      const left = new Float32Array(150000),
        right = left.slice()
      new Renderer(s, sources).render(left, right)
      return left
    }
    const src = print(song),
      clean = print(w),
      full = print(restored)
    let delta = 0
    for (let i = 0; i < clean.length; i++) {
      const shouldBe = i >= region.range.start && i < region.range.end ? 0 : src[i]
      delta = Math.max(delta, Math.abs(shouldBe - clean[i]), Math.abs(src[i] - full[i]))
    }
    a.ok(delta < 1e-5, 'largest error ' + delta)
  }
})
test('range cuts handle overlaps and fully covered material without touching either neighbor at a shared boundary', () => {
  const s = rows('pieces'),
    t = s.tracks[0]
  const clip = (id: string, from: number, to: number) => ({ ...testClip('fixture', to - from, from), id })
  t.clips = [
    clip('before', 0, 20000),
    clip('start', 10000, 27000),
    clip('inside', 26000, 30123),
    clip('across', 5000, 92000),
    clip('end', 53000, 81000),
    clip('after', 68000, 79000),
  ]
  const buffer = copyRange(s, { range: span }, assets)
  a.deepEqual(
    buffer.parts.map((p) => p.clip.length),
    [7000, 4123, 48000, 15000],
  )
  const w = update(s, (d) => eraseRange(d, { range: span }, assets))
  a.equal(w.tracks[0].clips[0], t.clips[0])
  a.equal(w.tracks[0].clips.at(-1), t.clips.at(-1))
  a.deepEqual(regions(w)[0], [
    [0, 20000],
    [5000, 20000],
    [10000, 20000],
    [68000, 92000],
    [68000, 81000],
    [68000, 79000],
  ])
  a.equal(
    update(w, (d) => eraseRange(d, { range: span }, assets)),
    w,
  )
})
test('range copy retains leading silence and row spacing, and validates all destinations before any overwrite', () => {
  const s = rows('a', 'b', 'c', 'd', 'e', 'f')
  s.tracks[0].clips[0].start = 24000
  s.tracks[1].clips = []
  s.tracks[2].clips[0].start = 41000
  const data = copyRange(s, { range: span, tracks: ['a', 'b', 'c'] }, assets)
  const w = update(s, (d) => pasteParts(d, data, assets, 5000, undefined, 'd'))
  a.deepEqual(regions(w).slice(3), [
    [
      [0, 120000],
      [9000, 53000],
    ],
    [[0, 120000]],
    [
      [0, 120000],
      [26000, 53000],
    ],
  ])
  a.throws(
    () => update(s, (d) => pasteParts(d, data, assets, 0, { range: span, tracks: ['d', 'e'] })),
    /enough/,
  )
  const target = { range: { start: 74000, end: 104000 }, tracks: ['d', 'e', 'f'] }
  const dest = update(s, (d) => pasteParts(d, data, assets, 0, target))
  a.deepEqual(regions(dest)[3], [
    [0, 74000],
    [78000, 104000],
    [104000, 120000],
  ])
  a.equal(dest.tracks[4], s.tracks[4])
  a.deepEqual(regions(dest)[5], [
    [0, 74000],
    [95000, 104000],
    [104000, 120000],
  ])
  const locked = update(s, (d) => {
    d.tracks[5].locked = true
  })
  a.throws(() => update(locked, (d) => pasteParts(d, data, assets, 0, target)), /unlocked/)
  a.deepEqual(regions(locked), regions(s))
})
test('redirecting a clipboard preserves silent and locked rows and follows the visual order of selected titles', () => {
  const s = rows('a', 'b', 'c', 'd', 'e', 'f')
  s.tracks[1].locked = true
  const target = { range: span, tracks: ['d', 'e', 'f'] }
  const source = { range: span, tracks: ['a', 'b', 'c'] }
  for (const leading of [false, true]) {
    const song = leading
      ? update(s, (d) => {
          d.tracks[0].clips = []
        })
      : s
    const data = copyRange(song, source, assets)
    a.deepEqual(data.rows, source.tracks)
    const result = update(song, (d) => pasteParts(d, data, assets, 0, target))
    a.equal(result.tracks[3].clips.length, leading ? 1 : 3)
    a.equal(result.tracks[4], s.tracks[4])
    a.equal(result.tracks[5].clips.length, 3)
    a.throws(() => update(s, (d) => pasteParts(d, data, assets, 0, undefined, 'unknown')), /track/)
  }
  const buffer = copyWhole(s, ['clip-d', 'clip-c'])
  a.deepEqual(buffer.rows, ['c', 'd'])
})
test('timeline operations retain the dry pass of a comp and ignore hidden alternatives', () => {
  const s = rows('loop'),
    t = s.tracks[0]
  const active = { ...t.clips[0], take: { group: 'takes', index: 1, rating: 3 } }
  const hidden = { ...t.clips[0], id: 'hidden', take: { group: 'takes', index: 2, rating: 4 }, muted: true }
  t.clips = [active, hidden]
  const data = copyRange(s, { range: span }, assets)
  a.equal(data.parts.length, 1)
  const w = update(s, (d) => eraseRange(d, { range: span }, assets))
  const copies = w.tracks[0].clips as AudioClip[]
  a.equal(
    copies.find((c) => c.id === hidden.id),
    hidden,
  )
  const original = copies.find((c) => c.take?.index === 1)!
  a.ok(original.muted)
  a.equal(original.length, active.length)
  a.deepEqual(
    copies.filter(visibleClip).map((c) => c.take?.pass),
    [1, 1],
  )
  a.deepEqual(regions(w), [
    [
      [0, 20000],
      [68000, 120000],
    ],
  ])
})
test('MIDI range slices keep note boundaries, can be pasted into a hole, and cannot overwrite audio', () => {
  const s = rows('audio')
  const t = testTrack('keys', 'instrument')
  const part = midiClip(s, 0, 'Notes', 1)
  part.notes = [{ id: 'one', pitch: 63, velocity: 80, tick: 480, duration: 2400 }]
  t.clips.push(part)
  s.tracks.push(t)
  const r = { range: { start: 24000, end: 48000 }, tracks: ['keys'] }
  const data = copyRange(s, r, assets)
  const q = data.parts[0].clip
  a.ok(q.kind === 'midi')
  a.equal(q.startTick, 960)
  a.equal(q.lengthTicks, 960)
  a.equal(q.notes[0].tick, 0)
  a.equal(q.notes[0].duration, 960)
  const w = update(s, (d) => eraseRange(d, r, assets))
  const v = update(w, (d) => pasteParts(d, data, assets, 24000))
  a.deepEqual(regions(v)[1], [
    [0, 24000],
    [24000, 48000],
    [48000, 96000],
  ])
  a.equal(new Set(v.tracks[1].clips.map((c) => c.id)).size, 3)
  a.throws(
    () => update(s, (d) => pasteParts(d, data, assets, 0, { ...r, tracks: ['audio'] })),
    /audio tracks/,
  )
  const copy = copyWhole(s, [part.id])
  a.equal(copy.parts[0].clip, part)
})
test('caret snaps at painted pixels but never jumps across a coarse overview or steals 2.010 s', () => {
  const s = head(newProject()).song,
    map = new TempoMap(s.tempo),
    meter = new MeterMap(s.meters)
  for (const pps of [0.25, 1, 5, 13, 62, 93, 137, 395, 745, 1150]) {
    const grid = timelineGrid(map, meter, 17393, pps)
    for (let k = 1; k < 14; k++) {
      const line = gridFrame(map, meter, grid, 17393 + (k * RATE * 50) / pps)
      const raw = 17393 + (Math.round(((line - 17393) * pps) / RATE) * RATE) / pps
      a.equal(caretFrame(raw, gridFrame(map, meter, grid, raw), pps), line)
    }
    const raw = 17393 + (131 * RATE) / pps
    const actual = caretFrame(raw, gridFrame(map, meter, grid, raw), pps)
    a.ok((Math.abs(actual - raw) * pps) / RATE <= Math.max(0.52, pps * 0.009))
  }
  a.equal(caretFrame(96480, 96960, 640), 96480)
  a.equal(caretFrame(96480, 96500, 640), 96500)
})
