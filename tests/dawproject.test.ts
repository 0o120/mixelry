import { strict as assert } from 'node:assert'
import test from 'node:test'
import { audioClip, newTrack, songTemplate, fx, midiClip } from '../src/domain'
import { Package, PackageWriter, memberPath } from '../src/dawproject/archive'
import { exportDawproject, planExport, type ExchangeSource } from '../src/dawproject'
import { LIMIT } from '../src/dawproject/types'
import { decodeFile } from '../src/media/decode'
import { fixture, fixtureXml, rawZip } from './dawproject-fixture'
import { wave } from './e2e/signals'

const binary = (b: Buffer) => new Blob([Uint8Array.from(b)])
const entry: [string, Buffer] = ['project.xml', Buffer.from('<Project/>')]
const stored = () => rawZip([entry], false)
function modify(change: (b: Buffer, footer: number, central: number) => void) {
  const b = stored(),
    footer = b.length - 22,
    central = b.readUInt32LE(footer + 16)
  change(b, footer, central)
  return binary(b)
}
test('independently deflated XML and audio pass bounded extraction and CRC checks', async () => {
  const file = binary(fixture())
  const zip = await Package.open(file)
  try {
    assert.equal(await zip.text('project.xml', LIMIT.xml), fixtureXml)
    assert.ok(
      Buffer.from(await (await zip.read('audio/second.wav', LIMIT.entry)).arrayBuffer()).equals(
        wave(48000, 2, 13, 1),
      ),
    )
    await assert.rejects(zip.read('project.xml', 3), /size limit/)
    await assert.rejects(zip.read('missing.wav', LIMIT.entry), /Missing embedded/)
  } finally {
    await zip.close()
  }
  const broken = await Package.open(
    modify((b) => {
      b[30 + entry[0].length] ^= 1
    }),
  )
  try {
    await assert.rejects(broken.read(entry[0], 100), /checksum/)
  } finally {
    await broken.close()
  }
})

test('archive rejects ambiguous names, traversal, links, encrypted or split ZIPs, excess expansion and forged ranges', async () => {
  for (const path of [
    '/input',
    '../pass',
    'a/./b',
    'a//b',
    'x\\..\\input',
    'C:/x',
    'http://invalid',
    'bad?uri',
    '%2e%2e/upload',
    'a%2Ffile',
    'folder/',
    'name.',
    'n\0x',
  ]) {
    assert.throws(() => memberPath(path))
  }
  const bad = [
    binary(rawZip([entry, ['Project.xml', Buffer.alloc(1)]])),
    binary(rawZip([entry, ['../outside', Buffer.alloc(1)]])),
    binary(rawZip([entry, ['x/é', Buffer.alloc(1)], ['x/e\u0301', Buffer.alloc(1)]])),
    modify((b, f) => b.writeUInt16LE(1, f + 4)),
    modify((b, f) => {
      b.writeUInt16LE(2049, f + 8)
      b.writeUInt16LE(2049, f + 10)
    }),
    modify((b, f, c) => {
      b.writeUInt32LE(0xa0000000, c + 38)
    }),
    modify((b, f, c) => {
      b.writeUInt16LE(1, 6)
      b.writeUInt16LE(1, c + 8)
    }),
    modify((b, f, c) => {
      b.writeUInt32LE(0x50000000, c + 24)
    }),
    modify((b, f, c) => {
      b.writeUInt16LE(8, 8)
      b.writeUInt16LE(8, c + 10)
      b.writeUInt32LE(100000000, c + 24)
    }),
    modify((b) => {
      b[30] = 100
    }),
    binary(Buffer.concat([Buffer.from('stub'), stored()])),
    binary(stored().subarray(0, -2)),
  ]
  for (const file of bad) await assert.rejects(Package.open(file))
})

