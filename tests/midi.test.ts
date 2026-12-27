import { test } from 'node:test'
import { strict as a } from 'node:assert'
import {
  readMidi,
  writeMidi,
  placeMidi,
  describeMidiDivision,
  clearSmfNoteTiming,
  noteEvents,
} from '../src/smf'
import { arpeggiate, createNotes, duplicateNotes, quantize, randomize, snapPitch, tie } from '../src/notes'
import { midiClip, newTrack, songTemplate, newProject } from '../src/domain'
import { PPQ, RATE, type MidiClip, type Song } from '../src/model'
import { TempoMap } from '../src/engine/time'
import { validateProject } from '../src/storage/validate'
import { packProject, unpackProject } from '../src/storage'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function sample() {
  const s = songTemplate('Controller test')
  const t = newTrack('instrument', 'Synth')
  const c = midiClip(s, 0, 'Part')
  c.notes = [
    { id: '1', pitch: 37, velocity: 102, tick: 0, duration: 1123, channel: 7, releaseVelocity: 57 },
    { id: '2', pitch: 37, velocity: 89, tick: 111, duration: 1321, channel: 7, releaseVelocity: 45 },
    { id: '3', pitch: 99, velocity: 4, tick: 1123, duration: 110, channel: 11, releaseVelocity: 0 },
  ]
  c.controllers = [
    { tick: 10, cc: 0, channel: 4, value: 3 },
    { tick: 11, cc: -2, channel: 4, value: 18 },
    { tick: 12, cc: 64, channel: 7, value: 127 },
    { tick: 13, cc: -1, channel: 7, value: -7531 },
    { tick: 14, cc: 128 + 37, channel: 7, value: 77 },
    { tick: 15, cc: -3, channel: 11, value: 2 },
    { tick: 2500, cc: 64, channel: 7, value: 0 },
  ]
  t.clips.push(c)
  s.tracks.push(t)
  s.tempo.push({ tick: 960, bpm: 100 })
  s.meters.push({ tick: 1920, beats: 7, unit: 8 })
  s.keys = [{ tick: 1920, fifths: -2, minor: true }]
  s.markers.push({ id: 'a', name: 'Section', frame: 24000 })
  return s
}
for (const type of [0, 1] as const)
  test('SMF type ' + type + ' preserves overlap, controllers, pitch, tempo, meter and markers', async () => {
    const s = sample()
    const bytes = new Uint8Array(await writeMidi(s, type).arrayBuffer())
    a.deepEqual([...bytes.subarray(0, 14)], [77, 84, 104, 100, 0, 0, 0, 6, 0, type, 0, type + 1, 3, 192])
    const parsed = readMidi(bytes)
    const src = s.tracks[0].clips[0] as MidiClip,
      c = parsed.tracks[0].clips[0] as MidiClip
    a.deepEqual(parsed.tempo, s.tempo)
    a.deepEqual(parsed.meters, s.meters)
    a.deepEqual(parsed.keys, s.keys)
    a.equal(parsed.markers[0].frame, 24000)
    a.deepEqual(c.controllers, src.controllers)
    a.deepEqual(
      c.notes.map(({ id: _id, ...n }) => n),
      src.notes.map(({ id: _id, ...n }) => n),
    )
    const dest = songTemplate()
    placeMidi(dest, parsed, 12000)
    a.equal(dest.tracks[0].clips[0].start, 12000)
    a.throws(() => readMidi(bytes.subarray(0, -1)), /exceeds/)
  })
