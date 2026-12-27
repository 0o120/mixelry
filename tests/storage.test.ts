import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { audioClip, commit, head, midiClip, newProject, newTrack, songTemplate } from '../src/domain'
import { type Asset, type Blobs, type Project } from '../src/model'
import { BLOCK } from '../src/storage/hash'
import { consumeVerifiedMediaId, hashBlob, packProject, packProjectTo, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import { defaultPicture } from '../src/media/video/types'

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest()

function audio(n: number, length = 16384) {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < bytes.length; i += 257) bytes[i] = (n * (i + 1)) & 255
  const blob = new Blob([bytes])
  const id = digest(bytes).toString('hex')
  const asset: Asset = {
    id,
    name: 'Impulse ' + n + '.pcm',
    size: blob.size,
    rate: 44100,
    channels: 2,
    frames: length / 4,
    codec: 'fixture',
    bits: 16,
    metadata: { artist: 'test only' },
  }
  return { blob, asset }
}

function fixture() {
  const first = audio(7),
    next = audio(11)
  const blobs: Blobs = new Map([
    [first.asset.id, first.blob],
    [next.asset.id, next.blob],
  ])
  const song = songTemplate('Sources ✦')
  const vocal = newTrack('audio', 'Source')
  const bus = newTrack('return', 'Room')
  vocal.clips.push(audioClip(first.asset, 513))
  vocal.sends.push({ to: bus.id, db: -12, pre: false })
  vocal.automation.push({ param: 'gainDb', points: [{ frame: 1, value: -3, curve: 0.6 }] })
  bus.effects.push({ id: 'delay', type: 'delay', enabled: true, params: { time: 0.2 } })
  song.tracks.push(vocal, bus)
  song.markers.push({ id: 'A', name: 'First section', frame: 0, end: 20000 })
  song.tempo.push({ tick: 3840.5, bpm: 90 })
  song.meters.push({ tick: 3840, beats: 3, unit: 4 })
  const initial = newProject(song)
  initial.assets = { [first.asset.id]: first.asset, [next.asset.id]: next.asset }
  const branch = commit(initial, structuredClone(song), 'Move fader', { snapshot: 'First', tags: ['vocal'] })
  head(branch).song.tracks[0].gainDb = -3
  const other = structuredClone(song)
  const inst = newTrack('instrument', 'Pulse')
  const midi = midiClip(song, 0, 'Notes')
  midi.notes = [{ id: 'a', tick: 2.25, duration: 17, pitch: 60, velocity: 127 }]
  midi.controllers = [{ tick: 2, channel: 0, cc: 64, value: 127 }]
  inst.clips = [midi]
  inst.instrument = { type: 'sampler', params: { base: 60 }, assetId: next.asset.id }
  Object.assign(inst.instrument, { opaque: { version: 999, state: [0, 1, 'missing plug-in'] } })
  other.tracks = [inst]
  const project = commit({ ...branch, head: initial.head }, other, 'Make branch', {
    branch: 'Alt',
    note: 'Keep both',
  })
  return { project, blobs, first, next }
}

async function rewrite(file: Blob, transform: (json: string) => string) {
  const header = new Uint8Array(await file.slice(0, 48).arrayBuffer())
  const view = new DataView(header.buffer)
  const start = 48 + view.getUint32(12, true)
  const bytes = new TextEncoder().encode(transform(await file.slice(48, start).text()))
  view.setUint32(12, bytes.length, true)
  header.set(digest(bytes), 16)
  return new Blob([header, bytes, file.slice(start)])
}

test('SHA-256 reads files in bounded blocks and agrees with an independent digest', async () => {
  for (const size of [0, 32, BLOCK, BLOCK + 4, BLOCK * 3 + 12]) {
    const { asset, blob } = audio(23, size)
    const seen: number[] = []
    assert.equal(await hashBlob(blob, { progress: (f) => seen.push(f) }), asset.id)
    assert.equal(seen.at(-1), 1)
    assert.deepEqual(
      seen,
      [...seen].sort((a, b) => a - b),
    )
  }
})