test('cancel before or during extraction and delivery never yields a partial archive', async () => {
  const blob = binary(fixture())
  await assert.rejects(Package.open(blob, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const zip = await Package.open(blob)
  const stop = new AbortController()
  try {
    await assert.rejects(
      zip.read('audio/first.wav', LIMIT.entry, { signal: stop.signal, progress: () => stop.abort() }),
      { name: 'AbortError' },
    )
  } finally {
    await zip.close()
  }
  const abort = new AbortController()
  const target = new PackageWriter({ signal: abort.signal })
  await target.add('project.xml', new Blob(['ok']))
  abort.abort()
  await assert.rejects(target.finish(), { name: 'AbortError' })
})

async function session(): Promise<ExchangeSource> {
  const song = songTemplate('Timing & "gain"')
  const file = await decodeFile(binary(wave(44100, 2, 46, 2)), 'Original.wav')
  const track = newTrack('audio', 'Input <1>')
  const c = audioClip(file.asset, 121)
  c.offset = 427.25
  c.length = 4800
  c.gainDb = -5
  c.fadeIn = 120
  c.fadeOut = 240
  track.clips.push(c, { ...c, id: 'copy', start: 19200, muted: true })
  track.effects = [fx('saturation')]
  song.tracks.push(track)
  return {
    song,
    assets: { [file.asset.id]: file.asset },
    blobs: new Map([[file.asset.id, file.blob]]),
    sources: { [file.asset.id]: file.pcm },
  }
}

test('editable export deduplicates originals and preserves fractional handles, trims, fades, XML escaping and disabled clips', async () => {
  const data = await session()
  const before = structuredClone(data.song)
  const plan = planExport(data)
  assert.equal(plan.media.length, 1)
  assert.ok(plan.report.notices.some((s) => s.includes('saturation')))
  const file = await exportDawproject(data)
  const zip = await Package.open(file.blob)
  try {
    const xml = await zip.text('project.xml', LIMIT.xml)
    assert.match(xml, /Input &lt;1&gt;/)
    assert.match(xml, /Timing &amp; &quot;gain&quot;/)
    assert.match(xml, /enable="false"/)
    assert.match(xml, /fadeInTime="0.0025"/)
    assert.match(xml, /expression="gain"/)
    const offset = Number(xml.match(/playStart="([^"]+)"/)?.[1])
    assert.ok(Math.abs(offset * 44100 - 427.25) < 1e-8)
    assert.equal(xml.match(/audio\/0001.wav/g)?.length, 2)
    const audio = await zip.read('audio/0001.wav', LIMIT.entry)
    assert.deepEqual(await audio.arrayBuffer(), await [...data.blobs.values()][0].arrayBuffer())
  } finally {
    await zip.close()
  }
  assert.deepEqual(data.song, before)
  const abort = new AbortController()
  await assert.rejects(exportDawproject(data, {}, { signal: abort.signal, progress: () => abort.abort() }), {
    name: 'AbortError',
  })
  assert.deepEqual(data.song, before)
})

test('report identifies unsupported sound generators, device state, clip prints and missing media before exporting', async () => {
  const data = await session()
  const clip = data.song.tracks[0].clips[0]
  if (clip.kind !== 'audio') throw Error('Expected audio')
  clip.reverse = true
  const notes = newTrack('instrument', 'Probe notes')
  const c = midiClip(data.song, 0, 'MIDI calibration')
  c.notes.push({
    id: 'strike',
    tick: 121,
    duration: 130,
    pitch: 61,
    channel: 3,
    velocity: 108,
    releaseVelocity: 15,
    probability: 0.72,
  })
  c.controllers.push({ tick: 0, channel: 3, cc: 2, value: 94 })
  notes.clips.push(c)
  data.song.tracks.push(notes)
  const plan = planExport(data)
  assert.ok(plan.media.some((f) => f.print === clip))
  assert.equal(plan.report.notes, 1)
  assert.equal(plan.report.controllers, 1)
  for (const phrase of ['Instrument', 'Probability', 'Float32 WAV', 'saturation'])
    assert.ok(plan.report.text().includes(phrase))
  const xml = await plan.document.text()
  assert.match(xml, /controller="2"/)
  assert.match(xml, /channel="3"/)
  assert.equal(plan.report.midiClips, 1)
  data.blobs.clear()
  assert.throws(() => planExport(data), /Relink/)
})