test('independent standard MIDI bytes exercise running status, omitted note offs and PPQ conversion', () => {
  const track = [0, 0x92, 101, 100, 0x81, 0x70, 101, 0, 0, 0xff, 47, 0]
  const bytes = Uint8Array.from([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    1,
    224,
    77,
    84,
    114,
    107,
    0,
    0,
    0,
    track.length,
    ...track,
  ])
  const c = readMidi(bytes).tracks[0].clips[0] as MidiClip
  a.equal(c.notes[0].duration, 480)
  a.equal(c.notes[0].channel, 2)
  const corrupt = bytes.slice()
  corrupt[23] = 5
  a.throws(() => readMidi(corrupt), /Running status/)
})
test('quantization, seeded humanization, tying and arpeggiation are deterministic and bounded', () => {
  const s = songTemplate(),
    c = midiClip(s, 0, 'Clip')
  createNotes(c, 230, 62, 240, 98)
  quantize(c.notes, 240, 1, 0.25, c.lengthTicks)
  a.equal(c.notes[0].tick, 300)
  const copy = structuredClone(c.notes)
  randomize(c.notes, 445, 20, 15, c.lengthTicks)
  randomize(copy, 445, 20, 15, c.lengthTicks)
  a.deepEqual(copy, c.notes)
  const ids = duplicateNotes(c, c.notes, 240)
  a.equal(ids.length, 1)
  a.equal(tie(c, c.notes).length, 1)
  a.equal(arpeggiate(c, c.notes, 120).length, 4)
  a.equal(snapPitch(61, 0, 'Major'), 62)
})

// Independently construct SMF chunks from absolute fixture times. The probes
// are single synthetic percussion triggers and nonmusical controller traffic.
type Event = [number, ...number[]]
function coded(value: number) {
  const bytes = [value % 128]
  while (value >= 128) {
    value = Math.floor(value / 128)
    bytes.unshift(128 + (value % 128))
  }
  return bytes
}
function smf(division: number, tracks: Event[][], kind = tracks.length > 1 ? 1 : 0) {
  const out = [
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    kind,
    tracks.length >> 8,
    tracks.length & 255,
    division >> 8,
    division & 255,
  ]
  for (const events of tracks) {
    const data: number[] = []
    let at = 0
    for (const [time, ...bytes] of events) {
      a.ok(time >= at)
      data.push(...coded(time - at), ...bytes)
      at = time
    }
    const size = Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    out.push(77, 84, 114, 107, ...size)
    for (const v of data) out.push(v)
  }
  return Uint8Array.from(out)
}
const end = (tick: number): Event => [tick, 255, 47, 0]
const period = (tick: number, us: number): Event => [tick, 255, 81, 3, us >> 16, (us >> 8) & 255, us & 255]
const label = (tick: number, type: number, name: string): Event => {
  const text = Buffer.from(name)
  return [tick, 255, type, ...coded(text.length), ...text]
}
const tc = (negative: number, tpf: number) => ((256 + negative) << 8) | tpf
const sixty: Event[] = [
  [100, 0xb9, 0, 1],
  [100, 0xb9, 32, 4],
  [100, 0xc9, 8],
  [250, 0x99, 37, 89],
  [250, 0xa9, 37, 92],
  [250, 0xd9, 47],
  [250, 0xe9, 0, 0],
  [500, 0x99, 37, 77],
  [500, 0x89, 37, 71],
  [500, 0xb9, 64, 127],
  [500, 0xe9, 127, 127],
  [750, 0x99, 37, 0],
  [800, 0x99, 37, 48],
  [800, 0x89, 37, 16],
  [900, 0xb9, 64, 0],
]
function clockFixture() {
  const conductor: Event[] = [
    label(0, 3, 'Clock Ω'),
    [0, 255, 84, 5, 33, 2, 3, 4, 5],
    period(0, 500000),
    [0, 255, 88, 4, 5, 3, 36, 12],
    label(200, 6, 'Sync'),
    period(500, 1000000),
    [625, 255, 89, 2, 253, 1],
    label(750, 7, 'Cue ✦'),
    end(1200),
  ]
  const events = sixty.map((values) => [...values] as Event)
  events[1] = [100, 32, 4] // running control change
  return smf(tc(-25, 40), [
    conductor,
    [label(0, 3, 'Clock test'), [0, 0xf0, 2, 1, 247], ...events, end(1000)],
  ])
}
const clip = (s: Song) => s.tracks[0].clips[0] as MidiClip
function near(actual: number, expected: number, tolerance = 1e-6) {
  a.ok(Math.abs(actual - expected) <= tolerance, actual + ' versus ' + expected)
}

