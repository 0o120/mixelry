import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { newTrack, songTemplate, update, audioClip } from '../src/domain'
import { AutomationWriter } from '../src/write'
import { targets } from '../src/automation'
import { Envelope } from '../src/engine/math'
import { validateWrite, type WriteMonitorEntry } from '../src/engine/write-monitor'
import type { Studio, Change } from '../src/studio'
import type { Song, Range } from '../src/model'

// Keep the browser's polling boundary separate from deterministic project
// time. Each test process owns the clock stub, no real timers or devices.
let tick: (() => void) | undefined
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    setInterval(fn: () => void) {
      tick = fn
      return 326547812
    },
  },
})
function studio() {
  let frame = 0,
    restored = 0
  const played: WriteMonitorEntry[][] = []
  const edits: string[] = []
  const old = songTemplate('Proof')
  const first = newTrack('audio', 'A'),
    second = newTrack('audio', 'B')
  old.tracks.push(first, second)
  const app = {
    song: old,
    range: undefined as Range | undefined,
    sources: {},
    transport: {
      playing: false,
      loopPass: 0,
      recordPosition() {
        return { frame, pass: this.loopPass }
      },
      writeMonitor(entries: WriteMonitorEntry[]) {
        validateWrite(entries)
        played.push(entries)
      },
      update() {
        restored++
      },
    },
    live: { open: false, plan: (s: Song) => s },
    midi: { recording: false },
    capture: { busy: false },
    scrub: { active: false },
    files: { readOnly: false },
    dock: 'automation',
    starting: false,
    get playing() {
      return this.transport.playing || this.starting
    },
    commitPreview() {},
    notify() {},
    alert() {},
    cursor: () => frame,
    warn(e: unknown) {
      throw e
    },
    edit(label: string, fn: Change) {
      edits.push(label)
      app.song = update(app.song, fn)
    },
  }
  const writer = new AutomationWriter(app as unknown as Studio)
  return {
    app,
    old,
    writer,
    first,
    second,
    played,
    edits,
    get restores() {
      return restored
    },
    set: (f: number) => {
      frame = f
    },
  }
}

test('an 18,000-event write pass updates only the monitor until a single bounded edit is committed', () => {
  const p = studio()
  const { app, writer, first, played, edits } = p
  app.transport.playing = true
  p.set(314)
  const base = targets(first)[0]
  writer.arm(first.id, base, 'latch')
  for (let i = 0; i < 18000; i++) {
    p.set(i * 800 + 314)
    writer.move(i % 2 === 0 ? -12 : -36)
    if (i % 20 === 0) tick!()
  }
  a.equal(played.length, 18000)
  a.equal(edits.length, 0)
  a.equal(app.song, p.old)
  a.equal(p.restores, 0)
  a.equal(played[0][0].start, 314)
  a.equal(played[0][0].pass, 0)
  const trace = writer.trace(first.id, 'gainDb')!
  a.equal(trace(313, 0), undefined)
  a.equal(trace(314, 0), -12)
  a.equal(trace(714, 0), -24)
  a.equal(trace(1114, 0), -36)
  a.equal(trace(18000 * 800, 0), undefined)
  writer.disarm()
  a.deepEqual(played.at(-1), [])
  a.equal(edits.length, 1)
  const curve = new Envelope(app.song.tracks[0].automation[0].points)
  for (let i = 0; i < 18000; i++) a.equal(curve.at(i * 800 + 314), i % 2 === 0 ? -12 : -36)
  a.equal(curve.at(313), 0)
  a.equal(curve.at(17999 * 800 + 315), 0)
  a.deepEqual(first.automation, [])
})
test('a future punch reserves absolute clip-local playback bounds without overwriting on an early stop', () => {
  const p = studio()
  const { app, writer, first, played, edits } = p
  const c = audioClip(
    {
      id: 'e'.repeat(64),
      name: 'Input.wav',
      rate: 48000,
      frames: 24000,
      channels: 1,
      size: 96044,
      codec: 'wav',
    },
    12000,
  )
  first.clips.push(c)
  app.range = { start: 12345, end: 14345 }
  const begin = () => {
    app.transport.playing = false
    p.set(0)
    writer.arm(first.id, { ...targets(first)[0], param: 'clipGain' }, 'write', c.id)
    writer.restrict = true
    writer.move(-9)
    app.transport.playing = true
    writer.startPlayback()
  }
  begin()
  a.equal(writer.waiting, true)
  a.deepEqual(played[0][0], {
    trackId: first.id,
    clipId: c.id,
    param: 'gainDb',
    start: 12345,
    end: 14345,
    pass: 0,
    min: -60,
    max: 12,
    trim: false,
    value: -9,
  })
  p.set(10000)
  tick!()
  writer.disarm()
  a.equal(edits.length, 0)
  a.equal(p.restores, 1)
  a.deepEqual(played.at(-1), [])
  begin()
  // The complete punch may fall between two visual updates.
  p.set(15000)
  tick!()
  a.equal(edits.length, 1)
  const env = new Envelope(app.song.tracks[0].clips[0].automation![0].points)
  for (const f of [344, 2345, 2400]) a.equal(env.at(f), 0)
  for (const f of [345, 1111, 2344]) a.equal(env.at(f), -9)
  a.equal(writer.armed, undefined)
})
test('grouped trim uses each source base, sends one monitor batch, and cancellation leaves the project untouched', () => {
  const p = studio(),
    { writer, app, first, second, played } = p
  first.group = second.group = 'shared'
  first.gainDb = -6
  second.gainDb = -20
  writer.arm(first.id, targets(first)[0], 'trim')
  writer.groupTrim = true
  app.transport.playing = true
  p.set(500)
  writer.move(5)
  a.equal(played.length, 1)
  a.deepEqual(
    played[0].map((v) => [v.trackId, v.value, v.trim]),
    [
      [first.id, 5, true],
      [second.id, 5, true],
    ],
  )
  p.set(7000)
  tick!()
  a.equal(writer.trace(first.id, 'gainDb')!(4000, -6), -1)
  a.equal(played.length, 1)
  writer.cancel()
  a.deepEqual(played.at(-1), [])
  a.equal(app.song, p.old)
  a.equal(p.edits.length, 0)
  a.equal(p.restores, 1)
  writer.move(-3)
  p.set(12000)
  writer.release()
  a.equal(p.edits.length, 1)
  a.deepEqual(
    app.song.tracks.map((t) => new Envelope(t.automation[0].points).at(9000)),
    [-9, -23],
  )
})

