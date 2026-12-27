import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { audioClip, midiClip, newTrack, songTemplate, update } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { printedClip, scaleAtEdge, stretchRoot } from '../src/stretch-edit'
import { clipTransfer } from '../src/clip-move'
import type { Asset, AudioClip } from '../src/model'

const asset: Asset = {
  id: 'ab'.repeat(32),
  name: 'mic.wav',
  frames: 480000,
  rate: 48000,
  channels: 2,
  codec: 'wav',
  size: 1920044,
}
const plain = new TempoMap([{ tick: 0, bpm: 120 }])
test('left edge uses one factor through frame zero and keeps each right edge fixed', () => {
  const a1 = { ...audioClip(asset), length: 48000, start: 96000 }
  const a2 = { ...audioClip(asset), length: 24000, start: 1200 }
  const r = scaleAtEdge([a1, a2], a1, 'start', 100, plain)
  a.equal(r.ratio, 1.05)
  a.equal(r.length, 50400)
  a.equal(r.clips.get(a2.id)!.start, 0)
  for (const c of [a1, a2]) {
    const x = r.clips.get(c.id)!
    a.equal(c.start + c.length, x.start + x.length)
    a.equal(x.length / c.length, r.ratio)
  }
  const right = scaleAtEdge([a1, a2], a1, 'end', 0, plain)
  a.equal(right.ratio, 1 / 16)
  a.equal(right.clips.get(a1.id)!.start, a1.start)
  a.equal(right.clips.get(a2.id)!.length, 1500)
})
test('warp, reverse, frame-local gains, fade ranges and transients scale with the edge, without modifying the input', () => {
  const c: AudioClip = {
    ...audioClip(asset, 4800),
    length: 12000,
    offset: 0.25,
    group: 'linked',
    reverse: true,
    channel: 1,
    warp: [
      { frame: 0, source: 0.25 },
      { frame: 4000, source: 6000 },
      { frame: 12000, source: 12000.25 },
    ],
    hits: [2, 1200, 11999],
    automation: [{ param: 'gainDb', points: [{ frame: 4200, value: -6, curve: 0.25 }] }],
    fadeIn: 1200,
    fadeOut: 2000,
    fadeRange: { inStart: 0.1, inEnd: 1, outStart: 1, outEnd: 0.5 },
  }
  const original = structuredClone(c)
  const newClip = scaleAtEdge([c], c, 'end', 22800, plain).clips.get(c.id) as AudioClip
  a.equal(newClip.length, 18000)
  a.equal(newClip.reverse, true)
  a.deepEqual(newClip.hits, [3, 1800, 17999])
  a.equal(newClip.automation![0].points[0].frame, 6300)
  a.equal(newClip.fadeIn, 1800)
  a.equal(newClip.fadeOut, 3000)
  a.deepEqual(newClip.fadeRange, c.fadeRange)
  a.equal(newClip.warp![1].frame, 6000)
  a.equal(newClip.group, undefined)
  const printed = printedClip(newClip, c, 'de'.repeat(32))
  a.equal(printed.channel, 1)
  const root = stretchRoot(printed)
  a.equal(root.assetId, c.assetId)
  a.equal(root.offset, c.offset)
  a.deepEqual(root.warp, c.warp)
  const trimmed = { ...printed, length: 11000 }
  a.equal(stretchRoot(trimmed), trimmed)
  const slipped = { ...printed, offset: 0.125 }
  a.equal(stretchRoot(slipped), slipped)
  a.deepEqual(c, original)
})
test('audio and MIDI alignment follows elapsed time through tempo ramps including note-offs, alternate patterns and controllers', () => {
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 168, ramp: true },
    { tick: 3050, bpm: 74, ramp: true },
    { tick: 8750, bpm: 180 },
  ]
  const map = new TempoMap(song.tempo)
  const c = midiClip(song, 6123, 'Test')
  c.notes = [
    {
      id: 'n',
      tick: 900,
      duration: 4000,
      pitch: 63,
      velocity: 78,
      releaseVelocity: 24,
      probability: 0.76,
      channel: 12,
    },
  ]
  c.controllers = [
    { tick: 900, channel: 12, cc: 66, value: 91 },
    { tick: 3050, channel: 12, cc: 69, value: 34 },
  ]
  c.variations = [
    { name: 'alternate', notes: [{ ...c.notes[0], id: 'y', tick: 2000 }], controllers: [c.controllers[1]] },
  ]
  const audio = { ...audioClip(asset, c.start), length: c.length }
  const input = structuredClone(c)
  for (const side of ['start', 'end'] as const) {
    const edge =
      side === 'start' ? c.start + Math.round(c.length * 0.37) : c.start + Math.round(c.length * 1.4)
    const result = scaleAtEdge([audio, c], audio, side, edge, map)
    const midi = result.clips.get(c.id)!,
      ref = result.clips.get(audio.id)!
    a.equal(midi.start, ref.start)
    a.equal(midi.length, ref.length)
    a.ok(midi.kind === 'midi')
    a.equal(map.tickToFrame(midi.startTick), midi.start)
    a.equal(map.tickToFrame(midi.startTick + midi.lengthTicks), midi.start + midi.length)
    const nearly = (old: number, revised: number) => {
      const before = map.exactFrame(c.startTick + old) - c.start
      const now = map.exactFrame(midi.startTick + revised) - midi.start
      a.ok(Math.abs(now - before * result.ratio) < 1.5)
    }
    const note = midi.notes[0]
    nearly(900, note.tick)
    nearly(4900, note.tick + note.duration)
    nearly(3050, midi.controllers[1].tick)
    nearly(2000, midi.variations![0].notes[0].tick)
    nearly(3050, midi.variations![0].controllers[0].tick)
    a.deepEqual({ ...note, tick: 900, duration: 4000 }, c.notes[0])
  }
  a.deepEqual(c, input)
})
test('multi-row transfer respects visible order and refuses partial crossing into a locked or incompatible track', () => {
  const s = songTemplate()
  s.tracks = ['first', 'hidden', 'second', 'third'].map((name) => newTrack('audio', name))
  const [first, hidden, second, third] = s.tracks
  hidden.hidden = true
  const clips = [audioClip(asset), audioClip(asset, 320)]
  first.clips = [clips[0]]
  second.clips = [clips[1]]
  const ids = clips.map((c) => c.id)
  const transfer = clipTransfer(s, ids, first.id, plain)
  a.equal(transfer.adjacent(1), second.id)
  const moved = update(s, (d) => {
    a.ok(transfer.transfer(d, 0, second.id))
  })
  a.equal(moved.tracks[0].clips.length, 0)
  a.deepEqual(moved.tracks[2].clips, [clips[0]])
  a.deepEqual(moved.tracks[3].clips, [clips[1]])
  for (const end of [{ ...third, locked: true }, newTrack('instrument', 'keys')]) {
    const song = { ...s, tracks: [first, hidden, second, end] }
    const copy = clipTransfer(song, ids, first.id, plain, true)
    const unchanged = update(song, (d) => {
      a.equal(copy.transfer(d, 25, second.id), false)
    })
    a.equal(unchanged, song)
  }
})
