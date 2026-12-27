import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { loopCopies } from '../src/arrange'
import { applyLoop, planLoop, singleLoopEnd } from '../src/edge-loops'
import { audioClip, midiClip, newTrack, songTemplate, update } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import type { Asset } from '../src/model'
test('loops at ramped tempos use one musical origin, stable clip identities, unchanged velocity and no gaps', () => {
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 103, ramp: true },
    { tick: 4000000, bpm: 198 },
  ]
  const time = new TempoMap(song.tempo)
  const track = newTrack('instrument', 'Lanes')
  const c = midiClip(song, 1, 'fractional', 1)
  c.notes = [{ id: 'local1', pitch: 60, tick: 12.15, duration: 132, velocity: 47, releaseVelocity: 77 }]
  track.clips = [c]
  song.tracks = [track]
  a.equal(singleLoopEnd(c, time), time.tickToFrame(c.startTick + 2 * c.lengthTicks))
  const end = time.tickToFrame(c.startTick + 1000.5 * c.lengthTicks)
  const plan = planLoop(c, track.id, end, time, {})
  const edited = update(song, (s) => applyLoop(s, plan, time, {}))
  const list = edited.tracks[0].clips
  a.equal(list.length, 1001)
  a.equal(new Set(list.map((c) => c.id)).size, 1001)
  a.deepEqual(
    list.slice(1).map((c) => c.id),
    plan.keys,
  )
  a.equal(list.at(-1)!.group, undefined)
  for (let i = 1; i < list.length; i++) {
    const k = list[i]
    a.ok(k.kind === 'midi')
    a.equal(k.start, list[i - 1].start + list[i - 1].length)
    a.equal(k.start, time.tickToFrame(c.startTick + i * c.lengthTicks))
    a.ok(k.notes[0].tick > 12 && k.notes[0].tick < 13)
    a.equal(k.notes[0].releaseVelocity, 77)
    if (i < list.length - 1) a.equal(k.group, plan.link)
  }
  a.equal(list.at(-1)!.start + list.at(-1)!.length, end)
  const byRange = update(song, (d) => loopCopies(d, track.id, c.id, end, {}, false))
  a.deepEqual(
    byRange.tracks[0].clips.map((n) => [n.start, n.length]),
    list.map((n) => [n.start, n.length]),
  )
  a.ok(byRange.tracks[0].clips.every((n) => !n.group))
  a.equal(c.group, undefined)
  a.equal(track.clips.length, 1)
})
test('a repeated reversed mapped waveform retains native slices and rejects a newly locked destination', () => {
  const s = songTemplate(),
    t = newTrack('audio', 'loops')
  const file: Asset = {
    id: 'sha',
    name: 'file',
    size: 10000,
    codec: 'WAV float',
    rate: 48000,
    frames: 2000,
    channels: 4,
  }
  const c = audioClip(file, 1490)
  c.reverse = true
  c.channel = 2
  c.channelRight = 3
  c.fadeIn = 100
  t.clips = [c]
  s.tracks = [t]
  const map = new TempoMap(s.tempo)
  const loop = planLoop(c, t.id, 6060, map, { sha: file })
  const partial = loop.copies.at(-1)!
  a.ok(partial.kind === 'audio')
  a.equal(partial.offset, 1430)
  a.equal(partial.length, 570)
  a.equal(partial.channelRight, 3)
  a.equal(loop.copies[0].fadeIn, 100)
  a.throws(
    () =>
      update(s, (d) => {
        d.tracks[0].locked = true
        applyLoop(d, loop, map, { sha: file })
      }),
    /source changed/,
  )
  a.equal(t.clips.length, 1)
})
