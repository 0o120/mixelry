import assert from 'node:assert/strict'
import test from 'node:test'
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { audioClip, fx, newProject, newTrack, songTemplate } from '../src/domain'
import { hashBlob } from '../src/storage/hash'
import { validateProject } from '../src/storage/validate'
import { batchInputs } from '../src/media/batch/inputs'
import { readManifest, compareBatch, type Reference } from '../src/media/batch/compare'
import {
  makeMatrix,
  outputColumns,
  rangeRows,
  planBatch,
  pair,
  resolveCells,
  toggleCells,
} from '../src/media/batch/matrix'
import { validMatrices } from '../src/media/batch/state'
import { verifyBatch } from '../src/media/batch/verify'
import { windowFor, printSong } from '../src/media/window'
import { renderFile } from '../src/media/render'
import { defaults, planDelivery } from '../src/media/delivery'
import { decodeFile } from '../src/media/decode'

test('ordinary master inputs isolate before a stateless mid-song seek, even beyond the first render block', async () => {
  const s = songTemplate()
  const asset = {
    id: 'wave',
    name: 'A',
    rate: s.rate,
    frames: 110000,
    channels: 2,
    codec: 'float',
    size: 880000,
  }
  s.tracks = [newTrack('audio', 'One'), newTrack('audio', 'Two')]
  for (const t of s.tracks) t.clips = [audioClip(asset)]
  const samples = Float32Array.from({ length: asset.frames }, (_, i) => ((i % 151) - 75) / 512)
  const sources = { wave: { channels: [samples, samples.map((v) => -v)], rate: s.rate } }
  const range = { start: 38217, end: 80314 }
  const plan = planDelivery(
    s,
    {
      mode: 'buses',
      ids: [],
      name: 'Partial',
      span: 'selection',
      range,
      tails: false,
      artist: '',
      title: '',
      cue: false,
    },
    { ...defaults, bits: 32 },
    sources,
  )
  for (const output of plan.files) {
    const src = await renderFile(s, sources, output.options)
    const data = await decodeFile(src.blob, output.name)
    assert.equal(data.asset.frames, range.end - range.start)
    assert.ok(data.pcm.channels[0].every((v, i) => v === samples[range.start + i]))
    assert.ok(data.pcm.channels[1].every((v, i) => v === -samples[range.start + i]))
  }
})

function fixture() {
  const song = songTemplate('Batch')
  const voice = newTrack('audio', 'Lead')
  const drums = newTrack('audio', 'Kit')
  const keys = newTrack('audio', 'Keys')
  const bus = newTrack('bus', 'Bus')
  const room = newTrack('return', 'Plate')
  const asset = {
    id: '1'.repeat(64),
    name: 'Signal',
    frames: 96000,
    rate: 48000,
    size: 768000,
    channels: 2,
    codec: 'float',
  }
  for (const t of [voice, drums, keys]) t.clips = [audioClip(asset)]
  voice.sends = [{ to: room.id, db: -20, pre: false }]
  room.effects = [fx('delay')]
  keys.output = bus.id
  bus.effects = [{ ...fx('compressor'), sidechain: voice.id }]
  song.tracks = [voice, drums, keys, bus, room]
  song.markers = Array.from({ length: 12 }, (_, i) => ({ id: 'region' + i, name: 'R' + i, frame: i * 8000 }))
  const m = makeMatrix(song)
  const rows = rangeRows(song),
    cols = outputColumns(song)
  return { song, voice, drums, keys, bus, room, m, rows, cols, asset }
}