test('SMPTE timing maps attacks, releases, tied events, cue points and controller positions to exact absolute frames', async () => {
  const s = readMidi(clockFixture()),
    c = clip(s)
  a.deepEqual(s.smf, { division: tc(-25, 40), offset: [33, 2, 3, 4, 5], endTick: 1632 })
  a.equal(describeMidiDivision(s.smf!.division), '25 fps · 40 ticks per frame')
  a.deepEqual(s.tempo, [
    { tick: 0, bpm: 120 },
    { tick: 960, bpm: 60 },
  ])
  a.deepEqual(s.meters, [{ tick: 0, beats: 5, unit: 8, smfClocks: 36, smfThirtySeconds: 12 }])
  a.deepEqual(s.keys, [{ tick: 1080, fifths: -3, minor: true }])
  a.equal(s.name, 'Clock Ω')
  a.deepEqual(
    s.markers.map((m) => [m.name, m.frame, !!m.smfCue]),
    [
      ['Sync', 9600, false],
      ['Cue ✦', 36000, true],
    ],
  )
  a.equal(c.length, 48000)
  a.equal(c.lengthTicks, 1440)
  a.deepEqual(
    c.notes.slice(0, 2).map((n) => [n.tick, n.duration, n.releaseVelocity]),
    [
      [480, 480, 71],
      [960, 240, 0],
    ],
  )
  a.equal(c.notes[1].smfOffAsOn, true)
  a.equal(c.notes[2].smfZero, c.notes[2].duration)
  a.ok(c.notes[2].duration > 0)
  a.equal(c.controllers.find((c) => c.cc === -1)!.value, -8192)
  a.equal(c.controllers.filter((c) => c.cc === -1).at(-1)!.value, 8191)
  const map = new TempoMap(s.tempo)
  const stream = noteEvents(c)
    .sort((a, b) => a.tick - b.tick || a.order - b.order)
    .map((e) => [map.tickToFrame(e.tick) / 48, ...e.data])
  a.deepEqual(stream, sixty)
  const project = newProject(s)
  validateProject(project)
  const restore = await unpackProject(await packProject(project, new Map(), true))
  const recovered = restore.project.revisions[0].song
  a.deepEqual(recovered, s)
  for (const type of [0, 1] as const) {
    const bytes = new Uint8Array(await writeMidi(recovered, type).arrayBuffer())
    a.equal(bytes[9], type)
    a.equal(bytes[12], 231)
    a.equal(bytes[13], 40)
    const next = readMidi(bytes)
    a.deepEqual(next.smf, s.smf)
    a.deepEqual(next.meters, s.meters)
    a.deepEqual(next.keys, s.keys)
    a.deepEqual(clip(next).controllers, c.controllers)
    a.deepEqual(
      clip(next).notes.map(({ id: _id, ...note }) => note),
      c.notes.map(({ id: _id, ...note }) => note),
    )
  }
})