test('portable full history restores both branches and exact original bytes with no storage writes', async () => {
  const { project, blobs } = fixture()
  const before = structuredClone(project)
  const progress: number[] = []
  const archive = await packProject(project, blobs, true, { progress: (f) => progress.push(f) })
  assert.equal(progress.at(-1), 1)
  assert.equal(await archive.slice(0, 7).text(), 'MIXELRY')
  const restored = await unpackProject(archive)
  assert.deepEqual(restored.project, before)
  assert.deepEqual(project, before)
  assert.equal(restored.blobs.size, blobs.size)
  for (const [key, original] of blobs) {
    assert.deepEqual(await restored.blobs.get(key)?.arrayBuffer(), await original.arrayBuffer())
  }
  const header = new DataView(await archive.slice(0, 48).arrayBuffer())
  const manifestEnd = 48 + header.getUint32(12, true)
  assert.equal(
    archive.size - manifestEnd,
    [...blobs.values()].reduce((sum, item) => sum + item.size, 0),
  )
  const bytes = new Uint8Array(await archive.slice(48, manifestEnd).arrayBuffer())
  assert.deepEqual(digest(bytes), Buffer.from(header.buffer, 16, 32))
})

test('current-only archives remove hidden branches, parent links and unused originals', async () => {
  const { project, blobs, first, next } = fixture()
  const saved = await packProject(project, blobs, false)
  const result = await unpackProject(saved)
  assert.deepEqual(result.project.revisions, [{ ...head(project), parent: null }])
  assert.equal(result.project.head, project.head)
  assert.deepEqual([...result.blobs.keys()], [next.asset.id])
  assert.deepEqual(Object.keys(result.project.assets), [next.asset.id])
  assert.equal((await saved.text()).includes(first.asset.id), false)
  assert.equal(project.revisions.length, 3)
})

test('recursive instrument layers, sample zones, output routing, wet chains, takes and LFOs survive current-only export', async () => {
  const { project, blobs, first, next } = fixture()
  const song = head(project).song
  const instrument = song.tracks[0]
  const bus = newTrack('bus', 'Pad out')
  const clip = audioClip(first.asset)
  clip.take = { group: 'group', index: 2, rating: 4 }
  bus.clips.push(clip)
  bus.effects.push({
    id: 'e',
    type: 'convolution',
    enabled: true,
    params: {},
    parallel: 'blend',
    assetId: first.asset.id,
  })
  song.tracks.push(bus)
  Object.assign(instrument, { panMode: 'dual', panLaw: -4.5, panRight: 0.65 })
  instrument.automation.push({
    param: 'gainDb',
    points: [],
    lfo: { shape: 'sine', periodTicks: 960, depth: 3 },
  })
  instrument.instrument!.layers = [
    {
      type: 'sampler',
      params: {},
      outputs: { '60': bus.id },
      zones: [
        { assetId: next.asset.id, root: 60, low: 48, high: 72, offset: 10, loopStart: 20, loopEnd: 30 },
      ],
    },
  ]
  const restored = await unpackProject(await packProject(project, blobs, false))
  assert.deepEqual(head(restored.project).song, song)
  assert.equal(restored.blobs.size, 2)
  const layer = instrument.instrument!.layers[0]
  layer.outputs!['60'] = instrument.id
  assert.throws(() => validateProject(project), /cycle/)
  layer.outputs!['60'] = bus.id
  layer.zones![0].loopEnd = 19
  assert.throws(() => validateProject(project), /zone loop/)
  layer.zones![0].loopEnd = 30
  instrument.automation[0].lfo!.periodTicks = 0
  assert.throws(() => validateProject(project), /LFO/)
  instrument.automation[0].lfo!.periodTicks = 480
  instrument.panRight = 1.5
  assert.throws(() => validateProject(project), /pan settings/)
  instrument.panRight = 1
  clip.take.rating = 8
  assert.throws(() => validateProject(project), /take info/)
  clip.take.rating = 5
  bus.effects[0].assetId = 'missing'
  assert.throws(() => validateProject(project), /asset reference/)
})