test('12 rows × 5 selections produce 17 deterministic prints and retain source assignments after a rename', () => {
  const { song, m, cols, rows, voice } = fixture()
  const outputs = cols.filter((c) => c.point === 'track')
  m.cells = rows.slice(2).flatMap((row, i) => outputs.slice(0, i < 5 ? 2 : 1).map((c) => pair(row, c)))
  m.before = 1
  m.after = 3
  m.rate = 44100
  const first = planBatch(song, [m])
  assert.equal(first.files.length, 17)
  assert.equal(new Set(first.files.map((f) => f.matrix!.key)).size, 17)
  assert.equal(first.files[0].start, 0)
  assert.equal(first.files[2].start, 8000 - 48)
  assert.equal(first.files[2].end, 16000 + 144)
  assert.equal(first.files.at(-1)!.options.tail, true)
  for (const f of first.files) {
    const w = windowFor(printSong(song, f.options), f.options, {})
    assert.equal(f.frames, w.frames)
  }
  voice.name = 'New leader'
  const again = planBatch(song, [m])
  assert.deepEqual(
    again.files.map((f) => f.matrix!.key),
    first.files.map((f) => f.matrix!.key),
  )
  assert.match(again.files[0].name, /New leader/)
  song.tracks.shift()
  assert.throws(() => planBatch(song, [m]), /missing range or output/)
  const { stale } = resolveCells(m, rows, outputColumns(song))
  assert.equal(stale.length, 12)
  m.cells = toggleCells(m.cells, stale, false)
  assert.equal(planBatch(song, [m]).files.length, 5)
  song.markers.shift()
  assert.throws(() => planBatch(song, [m]), /missing range/)
})
test('nested regions, repeated names, stale targets and unsafe filenames require explicit resolution', () => {
  const { song, m, cols } = fixture()
  song.markers = [
    { id: 'b', name: '..\\Unsafe?', frame: 303, end: 1031 },
    { id: 'c', name: '..\\Unsafe?', frame: 303 },
    { id: 'd', name: 'Last', frame: 512 },
  ]
  const rows = rangeRows(song)
  assert.deepEqual(
    rows.slice(2).map((r) => [r.start, r.end]),
    [
      [0, 303],
      [303, 1031],
      [303, 512],
      [512, 96000],
    ],
  )
  m.cells = rows.slice(3, 5).map((r) => pair(r, cols[0]))
  m.pattern = '{range}'
  assert.throws(() => planBatch(song, [m]), /Duplicate/)
  m.pattern = '{range} - {error}'
  assert.throws(() => planBatch(song, [m]), /Unknown naming token/)
  m.pattern = '{index} - {range}'
  const batch = planBatch(song, [m])
  assert.ok(batch.files.every((f) => !/[\\/?]/.test(f.name)))
  const next = { ...m, id: 'other' }
  assert.throws(() => planBatch(song, [m, next]), /Duplicate/)
  next.enabled = false
  assert.equal(planBatch(song, [m, next]).files.length, 2)
  m.cells.push(m.cells[0])
  assert.equal(validMatrices([m]), false)
})
test('portable project validation rejects malformed jobs but retains missing targets for review', () => {
  const { song, m, asset } = fixture()
  const p = newProject(song)
  p.assets[asset.id] = asset
  song.renderSets = [m]
  m.cells[0].output = 'track:missing'
  validateProject(p)
  for (const change of [
    { id: '' },
    { format: 'midi' },
    { cells: null },
    { before: Infinity },
    { rate: 1 },
    { selection: { start: 100, end: 50 } },
    { cells: [{ ...m.cells[0], row: 'selection' }] },
    { cells: [{ ...m.cells[0], output: 'master-bypass' }] },
  ]) {
    song.renderSets = [Object.assign({}, m, change)]
    assert.throws(() => validateProject(p))
  }
})
test('revision comparison follows sends, keys, modulation, layer outputs and pre-roll while independent dry outputs remain clean', () => {
  const { song, m, rows, cols, voice, drums, keys, room } = fixture()
  m.cells = cols.map((c) => pair(rows[3], c))
  const old = planBatch(song, [m])
  const signed = batchInputs(song, old.files)
  const ref: Reference = {
    revision: 'A',
    partial: false,
    files: old.files.map((f, i) => ({
      key: f.matrix!.key,
      name: f.name,
      inputs: signed[i],
      start: f.start,
      end: f.end,
      frames: f.frames,
      rate: 48000,
      channels: 2,
      sha256: 'a'.repeat(64),
      bytes: 100,
    })),
  }
  const statuses = () => {
    const next = planBatch(song, [m])
    batchInputs(song, next.files).forEach((sig, i) => {
      next.files[i].matrix!.inputs = sig
    })
    const compared = compareBatch(next, ref)
    return Object.fromEntries(
      next.files.map((f, i) => [f.matrix!.point + ' ' + f.matrix!.source, compared.changes[i]]),
    )
  }
  voice.color = '#ffffff'
  voice.notes = 'UI notes'
  assert.ok(Object.values(statuses()).every((v) => v === 'Unchanged'))
  voice.clips[0].gainDb = -1
  const check = statuses()
  for (const key of ['mix Full mix', 'input Lead', 'track Plate', 'input Plate', 'input Bus', 'track Bus'])
    assert.equal(check[key], 'Changed', key)
  for (const key of ['input Kit', 'dry Keys', 'dry Kit', 'track Keys'])
    assert.equal(check[key], 'Unchanged', key)
  const second = planBatch(song, [m])
  const targetInputs = () =>
    batchInputs(song, second.files)[
      second.files.findIndex((f) => f.matrix!.source === 'Kit' && f.matrix!.point === 'track')
    ]
  drums.automation = [
    { param: 'gainDb', points: [], mod: { trackId: keys.id, source: 'follower', depth: 1 } },
  ]
  const before = targetInputs()
  keys.gainDb = 4
  assert.notEqual(targetInputs(), before)
  const midi = newTrack('instrument', 'MIDI source')
  const dest = newTrack('instrument', 'Instrument')
  dest.midiInput = { trackId: midi.id, transpose: 0, velocity: 1 }
  song.tracks.push(midi, dest)
  dest.instrument!.layers = [{ type: 'drums', params: {}, outputs: { '36': room.id } }]
  const roomHash = () =>
    batchInputs(song, second.files)[second.files.findIndex((f) => f.matrix!.source === 'Plate')]
  const a = roomHash()
  midi.gainDb = 8
  assert.notEqual(roomHash(), a)
  const b = roomHash()
  song.tempo[0].bpm = 105
  assert.notEqual(roomHash(), b)
})
test('delivery check streams ZIP and ZIP64, catches missing and changed bytes, rejects duplicate keys and unrelated input', async () => {
  const audio = new File([new Uint8Array([0, 3, 5, 9])], 'one.wav')
  const track = {
    name: audio.name,
    bytes: audio.size,
    sha256: await hashBlob(audio),
    start: 0,
    end: 1,
    report: { rate: 48000, channels: 2, frames: 1 },
    matrix: { key: 'one', inputs: '0'.repeat(64) },
  }
  const report = { mode: 'matrix', batchVersion: 1, revision: 'rev1', files: [track] }
  const json = new File([JSON.stringify(report)], 'Render report.json')
  const original = [json, audio]
  for (const zip64 of [true, false]) {
    const zip = new ZipWriter(new BlobWriter(), {
      level: 0,
      useWebWorkers: false,
      zip64,
      bufferedWrite: false,
    })
    for (const f of original) await zip.add(f.name, new BlobReader(f))
    const archive = new File([await zip.close()], 'delivery.zip')
    const ref = await verifyBatch([archive])
    assert.equal(ref.files[0].issue, undefined)
    await assert.rejects(verifyBatch([new File([archive.slice(0, -8)], 'short.zip')]))
  }
  assert.equal((await verifyBatch([json])).files[0].issue, 'Missing file')
  assert.equal(
    (await verifyBatch([json, new File([new Uint8Array([0, 4, 5, 9])], audio.name)])).files[0].issue,
    'Content mismatch',
  )
  assert.throws(() => readManifest({ ...report, files: [track, track] }))
  await assert.rejects(verifyBatch([...original, audio]))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(verifyBatch(original, { signal: controller.signal }), { name: 'AbortError' })
})