for (const [rate, resolution] of [
  [-24, 80],
  [-25, 40],
  [-29, 80],
  [-30, 255],
]) {
  test(
    'one hour SMPTE ' +
      rate +
      ' × ' +
      resolution +
      ' retains sub-frame timing through tempo changes on another track',
    async () => {
      const frames = rate === -29 ? 30 : -rate,
        pulses = 3600 * frames * resolution
      const denominator = (rate === -29 ? 30000 : -rate) * resolution
      const frameAt = (tick: number) => (tick * RATE * (rate === -29 ? 1001 : 1)) / denominator
      const division = tc(rate, resolution)
      const performance: Event[] = [
        [101, 0x99, 37, 87],
        [pulses - 12345, 0xb9, 74, 31],
        [pulses - 1, 0x89, 37, 100],
        end(pulses),
      ]
      const conductor: Event[] = [
        period(0, 400000),
        period(91, 779999),
        period(7891, 1181211),
        period(pulses - 10000, 987653),
        label(pulses, 6, 'Tail'),
        end(pulses),
      ]
      const s = readMidi(smf(division, [performance, conductor]))
      for (const song of [s, readMidi(new Uint8Array(await writeMidi(s).arrayBuffer()))]) {
        const map = new TempoMap(song.tempo),
          c = clip(song),
          n = c.notes[0]
        near(map.exactFrame(n.tick), frameAt(101))
        near(map.exactFrame(n.tick + n.duration), frameAt(pulses - 1))
        near(map.exactFrame(c.controllers[0].tick), frameAt(pulses - 12345))
        a.equal(c.length, Math.round(frameAt(pulses)))
        a.equal(song.markers[0].frame, Math.round(frameAt(pulses)))
        a.equal(song.smf!.division, division)
        if (rate === -29) a.equal(c.length, 172972800)
      }
    },
  )
}

test('placement into a ramped destination keeps SMPTE wall time and PPQ beat time without mutating either original', () => {
  const src = readMidi(clockFixture()),
    before = structuredClone(src)
  const dest = sample(),
    existing = structuredClone(dest)
  dest.tempo = [
    { tick: 0, bpm: 80, ramp: true, endBpm: 180 },
    { tick: 1200, bpm: 109 },
  ]
  const map = new TempoMap(dest.tempo)
  const start = 18377
  placeMidi(dest, src, start)
  a.deepEqual(src, before)
  a.deepEqual(dest.tracks[0], existing.tracks[0])
  a.equal(dest.smf, undefined)
  const c = dest.tracks[1].clips[0] as MidiClip
  a.equal(c.start, start)
  a.equal(c.length, 48000)
  const events = noteEvents(c).sort((a, b) => a.tick - b.tick || a.order - b.order)
  a.deepEqual(
    events.map((e) => [(map.tickToFrame(e.tick) - start) / 48, ...e.data]),
    sixty,
  )
  a.equal(dest.markers.find((m) => m.name === 'Cue ✦')!.frame, start + 36000)
  const ppqSource = sample()
  placeMidi(dest, ppqSource, start)
  const installed = dest.tracks[2].clips[0] as MidiClip
  a.equal(installed.notes[0].duration, 1123)
  a.equal(installed.start, start)
  validateProject(newProject(dest))
  const empty = songTemplate()
  placeMidi(empty, src, start)
  a.equal(clip(empty).length, 48000)
  a.equal(clip(empty).start, start)
  a.equal(empty.smf!.division, tc(-25, 40))
  a.equal(new TempoMap(empty.tempo).tickToFrame(empty.tempo[1].tick), start + 24000)
})

test('timebase override, sub-tick PPQ and originally instantaneous notes follow later user edits', async () => {
  const high = readMidi(smf(32767, [[[1, 0x99, 43, 41], [2, 0xb9, 74, 52], [3, 0x89, 43, 127], end(5)]]))
  const fine = clip(high).notes[0]
  near(fine.tick, 960 / 32767)
  near(fine.duration, 1920 / 32767)
  const highAgain = readMidi(new Uint8Array(await writeMidi(high).arrayBuffer()))
  a.equal(highAgain.smf!.division, 32767)
  near(clip(highAgain).notes[0].tick, fine.tick)
  const s = readMidi(clockFixture())
  const event = clip(s).notes[2]
  event.duration = 48
  clip(s).notes[1].releaseVelocity = 79
  const reopened = readMidi(new Uint8Array(await writeMidi(s, 1, PPQ).arrayBuffer()))
  const fixed = clip(reopened).notes
  a.equal(fixed[2].smfZero, undefined)
  a.equal(fixed[2].duration, 48)
  a.equal(fixed[1].releaseVelocity, 79)
  a.equal(fixed[1].smfOffAsOn, undefined)
  clearSmfNoteTiming(event)
  a.equal(event.smfOn, undefined)
  a.equal(event.smfOff, undefined)
  a.equal(event.smfZero, undefined)
})

