import { strict as assert } from 'node:assert'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Compound } from '../src/aaf/compound'
import { gainLane } from '../src/aaf/gain'
import { inspectLocal, timecode } from '../src/aaf/inspect'
import { leaf, pcmWave } from '../src/aaf/media'
import { assemble, matchAudio, mismatch, placementReport } from '../src/aaf/placement'
import { scanLocal } from '../src/aaf/scan'
import { Renderer } from '../src/engine/render'
import type { AafMedia } from '../src/aaf/types'
import { decodeFile } from '../src/media/decode'
import { decodePcm, inspectPcm } from '../src/media/pcm'
import { wave } from './e2e/signals'

const END = 0xfffffffe,
  FREE = 0xffffffff,
  FAT = 0xfffffffd
function compound() {
  const bytes = Buffer.alloc(512 * 5)
  bytes.set([208, 207, 17, 224, 161, 177, 26, 225])
  for (const [pos, value] of [
    [24, 62],
    [26, 3],
    [28, 0xfffe],
    [30, 9],
    [32, 6],
  ])
    bytes.writeUInt16LE(value, pos)
  for (const [pos, value] of [
    [44, 1],
    [48, 1],
    [56, 4096],
    [60, 2],
    [64, 1],
    [68, END],
  ])
    bytes.writeUInt32LE(value, pos)
  bytes.fill(255, 76, 512)
  bytes.writeUInt32LE(0, 76)
  bytes.fill(255, 512, 1024)
  for (const [index, id] of [FAT, END, END, END].entries()) bytes.writeUInt32LE(id, 512 + 4 * index)
  function entry(id: number, name: string, type: number, child: number, first: number, size: number) {
    const base = 1024 + 128 * id
    bytes.write(name + '\0', base, 'utf16le')
    bytes.writeUInt16LE((name.length + 1) * 2, base + 64)
    bytes[base + 66] = type
    bytes[base + 67] = 1
    for (const [offset, value] of [
      [68, FREE],
      [72, FREE],
      [76, child],
      [116, first],
      [120, size],
    ])
      bytes.writeUInt32LE(value, base + offset)
  }
  entry(0, 'Root Entry', 5, 1, 3, 64)
  entry(1, 'Small', 2, FREE, 0, 5)
  bytes.fill(255, 1536, 2048)
  bytes.writeUInt32LE(END, 1536)
  bytes.set([5, 4, 3, 2, 1], 2048)
  return bytes
}
const blob = (b: Buffer) => new Blob([Uint8Array.from(b)])
test('bounded Compound File Binary reads the mini stream and refuses repeated allocations, bad shifts and directory cycles', async () => {
  const file = await Compound.open(blob(compound()))
  const data = await file.bytes(file.child(file.root, 'small', 2))
  assert.deepEqual([...data], [5, 4, 3, 2, 1])
  for (const [offset, value] of [
    [0, 0],
    [30, 19],
    [44, 0xffffff],
    [72, 0xfffff],
    [76, 1],
    [516, 1],
    [524, 0],
    [1024 + 76, 0],
    [1152 + 72, 1],
    [1152 + 64, 65],
  ]) {
    const changed = compound()
    changed.writeUInt32LE(value, offset)
    await assert.rejects(Compound.open(blob(changed)), /AAF|compound/)
  }
  const overlap = compound()
  overlap.writeUInt32LE(0, 1536)
  const parsed = await Compound.open(blob(overlap))
  assert.throws(() => parsed.stream(parsed.child(parsed.root, 'Small', 2)), /circular/)
  await assert.rejects(inspectLocal(blob(compound())), /Missing AAF/)
})
test('cancellation and byte caps fail before a candidate can be accepted', async () => {
  const c = new AbortController()
  await assert.rejects(inspectLocal(blob(compound()), { signal: c.signal, progress: () => c.abort() }), {
    name: 'AbortError',
  })
  await assert.rejects(inspectLocal(blob(compound()), { signal: AbortSignal.abort() }), {
    name: 'AbortError',
  })
  const tooBig = Object.defineProperty(new Blob(), 'size', { value: 2 ** 31 })
  await assert.rejects(inspectLocal(tooBig), /2 GiB/)
})
test('locator decoding never retains URLs, directories or credentials, and repeated basenames require explicit matching', async () => {
  for (const [original, want] of [
    ['file:///private/field%20test.wav', 'field test.wav'],
    ['C:\\Sessions\\folder\\record.wav', 'record.wav'],
    ['https://user:private@example.invalid/private/name.wav?token=hidden', 'name.wav'],
    ['https://example.invalid', ''],
    ['file:///directory%2Ffield.wav', 'field.wav'],
    ['%2E%2E', ''],
    ['%00.wav', ''],
    ['corrupt%eg', ''],
  ])
    assert.equal(leaf(original), want)
  function make(seed: number, name: string) {
    return new File([Uint8Array.from(wave(44100, 1, seed, 2))], name)
  }
  const a = make(7, 'Field.wav'),
    b = make(14, 'field.WAV')
  const candidates = await scanLocal([a, b])
  const original: AafMedia = {
    key: 'first',
    name: 'Probe',
    hint: 'FIELD.wav',
    channels: 2,
    rate: 44100,
    frames: 44100,
    bits: 16,
  }
  assert.equal(matchAudio([original], candidates, new Map()).size, 0)
  assert.equal(matchAudio([original], [candidates[0]], new Map()).size, 1)
  assert.equal(matchAudio([original, { ...original, key: 'alt' }], [candidates[0]], new Map()).size, 0)
  assert.equal(
    matchAudio([original], candidates, new Map([['first', candidates[1].id]])).get('first')?.file,
    b,
  )
  assert.equal(matchAudio([original], candidates, new Map([['first', '']])).size, 0)
  assert.ok(mismatch({ ...original, channels: 1 }, candidates[0]))
  assert.ok(mismatch({ ...original, frames: 44099 }, candidates[0]))
  assert.ok(mismatch({ ...original, rate: 48000 }, candidates[0]))
})
test('raw signed PCM 16, 24 and 32-bit full scale is retained across multichannel WAVE wrapping', async () => {
  for (const bits of [16, 24, 32]) {
    const data = new Uint8Array(4 * 5 * (bits / 8))
    const values = [0, 1, -1, 2 ** (bits - 1) - 1, -(2 ** (bits - 1))]
    for (const [i, value] of values.entries())
      for (let c = 0; c < 4; c++)
        for (let j = 0; j < bits / 8; j++) data[(i * 4 + c) * (bits / 8) + j] = (value >> (j * 8)) & 255
    const native = pcmWave(new Blob([data]), 96000, 4, bits)
    const layout = await inspectPcm(native)
    assert.equal(layout.float, false)
    assert.equal(layout.channels, 4)
    assert.equal(layout.frames, 5)
    for (const plane of (await decodePcm(native)).pcm.channels)
      assert.deepEqual(
        plane,
        Float32Array.from(values, (x) => x / 2 ** (bits - 1)),
      )
  }
  assert.throws(() => pcmWave(new Blob([new Uint8Array(3)]), 48000, 2, 16), /Incomplete/)
})
test('drop-frame labels preserve actual time and dB automation tracks linear gain between control points', () => {
  assert.deepEqual(timecode(90000, 25, 25, false), {
    start: 90000,
    fps: 25,
    rate: 25,
    drop: false,
    origin: 172800000,
    label: '01:00:00:00',
  })
  assert.equal(timecode(1800, 30, 30000 / 1001, true).label, '00:01:00;02')
  assert.equal(timecode(17982, 30, 30000 / 1001, true).label, '00:10:00;00')
  assert.equal(timecode(107892, 30, 30000 / 1001, true).label, '01:00:00;00')
  assert.equal(timecode(215784, 60, 60000 / 1001, true).label, '01:00:00;00')
  assert.throws(() => timecode(24, 24, 24, true), /drop-frame/)
  const points = [
    { frame: 100, value: 0.25 },
    { frame: 1300, value: 1 },
  ]
  const regular = gainLane({ hold: false, points }, 100, 1200, 0)
  assert.ok(regular.length > 2)
  let index = 0
  for (let i = 0; i < 1200; i++) {
    while (regular[index + 1].frame <= i) index++
    const a = regular[index],
      b = regular[index + 1]
    const level = 10 ** ((a.value + ((b.value - a.value) * (i - a.frame)) / (b.frame - a.frame)) / 20)
    assert.ok(Math.abs(level - (0.25 + (0.75 * i) / 1200)) < 0.00012)
  }
  const held = gainLane({ hold: true, points }, 100, 1400, 0)
  assert.deepEqual(
    held.map((p) => p.frame),
    [0, 1199, 1200, 1400],
  )
})