test('stateful dependencies retain the full past without invalidating earlier ranges for later clips, including lookahead and printed tails', async () => {
  const { song, asset, voice, drums, keys, room, bus, m } = fixture()
  const section = 23999
  const carrier = Float32Array.from(
    { length: asset.frames },
    (_, i) => 0.37 * Math.cos(i * 0.014) + 0.02 * Math.sin(i * 0.05),
  )
  const pcm = { [asset.id]: { rate: asset.rate, channels: [carrier, carrier.map((x) => -x)] } }
  const c = audioClip(asset, section * 2)
  c.length = section
  voice.clips = [c]
  keys.gainDb = -8
  drums.gainDb = -18
  bus.effects[0].params.threshold = -35
  const echo = fx('reverb')
  echo.wet = 1
  echo.params.decay = 0.5
  room.effects = [echo]
  const limiter = fx('limiter')
  Object.assign(limiter.params, { lookahead: 4, threshold: -14 })
  song.master.effects = [limiter]
  song.markers = Array.from({ length: 4 }, (_, i) => ({
    id: 'part' + i,
    name: 'Part ' + i,
    frame: i * section,
    end: (i + 1) * section,
  }))
  const rows = rangeRows(song).slice(2)
  const outputs = outputColumns(song).filter((o) => o.point === 'mix' || o.point === 'input')
  m.cells = rows.flatMap((r) => outputs.map((o) => pair(r, o)))
  const draft = (gain: number) => {
    c.gainDb = gain
    const plan = planBatch(song, [m], pcm)
    return { files: plan.files, hashes: batchInputs(song, plan.files) }
  }
  for (const rate of [44100, 48000, 88200, 96000]) {
    m.rate = rate
    const a = draft(0),
      b = draft(-33)
    for (const [i, file] of a.files.entries()) {
      const earlier = file.end <= section * 2
      const independent = file.matrix?.source === 'Kit'
      const boundary = earlier && file.end === section * 2
      if (independent || (earlier && (!boundary || rate % 48000 === 0)))
        assert.equal(a.hashes[i], b.hashes[i], rate + ' ' + file.name)
      else if (!earlier) assert.notEqual(a.hashes[i], b.hashes[i], rate + ' ' + file.name)
    }
    const before = a.files.find((f) => f.matrix?.point === 'mix' && f.end === section * 2)!
    const options = { ...before.options, tail: true }
    c.gainDb = 0
    const included = await renderFile(song, pcm, options)
    c.gainDb = -33
    const changed = await renderFile(song, pcm, options)
    assert.equal(await hashBlob(included.blob), await hashBlob(changed.blob))
    assert.ok(included.report.frames > before.frames)
  }
  m.rate = 48000
  const prior = draft(0)
  c.start--
  const now = draft(0)
  const index = prior.files.findIndex((f) => f.matrix?.point === 'mix' && f.end === section * 2)
  assert.notEqual(prior.hashes[index], now.hashes[index], 'one-frame overlap must not be skipped')
  c.start++
  const generator = newTrack('instrument', 'Synth')
  song.tracks.push(generator)
  const full = draft(0)
  assert.notEqual(full.hashes[0], draft(-3).hashes[0], 'synth paths retain unknown history')
})