test('staging rejects tampering, malformed lengths, corrupt media, duplicate keys and future versions', async () => {
  const { project, blobs } = fixture()
  const intact = await packProject(project, blobs, true)
  const prefix = new Uint8Array(await intact.slice(0, 48).arrayBuffer())
  for (const position of [0, 8, 10, 15, 16, 47, 48, intact.size - 1]) {
    const bytes = new Uint8Array(await intact.arrayBuffer())
    bytes[position] ^= 128
    await assert.rejects(unpackProject(new Blob([bytes])))
  }
  new DataView(prefix.buffer).setUint32(12, 0xffffffff, true)
  await assert.rejects(unpackProject(new Blob([prefix, intact.slice(48)])), /manifest size/)
  await assert.rejects(unpackProject(new Blob([intact, 'x'])), /trailing bytes/)
  await assert.rejects(unpackProject(intact.slice(0, -1)), /truncated media/)
  await assert.rejects(
    unpackProject(await rewrite(intact, (s) => s.replace('"schema":1', '"schema":2'))),
    /schema/,
  )
  await assert.rejects(
    unpackProject(await rewrite(intact, (s) => s.replace('"schema":1', '"schema":1,"schema":1'))),
    /duplicate/,
  )
  await assert.rejects(
    unpackProject(await rewrite(intact, (s) => s.replace('"schema":1', '"schema":1,"__proto__":{}'))),
    /key/,
  )
  await assert.rejects(packProject(project, new Map(), true), /missing/i)
  const [key, blob] = [...blobs][0]
  const bad = new Map(blobs).set(key, new Blob([new Uint8Array(blob.size)]))
  await assert.rejects(packProject(project, bad, true), /checksum/)
  assert.deepEqual((await unpackProject(intact)).project, project)
})

test('current-only recovery keeps frozen source, picture-only media and MIDI state through the validator', async () => {
  const { project, blobs, first } = fixture()
  const song = head(project).song
  const source = song.tracks[0]
  const frozen = newTrack('audio', 'Printed')
  const midi = source.clips[0]
  if (midi.kind !== 'midi') throw new Error('Fixture must contain notes')
  midi.notes[0].releaseVelocity = 93
  frozen.clips = [audioClip(first.asset)]
  frozen.frozen = {
    kind: 'instrument',
    instrument: source.instrument,
    clips: source.clips,
    effects: [],
    automation: [],
  }
  frozen.faderGroup = 'group'
  frozen.folder = 'session'
  frozen.icon = 'piano'
  song.tracks = [frozen]
  song.keys = [{ tick: 0, fifths: -3, minor: true }]
  const picture = audio(33)
  picture.asset.channels = 0
  picture.asset.rate = 48000
  picture.asset.metadata = { pictureKind: 'still' }
  project.assets[picture.asset.id] = picture.asset
  blobs.set(picture.asset.id, picture.blob)
  song.picture = [
    {
      ...defaultPicture,
      kind: 'still',
      id: 'still',
      length: 48000,
      name: 'Image',
      start: 0,
      offset: 0,
      assetId: picture.asset.id,
    },
  ]
  const result = await unpackProject(await packProject(project, blobs, false))
  assert.equal(result.blobs.size, 3)
  assert.deepEqual(head(result.project).song, song)
  midi.notes[0].releaseVelocity = 128
  assert.throws(() => validateProject(project), /release velocity/)
  midi.notes[0].releaseVelocity = 0
  song.keys[0].fifths = 8
  assert.throws(() => validateProject(project), /key signature/)
  song.keys[0].fifths = 0
  frozen.frozen.effects.push({
    id: 'bad',
    type: 'compressor',
    enabled: true,
    params: {},
    sidechain: 'master',
  })
  assert.throws(() => validateProject(project), /frozen sidechain/)
  frozen.frozen.effects = []
  frozen.frozen.instrument!.assetId = picture.asset.id
  assert.throws(() => validateProject(project), /no audio channels/)
})

test('older single-song fixture migrates on a copy, leaving the source unchanged', async () => {
  const original = newProject()
  const file = await packProject(original, new Map(), true)
  const legacy = await rewrite(file, (data) => {
    const doc = JSON.parse(data)
    doc.project = { schema: 0, id: original.id, song: head(original).song, assets: {} }
    return JSON.stringify(doc)
  })
  const before = await legacy.arrayBuffer()
  const restored = await unpackProject(legacy)
  assert.equal(restored.project.schema, 1)
  assert.equal(restored.project.id, original.id)
  assert.deepEqual(head(restored.project).song, head(original).song)
  assert.deepEqual(await legacy.arrayBuffer(), before)
})