const inputs = process.env.MX_AAF_FIXTURES
if (inputs)
  for (const name of ['generated-512.aaf', 'generated-4096.aaf', 'transition.aaf']) {
    test('pyaaf2 reference import and full handles for ' + name, async () => {
      const extended = name === 'transition.aaf'
      const media = await inspectLocal(blob(readFileSync(join(inputs, name))))
      assert.equal(media.tracks.length, 2)
      assert.equal(media.media.length, 2)
      const verified = new Map<string, Awaited<ReturnType<typeof decodeFile>>>()
      for (const item of media.media) {
        const input = item.embedded ?? blob(readFileSync(join(inputs, 'field.wav')))
        verified.set(item.key, await decodeFile(input, item.name))
      }
      const incoming = assemble(media, verified, false)
      assert.equal(incoming.prepared.size, 2)
      const song = incoming.project.revisions[0].song
      const first = song.tracks[0].clips[0],
        last = song.tracks[1].clips[0]
      if (first.kind !== 'audio' || last.kind !== 'audio') throw Error('Expected two audio tracks')
      assert.equal(first.start, extended ? 0 : 6000)
      assert.equal(first.offset, extended ? 12120 : 12000)
      assert.equal(last.offset, 17640)
      assert.equal(last.start, extended ? 11600 : 9600)
      assert.equal(last.length, 48000)
      assert.equal(incoming.project.assets[first.assetId].frames, 144000)
      assert.equal(incoming.project.assets[last.assetId].frames, 132300)
      assert.ok(!placementReport(media).includes('never'))
      if (extended) {
        assert.ok(first.automation?.[0].points.some((p) => p.frame === 12000))
        assert.equal(media.issues.find((i) => i.reason.includes('crossfade'))?.frame, 21600)
      }
    })
  }