test('a ramp uses integrated interval durations, including a jump at the endpoint and subsequent tail', async () => {
  const s = songTemplate('Tempo ramp')
  s.tempo = [
    { tick: 0, bpm: 120, ramp: true, endBpm: 54 },
    { tick: 96 * 960, bpm: 180 },
  ]
  const expected = new TempoMap(s.tempo)
  const reloaded = readMidi(new Uint8Array(await writeMidi(s).arrayBuffer()))
  const actual = new TempoMap(reloaded.tempo)
  let peak = 0
  for (let i = 0; i <= 96 * 960; i += 3)
    peak = Math.max(peak, Math.abs(actual.exactFrame(i) - expected.exactFrame(i)))
  a.ok(peak < 0.12, 'Ramp drift ' + peak)
  near(actual.exactFrame(96 * 960), expected.exactFrame(96 * 960), 0.001)
  a.ok(Math.abs(actual.bpmAt(96 * 960) - 180) < 0.001)
  console.log('MIDI ramp maximum frame error', peak)
})

test('long silent spans bridge the four-byte delta ceiling and preserve controller-only tracks', async () => {
  const s = songTemplate('Long pause')
  const t = newTrack('instrument', 'Controllers')
  const c = midiClip(s, 0, t.name)
  c.lengthTicks = 0x10000004
  c.controllers = [{ tick: c.lengthTicks, cc: 11, channel: 15, value: 71 }]
  t.clips.push(c)
  s.tracks.push(t)
  const restored = readMidi(new Uint8Array(await writeMidi(s).arrayBuffer()))
  a.deepEqual(clip(restored).controllers, c.controllers)
  a.equal(clip(restored).lengthTicks, c.lengthTicks)
})

test('invalid divisions, offsets, status, controllers, track lengths and stored order hints are rejected', () => {
  for (const division of [0, 0x8000, tc(-23, 10), tc(-25, 0), tc(-31, 120)]) {
    a.throws(() => readMidi(smf(division, [[end(0)]])), /SMPTE/)
    a.throws(() => writeMidi(sample(), 0, division), /division/)
  }
  for (const offset of [
    [24, 0, 0, 0, 0],
    [0, 60, 0, 0, 1],
    [32, 0, 0, 25, 0],
    [64, 1, 0, 1, 0],
    [96, 9, 9, 12, 100],
  ]) {
    a.throws(() => readMidi(smf(PPQ, [[[0, 255, 84, 5, ...offset], end(0)]])), /offset/)
  }
  for (const message of [
    [255, 1, 0],
    [240, 2, 1, 247],
    [247, 0],
  ]) {
    const corrupt = smf(PPQ, [[[0, 0x99, 42, 70], [1, ...message], [2, 42, 0], end(3)]])
    a.throws(() => readMidi(corrupt), /Running status/)
  }
  a.throws(() => readMidi(smf(PPQ, [[[0, 0x99, 42, 255], end(0)]])), /channel/)
  a.throws(() => readMidi(smf(PPQ, [[end(0), [1, 0xc9, 1]]])), /after end/)
  a.throws(() => readMidi(smf(PPQ, [[period(0, 0), end(0)]])), /Tempo/)
  a.throws(() => readMidi(smf(PPQ, [[end(0)]], 2)), /type 0/)
  const doc = newProject(readMidi(clockFixture())),
    song = doc.revisions[0].song
  for (const prop of ['smfOn', 'smfOff', 'smfZero'] as const) {
    const n = clip(song).notes[0]
    const prev = n[prop]
    n[prop] = -1
    a.throws(() => validateProject(doc), /SMF note/)
    n[prop] = prev
  }
  song.smf!.offset = [64, 1, 0, 1, 0]
  a.throws(() => validateProject(doc), /timebase/)
  song.smf!.offset = [64, 10, 0, 1, 0]
  validateProject(doc)
  clip(song).controllers[0].smfOrder = 2000001
  a.throws(() => validateProject(doc), /controller order/)
})

