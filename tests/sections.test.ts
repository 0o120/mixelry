import { strict as a } from 'node:assert'
import { test } from 'node:test'
import {
  audioClip,
  midiClip,
  newProject,
  newTrack,
  removeTrack,
  sliceClip,
  songTemplate,
  update,
} from '../src/domain'
import { envelopeSlice, placeEnvelope, rippleEnvelope } from '../src/envelope-edit'
import { placeSection, ripple } from '../src/arrange'
import { folderPath, folders, matchedClips, regions, toggleFolder, visibleTrack } from '../src/folders'
import { TempoMap } from '../src/engine/time'
import { Envelope } from '../src/engine/math'
import { defaultPicture } from '../src/media/video/types'
import { validateProject } from '../src/storage/validate'
import type { Asset, Point } from '../src/model'

const source: Asset = {
  id: 'a'.repeat(64),
  channels: 1,
  name: 'Spot.wav',
  size: 1440044,
  codec: 'wav',
  frames: 720000,
  rate: 48000,
}
const assets = { [source.id]: source }
const curves: Point[] = [
  { frame: 35, value: -27, curve: 0.63 },
  { frame: 31735, value: 5, curve: -0.81 },
  { frame: 71342, value: -43, curve: 0.23 },
  { frame: 324000, value: -8, curve: 0 },
]
function near(a1: number, a2: number, limit = 1e-9) {
  a.ok(Math.abs(a1 - a2) < limit, a1 + ' versus ' + a2)
}

test('repeated clip cuts preserve both power directions, nonzero offsets and tempo-synchronized phases', () => {
  const base = new Envelope(curves)
  let result = envelopeSlice(curves, 2201, 283000, -2201)
  result = envelopeSlice(result, 4511, 245167, -4511)
  result = envelopeSlice(result, 3108, 168100, -3108)
  const nested = new Envelope(result)
  for (let i = 0; i < 164900; i += 23) near(nested.at(i), base.at(i + 2201 + 4511 + 3108), 1e-8)
  const s = songTemplate(),
    map = new TempoMap([
      { tick: 0, bpm: 100, ramp: true },
      { tick: 18000, bpm: 167 },
    ])
  const c = audioClip(source, 24000)
  const lfo = { shape: 'sine' as const, phase: 0.3, depth: 4.2, periodTicks: 2311 }
  c.automation = [{ param: 'gainDb', points: curves, lfo }]
  const cut = sliceClip(c, { start: 41703, end: 245102 }, map, assets)
  const initial = new Envelope(curves, lfo, map, c.start),
    sub = new Envelope(cut.automation![0].points, cut.automation![0].lfo, map, cut.start)
  for (let i = 0; i < cut.length; i += 31) near(initial.at(i + cut.start - c.start), sub.at(i), 1e-7)
  const t = newTrack('audio', 'Test')
  t.clips.push(cut)
  s.tracks.push(t)
  validateProject({ ...newProject(s), assets })
})
test('section duplication, overlapping move and time edits retain interpolation outside the splice', () => {
  const range = { start: 8098, end: 45352 }
  const at = 126000,
    base = new Envelope(curves)
  const copy = new Envelope(placeEnvelope(curves, range, at, true))
  const move = new Envelope(placeEnvelope(curves, range, 26000, false))
  const insert = new Envelope(rippleEnvelope(curves, range, true))
  const remove = new Envelope(rippleEnvelope(curves, range, false))
  const width = range.end - range.start
  for (let f = 0; f < 337000; f += 13) {
    near(copy.at(f), base.at(f >= at && f < at + width ? f - at + range.start : f), 1e-8)
    near(
      move.at(f),
      base.at(
        f >= 26000 && f < 26000 + width
          ? f - 26000 + range.start
          : f >= range.start && f < 26000
            ? range.start - 1
            : f,
      ),
      1e-8,
    )
    if (f < range.start || f >= range.end) near(insert.at(f), base.at(f >= range.end ? f - width : f), 1e-8)
    near(remove.at(f), base.at(f >= range.start ? f + width : f), 1e-8)
  }
})
test('copying a ramp and its discontinuous boundary preserves frame positions, meters, keys and unaffected tracks', () => {
  const s = songTemplate()
  s.tempo = [
    { tick: 0, bpm: 120, ramp: true, endBpm: 75 },
    { tick: 5760, bpm: 94 },
    { tick: 7680, bpm: 152, ramp: true },
    { tick: 21120, bpm: 112 },
  ]
  s.keys = [
    { tick: 0, fifths: 0, minor: false },
    { tick: 4200, fifths: 3, minor: true },
    { tick: 6320, fifths: -2, minor: false },
  ]
  s.meters = [
    { tick: 0, beats: 4, unit: 4 },
    { tick: 3840, beats: 7, unit: 8 },
    { tick: 6720, beats: 4, unit: 4 },
  ]
  const map = new TempoMap(s.tempo)
  const t = newTrack('instrument', 'Selected'),
    other = newTrack('audio', 'Stationary')
  t.clips = [midiClip(s, 49000, 'Notes', 1)]
  other.clips = [audioClip(source, 256000)]
  s.tracks = [t, other]
  const range = { start: 30023, end: 238514 },
    at = 276755
  const copied = update(s, (d) => {
    placeSection(
      d,
      range,
      at,
      {
        duplicate: true,
        linked: false,
        tempo: true,
        signatures: true,
        automation: false,
        markers: false,
        tracks: [t.id],
      },
      assets,
    )
  })
  const next = new TempoMap(copied.tempo)
  a.equal(copied.tracks[1].clips[0].start, 256000)
  a.equal(copied.tracks[0].clips[1].start, 49000 + at - range.start)
  for (let f = 0; f < 700000; f += 19) {
    const from = f < at || f >= at + range.end - range.start ? f : f - at + range.start
    near(next.bpmAt(next.frameToTick(f)), map.bpmAt(map.frameToTick(from)), 1e-7)
  }
  a.ok(
    copied.meters.some(
      (m) =>
        m.beats === 7 && Math.abs(next.tickToFrame(m.tick) - (map.tickToFrame(3840) + at - range.start)) <= 1,
    ),
  )
  a.ok(
    copied.keys?.some(
      (m) => m.minor && Math.abs(next.tickToFrame(m.tick) - (map.tickToFrame(4200) + at - range.start)) <= 1,
    ),
  )
  validateProject({ ...newProject(copied), assets })
})
test('moving named nested ranges transports only eligible scopes, preserves parent names, picture keys and separate tracks', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'Input'),
    t2 = newTrack('audio', 'Other')
  t.folder = folderPath(' Band / Drum / Room ')
  t2.folder = 'Band/Keys'
  t.group = t2.group = 'Session'
  t.clips.push(audioClip(source))
  t2.clips.push(audioClip(source))
  s.tracks = [t, t2]
  s.markers = [
    { id: 'parent', name: 'Song', frame: 0, end: 500000 },
    { id: 'a', name: 'Pass', frame: 20000, end: 60000, trackIds: [t.id] },
    { id: 'b', name: 'Breath', frame: 30211, end: 36222, trackIds: [t.id] },
    { id: 'other', name: 'Keep', frame: 32000, end: 42000, trackIds: [t2.id] },
  ]
  s.picture = [
    {
      ...defaultPicture,
      id: 'txt',
      name: 'Heading',
      start: 23000,
      length: 31000,
      offset: 0,
      kind: 'title',
      text: 'Signal',
      size: 0.08,
      color: '#ffffff',
      keys: [{ ...defaultPicture, frame: 1000, zoom: 2 }],
    },
  ]
  a.deepEqual(folders(s), ['Band', 'Band/Drum', 'Band/Drum/Room', 'Band/Keys'])
  a.deepEqual(matchedClips(s, t, t.clips[0].id), [t.clips[0].id, t2.clips[0].id])
  a.equal(regions(s).find((row) => row.marker.id === 'b')?.parent, 'a')
  const moved = update(s, (d) => {
    placeSection(
      d,
      { start: 20000, end: 60000 },
      90000,
      {
        markers: true,
        automation: true,
        duplicate: false,
        linked: false,
        tempo: false,
        picture: true,
        tracks: [t.id],
      },
      assets,
    )
  })
  a.deepEqual(
    moved.markers.map((m) => [m.name, m.frame]),
    [
      ['Song', 0],
      ['Keep', 32000],
      ['Pass', 90000],
      ['Breath', 100211],
    ],
  )
  a.equal(moved.tracks[1], t2)
  a.equal(moved.picture?.[0].start, 93000)
  a.equal(moved.picture?.[0].keys?.[0].frame, 1000)
  a.equal(s.tracks[0].clips.length, 1)
  const folded = update(moved, (d) => {
    toggleFolder(d, 'Band/Drum')
    toggleFolder(d, 'Band')
    toggleFolder(d, 'Band')
  })
  a.equal(visibleTrack(folded, folded.tracks[0]), false)
  a.equal(visibleTrack(folded, folded.tracks[1]), true)
  const removed = update(folded, (d) => removeTrack(d, t.id))
  a.equal(removed.markers.find((m) => m.id === 'a')?.trackIds, undefined)
  validateProject({ ...newProject(removed), assets })
  const expanded = update(s, (d) => ripple(d, { start: 29000, end: 33000 }, true, assets))
  a.deepEqual(
    expanded.picture?.map((p) => [p.start, p.length]),
    [
      [23000, 6000],
      [33000, 25000],
    ],
  )
})