test('a backward speaker-time correction cannot end a latch or backdate fader points', () => {
  const p = studio()
  const { app, writer, first, edits, played } = p
  app.transport.playing = true
  p.set(12000)
  writer.arm(first.id, targets(first)[0], 'latch')
  writer.ride(-1)
  p.set(18000)
  tick!()
  p.set(13200)
  writer.ride(-2)
  a.equal(writer.active, true)
  a.equal(edits.length, 0)
  p.set(12500)
  tick!()
  writer.ride(-3)
  a.equal(writer.armed?.mode, 'latch')
  a.equal(writer.controlValue(), -3)
  a.equal(played.at(-1)?.[0].value, -3)
  p.set(24000)
  writer.ride(-4)
  p.set(20200)
  writer.disarm()
  a.equal(edits.length, 1)
  const points = app.song.tracks[0].automation[0].points
  a.ok(points.every((point, i) => !i || point.frame > points[i - 1].frame))
  const curve = new Envelope(points)
  a.equal(curve.at(11999), 0)
  a.equal(curve.at(12000), -1)
  a.equal(curve.at(18000), -3)
  a.equal(curve.at(24000), -4)
  a.equal(curve.at(24001), 0)
})

test('clock correction during a loop never fills the rest of the lane until its pass really advances', () => {
  const p = studio()
  const { app, writer, first, edits } = p
  app.song.loopEnabled = true
  app.song.loop = { start: 4800, end: 48000 }
  app.transport.playing = true
  app.transport.loopPass = 3
  p.set(5400)
  writer.arm(first.id, targets(first)[0], 'latch')
  writer.ride(-1)
  p.set(4970)
  tick!()
  a.equal(edits.length, 0)
  app.transport.loopPass = 2
  p.set(47990)
  writer.ride(-2)
  a.equal(edits.length, 0)
  app.transport.loopPass = 3
  p.set(12400)
  writer.ride(-5)
  a.equal(writer.active, true)
  app.transport.loopPass = 4
  p.set(4820)
  tick!()
  a.equal(writer.armed, undefined)
  a.equal(edits.length, 1)
  const curve = new Envelope(app.song.tracks[0].automation[0].points)
  a.equal(curve.at(4820), 0)
  a.equal(curve.at(5399), 0)
  a.equal(curve.at(5400), -2)
  a.equal(curve.at(12400), -5)
  a.equal(curve.at(47999), -5)
  a.equal(curve.at(48000), 0)
})

test('fader steps while playback starts accumulate without writing before the first worklet clock', () => {
  const { app, first, writer, edits, played } = studio()
  app.starting = true
  writer.arm(first.id, targets(first)[0], 'latch')
  for (let step = 1; step <= 4; step++) {
    writer.ride(writer.controlValue() - 1)
    a.equal(writer.controlValue(), -step)
    a.equal(writer.waiting, true)
    a.equal(writer.active, false)
  }
  a.equal(edits.length, 0)
  a.equal(played.length, 0)
  app.transport.playing = true
  app.starting = false
  writer.startPlayback()
  a.equal(writer.active, true)
  a.equal(writer.controlValue(), -4)
  a.equal(played.length, 1)
  a.equal(played[0][0].value, -4)
  writer.disarm()
  a.equal(edits.length, 1)
  a.equal(app.song.tracks[0].gainDb, 0)
})