// Optional independent parser. The installed JDK runs generated source in
// file-source mode. MIDI bytes travel over stdin/stdout only.
if (process.env.MX_SMF_JAVA === '1')
  test('Java Sound parses and rewrites type 0/1 PPQ and every supported SMPTE rate', async () => {
    const source = readMidi(clockFixture())
    const rows: {
      kind: 0 | 1
      division: number
      resolution: number
      clock: number
      end: number
      packets: Event[]
      data: string
    }[] = []
    for (const kind of [0, 1] as const) {
      for (const [division, clock, resolution] of [
        [PPQ, 0, PPQ],
        [tc(-24, 80), 24, 80],
        [tc(-25, 40), 25, 40],
        [tc(-29, 80), 29.97, 80],
        [tc(-30, 100), 30, 100],
      ]) {
        const bytes = Buffer.from(await writeMidi(source, kind, division).arrayBuffer())
        function pulse(milliseconds: number) {
          return clock
            ? Math.round(((clock === 29.97 ? 30000 / 1001 : clock) * resolution * milliseconds) / 1000)
            : Math.round(Math.min(500, milliseconds) * 1.92 + Math.max(0, milliseconds - 500) * 0.96)
        }
        rows.push({
          kind,
          division,
          resolution,
          clock,
          end: pulse(1200),
          packets: sixty.map(([time, ...data]) => [pulse(time), ...data]),
          data: bytes.toString('base64'),
        })
      }
    }
    const directory = mkdtempSync(join(tmpdir(), 'mixelry-smf-'))
    const path = join(directory, 'Probe.java')
    try {
      writeFileSync(
        path,
        `import javax.sound.midi.*;
import java.io.*;
import java.util.Base64;

class Probe {
  public static void main(String[] args) throws Exception {
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
    for (String line; (line=in.readLine())!=null;) {
      byte[] src=Base64.getDecoder().decode(line);
      MidiFileFormat fmt=MidiSystem.getMidiFileFormat(new ByteArrayInputStream(src));
      Sequence seq=MidiSystem.getSequence(new ByteArrayInputStream(src));
      System.out.println(fmt.getType()+" "+seq.getDivisionType()+" "+seq.getResolution()+" "+seq.getTracks().length+" "+seq.getTickLength());
      for (Track t : seq.getTracks()) for (int j=0;j<t.size();j++) {
        MidiEvent ev=t.get(j);
        if (ev.getMessage() instanceof ShortMessage message) {
          StringBuilder out=new StringBuilder(Long.toString(ev.getTick()));
          for (byte b : message.getMessage()) out.append(" ").append(b & 255);
          System.out.println(out);
        }
      }
      ByteArrayOutputStream saved=new ByteArrayOutputStream();
      MidiSystem.write(seq,fmt.getType(),saved);
      System.out.println("#"+Base64.getEncoder().encodeToString(saved.toByteArray()));
    }
  }
}`,
      )
      const java = spawnSync('java', ['-Djava.awt.headless=true', '--source', '17', path], {
        input: rows.map((v) => v.data).join('\n') + '\n',
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
      })
      if (java.error) throw java.error
      a.equal(java.status, 0, java.stderr)
      const out = java.stdout.trim().split(/\r?\n/)
      for (const row of rows) {
        a.deepEqual(out.shift()!.split(' ').map(Number), [
          row.kind,
          row.clock,
          row.resolution,
          row.kind + 1,
          row.end,
        ])
        const packets: number[][] = []
        while (out.length && !out[0].startsWith('#')) packets.push(out.shift()!.trim().split(' ').map(Number))
        a.deepEqual(packets, row.packets)
        const other = readMidi(Buffer.from(out.shift()!.slice(1), 'base64'))
        a.equal(other.smf?.division ?? PPQ, row.division)
        a.equal(clip(other).notes[0].releaseVelocity, 71)
        a.equal(clip(other).notes[2].smfZero, clip(other).notes[2].duration)
        a.deepEqual(
          clip(other).controllers.map((e) => [e.cc, e.value]),
          clip(source).controllers.map((e) => [e.cc, e.value]),
        )
        a.deepEqual(other.smf?.offset, source.smf?.offset)
      }
      a.equal(out.length, 0)
      console.log(
        'Independent Java SMF sequences',
        rows.length,
        'short messages',
        rows.reduce((count, row) => count + row.packets.length, 0),
      )
    } finally {
      unlinkSync(path)
      rmdirSync(directory)
    }
  })
