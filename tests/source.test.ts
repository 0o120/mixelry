import { test } from 'node:test'
import { strict as a } from 'node:assert'
import type { Asset, AudioClip } from '../src/model'
import { audioClip, newTrack, songTemplate, newProject, update, reverseClip, sliceClip } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { nativeChannel, setChannels, stereoClip } from '../src/channels'
import {
  broadcastPlan,
  broadcastFrame,
  channelLayout,
  clipMarkers,
  mergeMarkers,
  fanOut,
  spotBroadcast,
} from '../src/source'
import { validateProject } from '../src/storage/validate'

function material() {
  const source: Asset = {
    id: 'c'.repeat(64),
    rate: 44100,
    frames: 88200,
    name: 'Field.wav',
    size: 1300000,
    channels: 6,
    codec: 'wav',
    metadata: {
      timeReference: '441000',
      channelMask: '0x3f',
      cues: JSON.stringify([
        { frame: 0, name: 'Head' },
        { frame: 22050, end: 44100, name: 'Region' },
        { frame: 66150, name: 'Click' },
      ]),
    },
  }
  const s = songTemplate(),
    t = newTrack('audio', 'Layer'),
    c = audioClip(source, 2400)
  s.tracks.push(t)
  t.clips.push(c)
  return { s, t, c, source }
}
test('channel mask, explicit mono and arbitrary stereo pairs keep native channels through extraction and restore', () => {
  const { s, c, source } = material()
  a.deepEqual(channelLayout(source), [
    '1 · Front left',
    '2 · Front right',
    '3 · Center',
    '4 · LFE',
    '5 · Back left',
    '6 · Back right',
  ])
  a.deepEqual(channelLayout({ ...source, metadata: { channelMask: '0x3' } }), ['1', '2', '3', '4', '5', '6'])
  setChannels(c, 6, 4, 1)
  a.equal(nativeChannel(c, 1, 6), 1)
  a.equal(nativeChannel(c, 0, 6), 4)
  a.ok(stereoClip(c, 6))
  a.throws(() => setChannels(c, 6, 4, 4), /different/)
  a.throws(() => setChannels(c, 6, 4, 6), /unavailable/)
  const next = update(s, (d) => {
    a.equal(fanOut(d, c.id, source), 6)
  })
  const sources = { [source.id]: source }
  validateProject({ ...newProject(next), assets: sources })
  for (let n = 1; n <= 6; n++) {
    const t = next.tracks[n],
      clip = t.clips[0] as AudioClip
    a.ok(t.muted)
    a.equal(clip.channel, n - 1)
    a.equal(nativeChannel(clip, 0, 6), nativeChannel(clip, 1, 6))
    a.ok(!stereoClip(clip, 6))
    a.equal(clip.start, c.start)
    a.equal(clip.assetId, source.id)
  }
  const broken = structuredClone(next)
  ;(broken.tracks[0].clips[0] as AudioClip).channelRight = 6
  a.throws(() => validateProject({ ...newProject(broken), assets: sources }), /audio mapping/)
  a.equal(s.tracks.length, 1)
})
test('embedded marker points and half-open regions follow fractional trims, reverse and non-linear warp', () => {
  const { s, c, source } = material()
  const visible = sliceClip(c, { start: 38400, end: 98400 }, new TempoMap(s.tempo), {
    [source.id]: source,
  }) as AudioClip
  const simple = (clip: AudioClip) => clipMarkers(clip, source).map((m) => [m.name, m.frame, m.end])
  a.deepEqual(simple(visible), [
    ['Region', 38400, 50400],
    ['Click', 74400, undefined],
  ])
  reverseClip(visible)
  a.deepEqual(simple(visible), [
    ['Click', 62399, undefined],
    ['Region', 86400, 98400],
  ])
  c.warp = [
    { frame: 0, source: 0 },
    { frame: 30000, source: 22050 },
    { frame: 96000, source: 88200 },
  ]
  a.deepEqual(simple(c), [
    ['Head', 2400, undefined],
    ['Region', 32400, 54400],
    ['Click', 76400, undefined],
  ])
  a.equal(mergeMarkers(s, clipMarkers(c, source)), 3)
  a.equal(mergeMarkers(s, clipMarkers(c, source)), 0)
})
test('BWF batch spot uses native source offsets and a single relative rounding boundary at mixed rates', () => {
  const { s, t, c, source } = material()
  const second = { ...source, id: 'f'.repeat(64), metadata: { timeReference: '504000' }, rate: 48000 }
  const d = audioClip(second)
  t.clips.push(d)
  c.offset = 1102.5
  c.length -= 1200
  const assets = { [source.id]: source, [second.id]: second }
  a.equal(broadcastFrame(c, source), 481200)
  const relative = broadcastPlan(s, [d.id, c.id], assets, 111)
  a.deepEqual(
    relative.map((v) => v.frame),
    [22911, 111],
  )
  const absolute = broadcastPlan(s, [c.id, d.id], assets)
  const changed = update(s, (draft) => spotBroadcast(draft, absolute))
  a.deepEqual(
    changed.tracks[0].clips.map((v) => v.start),
    [481200, 504000],
  )
  a.equal(c.start, 2400)
  a.equal(broadcastFrame({ ...c, reverse: true }, source), undefined)
  a.throws(
    () =>
      broadcastPlan(s, [c.id], {
        [source.id]: { ...source, metadata: { timeReference: '18446744073709551614' } },
      }),
    /BWF/,
  )
})