test('ordered sample intervals include long overlaps and both sides of a gain change in a dense matrix', () => {
  const { song, m, voice, asset } = fixture()
  song.tracks = [voice]
  voice.sends = []
  const count = 200
  voice.clips = Array.from({ length: count }, (_, i) => ({
    ...audioClip(asset, 100 * i),
    length: i === 0 ? count * 100 : 100,
  }))
  song.markers = Array.from({ length: count }, (_, i) => ({
    id: 'r' + i,
    name: String(i),
    frame: i * 100,
    end: (i + 1) * 100,
  }))
  const column = outputColumns(song)[0]
  m.cells = rangeRows(song)
    .slice(2)
    .map((r) => pair(r, column))
  m.tails = false
  const signatures = () => batchInputs(song, planBatch(song, [m]).files)
  const base = signatures()
  voice.clips[140].gainDb = -9
  assert.deepEqual(
    signatures().flatMap((v, i) => (v === base[i] ? [] : [i])),
    [140],
  )
  voice.clips[0].gainDb = 3
  assert.ok(signatures().every((v, i) => v !== base[i]))
})

test('revision checks match a complete 17-file render including a keyed bus, a shared return, silence and a long tail', async () => {
  const { song, voice, keys, room, bus, drums, asset, m } = fixture()
  const part = 8000
  const sample = Float32Array.from(
    { length: asset.frames },
    (_, i) => 0.32 * Math.sin(i * 0.075) + 0.09 * Math.cos(i * 0.121),
  )
  const pcm = { [asset.id]: { rate: 48000, channels: [sample, sample.map((x) => -0.78 * x)] } }
  const phrase = audioClip(asset, 5 * part)
  phrase.length = part
  voice.clips = [phrase]
  for (const t of [keys, drums]) {
    t.gainDb = -11
    t.clips = [{ ...audioClip(asset, part), length: 11 * part }]
  }
  keys.sends = [{ to: room.id, db: -10, pre: false }]
  room.effects = [fx('reverb')]
  room.effects[0].wet = 1
  room.effects[0].params.decay = 1.2
  bus.effects[0].params.threshold = -37
  const cols = outputColumns(song).filter((c) => c.point === 'mix' || c.point === 'input')
  assert.deepEqual(
    cols.map((c) => c.label),
    ['Full mix', 'Lead', 'Kit', 'Bus', 'Plate'],
  )
  const rows = rangeRows(song).slice(2)
  const cells = [[2], [2], [0], [1], [2], [0, 1, 2, 3, 4], [3, 4], [2], [2], [2], [2], [4]]
  m.cells = rows.flatMap((row, i) => cells[i].map((j) => pair(row, cols[j])))
  const render = async () => {
    const { files } = planBatch(song, [m], pcm)
    assert.equal(files.length, 17)
    const signatures = batchInputs(song, files)
    const actual: string[] = []
    for (const f of files) {
      const printed = await renderFile(song, pcm, f.options)
      assert.equal(printed.report.frames, f.frames)
      actual.push(await hashBlob(printed.blob))
    }
    return { files, signatures, actual }
  }
  const a = await render()
  phrase.gainDb = -18
  const b = await render()
  assert.ok(b.files.at(-1)!.frames > part)
  const changed = (x: string[], y: string[]) =>
    b.files.flatMap((f, i) => (x[i] === y[i] ? [] : [f.start / part + ' ' + f.matrix!.source]))
  const audible = changed(a.actual, b.actual)
  assert.deepEqual(audible, ['5 Full mix', '5 Lead', '5 Bus', '5 Plate', '6 Bus', '6 Plate', '11 Plate'])
  assert.deepEqual(changed(a.signatures, b.signatures), audible)
})