test('dense same-key traffic is FIFO and every recorded release remains attached to its original attack', async () => {
  const count = 20000
  const events: Event[] = []
  for (let i = 0; i < count; i++) events.push([i, 0x99, 37, (i % 127) + 1])
  for (let i = 0; i < count; i++) events.push([count + i, 0x89, 37, (i * 41) % 128])
  events.push(end(count * 2 + 500))
  const body = smf(960, [events])
  const start = performance.now()
  const parsed = readMidi(body)
  const middle = performance.now()
  const written = await writeMidi(parsed).arrayBuffer()
  const stop = performance.now()
  for (const song of [parsed, readMidi(new Uint8Array(written))]) {
    const notes = clip(song).notes
    a.equal(notes.length, count)
    for (let i = 0; i < count; i++) {
      a.equal(notes[i].tick, i)
      a.equal(notes[i].duration, count)
      a.equal(notes[i].releaseVelocity, (i * 41) % 128)
      a.equal(notes[i].velocity, (i % 127) + 1)
    }
  }
  console.log('SMF repeated attacks', { notes: count, readMs: middle - start, writeMs: stop - middle })
})

test('controller-only tracks, zero-tick gates and dangling attacks terminate predictably across exports', async () => {
  const input = smf(tc(-24, 80), [
    [[0, 0x92, 36, 90], [0, 0x82, 36, 12], end(0)],
    [[0, 0xb1, 11, 63], end(0)],
    [[10, 0x99, 37, 90], end(100)],
  ])
  const s = readMidi(input)
  validateProject(newProject(s))
  const again = readMidi(new Uint8Array(await writeMidi(s).arrayBuffer()))
  a.equal(again.tracks.length, 3)
  const [first, control, open] = again.tracks.map((t) => t.clips[0] as MidiClip)
  a.equal(first.notes[0].smfZero, first.notes[0].duration)
  a.equal(first.notes[0].releaseVelocity, 12)
  a.equal(control.notes.length, 0)
  a.equal(control.controllers[0].value, 63)
  a.equal(open.notes[0].duration, 90)
})

test('declared timebase metadata, extra meter fields and cue flags are checked separately', () => {
  for (const mutate of [
    (song: Song) => (song.smf!.division = 0xe600),
    (song: Song) => (song.smf!.endTick = -1),
    (song: Song) => (song.meters[0].smfClocks = 256),
    (song: Song) => (song.meters[0].smfThirtySeconds = 0.5),
    (song: Song) => Object.assign(song.markers[0], { smfCue: 2 }),
    (song: Song) => Object.assign(clip(song).notes[0], { smfOffAsOn: 'yes' }),
  ]) {
    const doc = newProject(readMidi(clockFixture()))
    mutate(doc.revisions[0].song)
    a.throws(() => validateProject(doc), /SMF/)
  }
})