const other = process.env.MX_AAF_INDEPENDENT
if (other)
  for (const [label, num, den, start, source] of [
    ['initial', 25, 1, 5, 10],
    ['recut', 30000, 1001, 3, 8],
    ['fractional', 24000, 1001, 7, 9],
  ] as const) {
    test('OpenReel split lanes, positional edit rates and stereo null for ' + label, async () => {
      const sequence = await inspectLocal(blob(readFileSync(join(other, 'independent-' + label + '.aaf'))))
      assert.equal(sequence.clock?.label, num === 30000 ? '01:00:00;00' : '01:00:00:00')
      assert.equal(sequence.clock?.rate, num / den)
      assert.equal(sequence.media.length, 2)
      assert.deepEqual(
        sequence.media.map((m) => [m.name, m.rate, m.frames]),
        [
          ['field.wav', 44100, 132300],
          ['stem.wav', 48000, 144000],
        ],
      )
      const local = await scanLocal(
        ['field.wav', 'stem.wav'].map((name) => new File([blob(readFileSync(join(other, name)))], name)),
      )
      const matches = matchAudio(sequence.media, local, new Map())
      assert.equal(matches.size, 2)
      const resolved = new Map<string, Awaited<ReturnType<typeof decodeFile>>>()
      for (const [key, item] of matches) resolved.set(key, await decodeFile(item.file, item.file.name))
      const ready = assemble(sequence, resolved, false)
      const song = ready.project.revisions[0].song
      assert.deepEqual(
        song.tracks.map((t) => [t.name, t.pan]),
        [
          ['Room L', -1],
          ['Room R', 1],
          ['Mic', 0],
        ],
      )
      const at = (n: number) => Math.round((n * den * 48000) / num)
      for (const ch of [0, 1]) {
        assert.equal(song.tracks[ch].clips.length, 2)
        for (const [i, a, b, src, level] of [
          [0, start, start + 11, source, 0.375],
          [1, start + 13, start + 33, source + 16, 0.5],
        ]) {
          const clip = song.tracks[ch].clips[i]
          if (clip.kind !== 'audio') throw Error('Expected audio')
          assert.equal(clip.channel, ch)
          assert.equal(clip.start, at(a))
          assert.equal(clip.length, at(b) - at(a))
          assert.ok(Math.abs(clip.offset - (src * den * 44100) / num) < 1e-7)
          assert.ok(Math.abs(10 ** (clip.gainDb / 20) - level) < 1e-8)
        }
      }
      const mic = song.tracks[2].clips[0]
      if (mic.kind !== 'audio') throw Error('Expected audio')
      assert.equal(mic.start, at(1))
      assert.equal(mic.length, at(26) - at(1))
      assert.ok(Math.abs(mic.offset - (9 * den * 48000) / num) < 1e-7)
      const stereo = structuredClone(song)
      stereo.tracks.splice(1, 1)
      stereo.tracks[0].pan = 0
      for (const clip of stereo.tracks[0].clips) if (clip.kind === 'audio') delete clip.channel
      const pcm = Object.fromEntries([...ready.prepared].map(([id, f]) => [id, f.pcm]))
      function render(edit: typeof song) {
        const channels = [new Float32Array(at(41)), new Float32Array(at(41))] as const
        new Renderer(edit, pcm).render(...channels)
        return channels
      }
      const expected = render(stereo),
        actual = render(song)
      assert.ok(expected[0].some((v, i) => Math.abs(v - expected[1][i]) > 0.0001))
      for (const c of [0, 1])
        assert.ok(
          expected[c].every((v, i) => v === actual[c][i]),
          'Split channels should sum sample-for-sample to stereo',
        )
    })
  }
