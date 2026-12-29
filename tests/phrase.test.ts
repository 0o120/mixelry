import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newProject, newTrack, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { RATE } from '../src/model'
import { parseEvent } from '../src/controller'
import { PhraseHistory, type Input, type Clock } from '../src/phrase/history'
import { performanceTake, preparePhrase, phrasePlans } from '../src/phrase/prepare'
import { validateProject } from '../src/storage/validate'
import { readMidi, writeMidi } from '../src/smf'

function session() {
  const song = songTemplate('Probe')
  const first = newTrack('instrument', 'One'),
    second = newTrack('instrument', 'Two')
  song.tracks = [first, second]
  return { song, first, second }
}
function stamp(at: number, frame = 96000, pass = 0, playing = false): Clock {
  return { at, frame, pass, playing }
}
function add(h: PhraseHistory, track: string, clock: Clock, bytes: number[], source: Input = 'device') {
  const e = parseEvent(bytes)
  if (!e) throw Error('Bad fixture')
  h.add(track, source, e, clock)
}
const take = (h: PhraseHistory, c: Clock) => performanceTake(h.snapshot(c)!)!
const positions = (rate: TempoMap, startTick: number) => (tick: number) => rate.tickToFrame(startTick + tick)

test('Stopped recovery preserves pedal, repeated-key FIFO order, pressure, bend and release velocities without mutating the source', async () => {
  const { song, first } = session()
  song.tempo = [
    { tick: 0, bpm: 76, ramp: true, endBpm: 172 },
    { tick: 7200, bpm: 92 },
  ]
  const before = structuredClone(song)
  const h = new PhraseHistory()
  const events = [
    [0, 0xb3, 64, 127],
    [25, 0x93, 42, 73],
    [70, 0xa3, 42, 17],
    [90, 0x93, 42, 101],
    [110, 0xe3, 0, 82],
    [140, 0xd3, 115],
    [150, 0xb3, 74, 57],
    [180, 0x83, 42, 51],
    [255, 0x83, 42, 68],
    [500, 0xb3, 64, 0],
  ]
  for (const [at, ...bytes] of events) add(h, first.id, stamp(at), bytes)
  const view = preparePhrase(take(h, stamp(1100)), song, 0, 'original', 0)
  assert.equal(view.notes, 2)
  assert.equal(view.start, 96000)
  assert.equal(view.end - view.start, (500 - 25) * 48)
  const clip = view.parts[0].clip
  const at = positions(new TempoMap(song.tempo), clip.startTick)
  assert.deepEqual(
    clip.notes.map((n) => [
      n.pitch,
      n.channel,
      n.velocity,
      n.releaseVelocity,
      at(n.tick),
      at(n.tick + n.duration),
    ]),
    [
      [42, 3, 73, 51, 96000, 96000 + 155 * 48],
      [42, 3, 101, 68, 96000 + 65 * 48, 96000 + 230 * 48],
    ],
  )
  assert.deepEqual(
    clip.controllers.map((e) => [e.cc, e.value]),
    [
      [64, 127],
      [170, 17],
      [-1, 2304],
      [-3, 115],
      [74, 57],
      [64, 0],
    ],
  )
  assert.equal(at(clip.controllers.at(-1)!.tick), view.end)
  const { mix, solo } = phrasePlans(song, view, false)
  assert.deepEqual(song, before)
  assert.equal(mix.tempo, song.tempo)
  assert.equal(solo.tracks[0].clips[0], clip)
  validateProject(newProject(mix))
  const smf = readMidi(new Uint8Array(await writeMidi(mix).arrayBuffer()))
  const printed = smf.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])))
  assert.deepEqual(
    printed.map((n) => [n.pitch, n.velocity, n.releaseVelocity]),
    [
      [42, 73, 51],
      [42, 101, 68],
    ],
  )
})

test('Playing wraps use exact input frames including silent traversals, preserving full holds and controller positions', () => {
  const { song, first } = session()
  song.tempo = [
    { tick: 0, bpm: 103, ramp: true, endBpm: 206 },
    { tick: 4400, bpm: 98 },
  ]
  song.loopEnabled = true
  song.loop = { start: 12000, end: 24000 }
  const h = new PhraseHistory()
  const clock = (f: number, pass: number) => ({
    ...stamp((f + pass * 12000) / 48, f, pass, true),
    loop: song.loop,
  })
  add(h, first.id, clock(21363, 8), [0x92, 75, 105])
  add(h, first.id, clock(12347, 9), [0xb2, 64, 127])
  add(h, first.id, clock(15619, 11), [0x82, 75, 92])
  add(h, first.id, clock(16492, 11), [0xb2, 64, 0])
  h.boundary(clock(21679, 11))
  const result = preparePhrase(take(h, stamp(7000, 0)), song, 0, 'original', 0)
  assert.equal(result.wraps, 3)
  assert.equal(result.start, 21363)
  assert.equal(result.end, 16492 + 36000)
  const c = result.parts[0].clip
  const at = positions(new TempoMap(song.tempo), c.startTick)
  assert.equal(at(c.notes[0].duration), 15619 + 36000)
  assert.equal(c.notes[0].releaseVelocity, 92)
  assert.deepEqual(
    c.controllers.map((e) => at(e.tick)),
    [12347 + 12000, 16492 + 36000],
  )
  assert.equal(song.loopEnabled, true)
})