test('a moved tempo ramp owns its first sample and releases its exact far edge', () => {
  const s = songTemplate()
  s.tracks = [newTrack('audio', 'Boundary')]
  s.tempo = Array.from({ length: 32 }, (_, i) => ({
    tick: 1920 * i,
    bpm: 108 + 18 * Math.sin(0.88 * i),
    ramp: i % 4 !== 3 && i !== 31,
  }))
  const range = { start: 217339, end: 503557 },
    at = 1172123
  const old = new TempoMap(s.tempo)
  for (const duplicate of [false, true]) {
    const copy = update(s, (d) => {
      placeSection(
        d,
        range,
        at,
        { duplicate, linked: false, markers: false, automation: true, tempo: true, signatures: false },
        {},
      )
    })
    const moved = new TempoMap(copy.tempo)
    const end = at + range.end - range.start
    for (const frame of [at - 1, at, at + 1, at + 127, at + 128, end - 1, end, end + 1]) {
      const original = frame >= at && frame < end ? frame - at + range.start : frame
      a.ok(Math.abs(moved.bpmAt(moved.frameToTick(frame)) - old.bpmAt(old.frameToTick(original))) < 1e-9)
      a.equal(moved.tickToFrame(moved.frameToTick(frame)), frame)
    }
  }
})
test('inverse tempo lookup keeps genuinely fractional boundaries and does not anticipate a jump', () => {
  const tick = 48000.125 / 25
  const map = new TempoMap([
    { tick: 0, bpm: 120 },
    { tick, bpm: 60 },
  ])
  a.equal(map.bpmAt(map.frameToTick(48000)), 120)
  a.equal(map.bpmAt(map.frameToTick(48000.124)), 120)
  a.equal(map.bpmAt(map.frameToTick(48000.125)), 60)
  a.equal(map.bpmAt(map.frameToTick(48001)), 60)
})