test('schema rejects invalid timing, unsafe paths, routing and revision cycles, missing assets and malformed events', () => {
  const checks: [string, (p: Project) => void][] = [
    [
      'revision cycle',
      (p) => {
        p.revisions[0].parent = p.head
      },
    ],
    [
      'missing parent',
      (p) => {
        p.revisions[0].parent = 'gone'
      },
    ],
    [
      'duplicate revision',
      (p) => {
        p.revisions.push(head(p))
      },
    ],
    [
      'missing asset',
      (p) => {
        p.assets = {}
      },
    ],
    [
      'path',
      (p) => {
        Object.values(p.assets)[0].name = '../foreign.wav'
      },
    ],
    [
      'unsafe CSS',
      (p) => {
        head(p).song.master.color = 'url(external)'
      },
    ],
    [
      'loop bounds',
      (p) => {
        head(p).song.loop.end = -2
      },
    ],
    [
      'MIDI note',
      (p) => {
        const c = head(p).song.tracks[0].clips[0]
        if (c.kind === 'midi') c.notes[0].velocity = 255
      },
    ],
    [
      'warp',
      (p) => {
        const c = p.revisions[0].song.tracks[0].clips[0]
        if (c.kind === 'audio') c.offset = -5
      },
    ],
    [
      'send cycle',
      (p) => {
        const [vocal, bus] = p.revisions[0].song.tracks
        bus.sends.push({ pre: true, db: 0, to: vocal.id })
      },
    ],
    [
      'sidechain cycle',
      (p) => {
        const [vocal, bus] = p.revisions[0].song.tracks
        vocal.effects.push({ id: 'c', type: 'compressor', params: {}, enabled: true, sidechain: bus.id })
      },
    ],
    [
      'processor NaN',
      (p) => {
        p.revisions[0].song.tracks[1].effects[0].params.time = Number.NaN
      },
    ],
    [
      'tempo order',
      (p) => {
        head(p).song.tempo[1].tick = 0
      },
    ],
    [
      'infinite gain',
      (p) => {
        head(p).song.master.gainDb = Infinity
      },
    ],
    [
      'unsafe object',
      (p) => {
        p.revisions[0].song.notes = Object.create({ bad: true })
      },
    ],
  ]
  for (const [label, change] of checks) {
    const { project } = fixture()
    change(project)
    assert.throws(() => validateProject(project), /invalid/i, label)
  }
})

test('backpressured native writes commit after close and abort safely on cancellation or failed I/O', async () => {
  const { project, blobs } = fixture()
  const parts: Blob[] = []
  let closed = false,
    aborted = false
  const stream = new WritableStream<Uint8Array>({
    write(part) {
      parts.push(new Blob([part.slice()]))
    },
    close() {
      closed = true
    },
  })
  await packProjectTo(project, blobs, true, stream)
  assert.equal(closed, true)
  assert.deepEqual((await unpackProject(new Blob(parts))).project, project)
  const controller = new AbortController()
  const destination = new WritableStream<Uint8Array>({
    abort() {
      aborted = true
    },
  })
  await assert.rejects(
    packProjectTo(project, blobs, true, destination, {
      signal: controller.signal,
      progress: () => controller.abort(),
    }),
    { name: 'AbortError' },
  )
  assert.equal(aborted, true)
  const failure = new WritableStream<Uint8Array>({
    write() {
      throw new Error('Short write')
    },
  })
  await assert.rejects(packProjectTo(project, blobs, true, failure), /Short write/)
  assert.equal(failure.locked, false)
  assert.deepEqual((await unpackProject(await packProject(project, blobs, true))).project, project)
})

test('a validated portable original has a one-use digest bound to its exact Blob', async () => {
  const { project, blobs, first } = fixture()
  const file = await packProject(project, blobs, true)
  const opened = await unpackProject(file)
  const blob = opened.blobs.get(first.asset.id)!
  assert.equal(consumeVerifiedMediaId(first.blob), undefined)
  assert.equal(consumeVerifiedMediaId(file), undefined)
  assert.equal(consumeVerifiedMediaId(blob.slice()), undefined)
  const lookalike = Object.assign(new Blob([blob]), { verifiedId: first.asset.id, name: first.asset.name })
  assert.equal(consumeVerifiedMediaId(lookalike), undefined)
  assert.equal(consumeVerifiedMediaId(blob), first.asset.id)
  assert.equal(consumeVerifiedMediaId(blob), undefined)
  const bytes = new Uint8Array(await file.arrayBuffer())
  bytes[bytes.length - 1] ^= 2
  const damaged = new Blob([bytes])
  await assert.rejects(unpackProject(damaged), /checksum mismatch/i)
  assert.equal(consumeVerifiedMediaId(damaged), undefined)
  const reopened = await unpackProject(file)
  const other = reopened.blobs.get(first.asset.id)!
  assert.notEqual(other, blob)
  assert.equal(consumeVerifiedMediaId(other), first.asset.id)
  assert.equal(consumeVerifiedMediaId(blob), undefined)
})