test('Repeated pitches from typing, touch and multiple tracks release their own attacks independently', () => {
  const { song, first, second } = session()
  const h = new PhraseHistory()
  add(h, first.id, stamp(0), [0x90, 37, 77], 'touch')
  add(h, second.id, stamp(30), [0x90, 37, 99], 'device')
  add(h, first.id, stamp(100), [0x90, 37, 35], 'typing')
  add(h, first.id, stamp(180), [0x80, 37, 32], 'typing')
  add(h, first.id, stamp(210), [0x80, 37, 66], 'touch')
  add(h, second.id, stamp(230), [0x80, 37, 78], 'device')
  const result = preparePhrase(take(h, stamp(300)), song, 0, 'cursor', 43000)
  assert.deepEqual(
    result.parts.map((p) => p.track),
    [first.id, second.id],
  )
  assert.deepEqual(
    result.parts[0].clip.notes.map((n) => [n.velocity, n.releaseVelocity]),
    [
      [77, 66],
      [35, 32],
    ],
  )
  assert.equal(result.parts[1].clip.notes[0].releaseVelocity, 78)
  assert.deepEqual(result.sources, ['touch', 'device', 'typing'])
  const p = phrasePlans(song, result, true)
  assert.equal(p.mix.tracks.length, 4)
  assert.equal(p.targets[0].clips[0].start, 43000)
  assert.notEqual(p.targets[0].id, first.id)
  assert.equal(song.tracks.length, 2)
  validateProject(newProject(p.mix))
})

test('A trailing bar crops a sustained attack, chases expression, keeps the release and excludes older phrases', () => {
  const { song, first } = session()
  const h = new PhraseHistory()
  add(h, first.id, stamp(0), [0x91, 90, 50])
  add(h, first.id, stamp(125), [0x81, 90, 18])
  add(h, first.id, stamp(2600), [0xb1, 11, 77])
  add(h, first.id, stamp(2770), [0xb1, 64, 127])
  add(h, first.id, stamp(2800), [0x91, 32, 91])
  add(h, first.id, stamp(2900), [0x81, 32, 23])
  add(h, first.id, stamp(5240), [0x91, 99, 75])
  add(h, first.id, stamp(5530), [0x81, 99, 77])
  add(h, first.id, stamp(5600), [0xb1, 64, 0])
  const view = take(h, stamp(12000))
  const phrase = preparePhrase(view, song, 0, 'original', 0)
  assert.equal(phrase.notes, 2)
  const bar = preparePhrase(view, song, 1, 'original', 0)
  assert.equal(bar.end - bar.start, 2 * RATE)
  const c = bar.parts[0].clip
  assert.deepEqual(
    c.notes.map((n) => n.pitch),
    [32, 99],
  )
  assert.equal(c.notes[0].tick, 0)
  assert.ok(c.notes[0].duration > 0)
  assert.deepEqual(
    c.controllers.map((e) => [e.tick, e.cc, e.value]),
    [
      [0, 11, 77],
      [0, 64, 127],
      [3840, 64, 0],
    ],
  )
  assert.equal(preparePhrase(view, song, 4, 'original', 0).notes, 3)
})

test('Seek, panic and transport changes seal held keys safely and do not conflate separate timelines', () => {
  const { first, song } = session()
  const h = new PhraseHistory()
  add(h, first.id, stamp(0), [0x90, 38, 84])
  add(h, first.id, stamp(60), [0xb0, 64, 127])
  h.boundary(stamp(310))
  add(h, first.id, stamp(350, 0), [0x80, 38, 14])
  const view = preparePhrase(take(h, stamp(510, 0)), song, 0, 'original', 0)
  assert.equal(view.end - view.start, 310 * 48)
  assert.equal(view.closed, 1)
  assert.equal(view.released, 1)
  assert.deepEqual(
    view.parts[0].clip.controllers.map((e) => e.value),
    [127, 0],
  )
  add(h, first.id, stamp(860, 7000, 0, true), [0x90, 65, 84])
  add(h, first.id, stamp(940, 10840, 0, true), [0xb0, 123, 0])
  const playing = preparePhrase(take(h, stamp(1100, 18520, 0, true)), song, 4, 'original', 0)
  assert.equal(playing.notes, 1)
  assert.equal(playing.closed, 0)
  assert.equal(playing.start, 7000)
  assert.equal(playing.end, 10840)
  add(h, first.id, stamp(1150, 183000, 0, true), [0x90, 90, 72])
  const jumped = preparePhrase(take(h, stamp(1200, 185400, 0, true)), song, 4, 'original', 0)
  assert.equal(jumped.notes, 1)
  assert.equal(jumped.start, 183000)
})

test('Age and count limits never mispair an evicted owner, clear drops events, and the ring retains no port metadata', () => {
  const { song, first } = session()
  const h = new PhraseHistory(3, 1000)
  h.add(
    first.id,
    'device',
    Object.assign(parseEvent([0x90, 54, 95])!, { port: 'private device', identity: 'personal' }),
    stamp(0),
  )
  assert.ok(!JSON.stringify(h.snapshot(stamp(1))).includes('private'))
  add(h, first.id, stamp(100), [0x90, 54, 105])
  add(h, first.id, stamp(130), [0x80, 54, 37])
  add(h, first.id, stamp(170), [0x80, 54, 67])
  assert.equal(h.size, 3)
  const snapshot = h.snapshot(stamp(210))!
  const d = preparePhrase(performanceTake(snapshot)!, song, 0, 'original', 0)
  assert.equal(d.truncated, true)
  assert.equal(d.notes, 1)
  assert.equal(d.parts[0].clip.notes[0].releaseVelocity, 67)
  h.expire(1120)
  assert.equal(h.available, false)
  assert.equal(h.snapshot(stamp(1170)), undefined)
  h.clear()
  assert.equal(h.size, 0)
  assert.equal(h.expires, undefined)
})
