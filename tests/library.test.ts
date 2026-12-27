import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { songTemplate } from '../src/domain'
import { audioClip, newProject, newTrack, update } from '../src/domain'
import { currentOnly } from '../src/storage/archive'
import { TempoMap } from '../src/engine/time'
import { processStretch } from '../src/engine/stretch-core'
import { matchPlan, checkIdentity } from '../src/library'
import {
  catalog,
  collect,
  columns,
  folderItem,
  parseTags,
  search,
  validFolderItem,
  waveform,
  type Filter,
  type LibraryRow,
} from '../src/library/catalog'
import { scanSelection } from '../src/library/scan'
import { DirectoryIndex } from '../src/library/directory'
import { catalogAssets, kitId, kitRights, removeKit } from '../src/library/catalog'
import { recordingWave } from '../src/media/pcm'
import { decodeFile } from '../src/media/decode'
import { RATE, PPQ, type Asset, type Entry } from '../src/model'

const pulse = (name: string, index = 130) => {
  const x = new Float32Array(9600)
  x[index] = 0.75
  x[index + 5] = -0.5
  return new File([recordingWave({ rate: RATE, channels: [x] })], name)
}
const first = pulse('Input.wav')
const duplicate = pulse('Renamed.wav')
const other = pulse('Second.wav', 9500)
const asset: Asset = {
  name: 'Oscillator.wav',
  id: 'f'.repeat(64),
  size: 352844,
  channels: 1,
  frames: 44100 * 4,
  rate: 44100,
  codec: 'WAV',
}
const options: Entry = { assetId: asset.id, bpm: 90, key: 11 }
const filter: Filter = { text: '', stars: 0, group: '', favorites: false, ready: false, sort: 'rating' }

test('content-first scan skips unrelated files, recognizes renamed duplicates and discards source data after indexing', async () => {
  const unrelated = new File(['skip me without opening'], 'Private notes.txt')
  unrelated.arrayBuffer = () => {
    throw new Error('Unrelated file was read')
  }
  const broken = new File(['not audio'], 'Bad.mp3')
  const files = [first, duplicate, other, unrelated, broken]
  const progress: number[] = []
  const initial = await scanSelection(
    { files, group: 'Signals', mode: 'index', known: [] },
    { progress: (v) => progress.push(v) },
  )
  assert.equal(initial.media.length, 0)
  assert.equal(initial.entries.length, 2)
  assert.equal(initial.found.length, 3)
  assert.equal(initial.duplicates, 1)
  assert.equal(initial.skipped, 2)
  assert.ok(initial.issues[0].includes('Unsupported file type'))
  assert.equal(initial.found[0].id, initial.found[1].id)
  assert.notEqual(initial.found[0].id, initial.found[2].id)
  assert.ok(progress.every((n, i) => !i || n >= progress[i - 1]))
  assert.equal(progress.at(-1), 1)
  for (const row of initial.entries) {
    assert.ok(validFolderItem(row))
    assert.deepEqual(Object.keys(row).sort(), ['asset', 'entry', 'peaks'])
    assert.equal(row.peaks.length, columns * 2)
    assert.equal(Math.max(...row.peaks), Math.round(0.75 * 32767))
    assert.equal(Math.min(...row.peaks), Math.round(-0.5 * 32767))
  }
  const known = initial.entries.map((e) => e.asset.id)
  const next = await scanSelection({ files: [duplicate, other], group: 'Signals', mode: 'index', known })
  assert.equal(next.entries.length, 0)
  assert.equal(next.duplicates, 2)
  const project = await scanSelection({ files, group: 'Signals', mode: 'collect', known: known.slice(0, 1) })
  assert.equal(project.media.length, 1)
  assert.equal(project.media[0].asset.name, 'Second.wav')
  assert.equal(project.duplicates, 2)
  assert.equal(project.entries.length, 0)
})

test('catalog is path-free and ignores unrelated source comments, validates index shapes, recomputes exact identity on admission', async () => {
  const file = await decodeFile(first, 'Folder/Subfolder/Input.wav')
  file.asset.metadata = { comment: 'Example confidential project annotation', beatsPerMinute: '114.5' }
  const saved = folderItem(file, 'Imported')
  assert.equal(saved.asset.name, 'Input.wav')
  assert.equal(saved.entry.bpm, 114.5)
  assert.equal(saved.asset.metadata, undefined)
  assert.ok(validFolderItem(saved))
  assert.equal(validFolderItem({ ...saved, asset: { ...saved.asset, name: 'folder/name' } }), false)
  assert.equal(validFolderItem({ ...saved, entry: { ...saved.entry, rating: 12 } }), false)
  assert.equal(validFolderItem({ ...saved, peaks: new Int16Array(1) }), false)
  assert.equal(validFolderItem({ ...saved, blob: file.blob }), false)
  assert.equal(validFolderItem({ ...saved, asset: file.asset }), false)
  checkIdentity(saved.asset, file.asset)
  const changed = await decodeFile(other, 'Input.wav')
  assert.throws(() => checkIdentity(saved.asset, changed.asset), /changed/)
  const peak = waveform({
    rate: RATE,
    channels: [new Float32Array(columns).fill(-0.1), new Float32Array(columns).fill(0.9)],
  })
  assert.equal(peak[1], Math.round(0.9 * 32767))
  assert.equal(peak[0], Math.round(-0.1 * 32767))
})

test('scan cancellation aborts before commit and denied persistent storage remains session-only', async () => {
  const controller = new AbortController()
  await assert.rejects(
    scanSelection(
      { files: [first, other], group: 'Local', mode: 'index', known: [] },
      {
        signal: controller.signal,
        progress: (f) => {
          if (f >= 0.5) controller.abort()
        },
      },
    ),
    { name: 'AbortError' },
  )
  const index = new DirectoryIndex()
  await index.open()
  assert.equal(index.snapshot().temporary, true)
  assert.equal(index.snapshot().items.size, 0)
  await index.remove()
})

test('library search is token-based, accent-insensitive, stable under duplicate bytes and preserves earlier rights', () => {
  const s = songTemplate()
  const ids = ['a', 'b', 'c'].map((v) => v.repeat(64))
  collect(s, [...ids, ...ids], 'Sound check', 'Original source')
  collect(s, [ids[1]], 'Different folder', 'Secondary terms')
  assert.equal(s.collection!.length, 3)
  assert.equal(catalog(s, ids[1]).collection, 'Sound check')
  assert.equal(catalog(s, ids[1]).license, 'Original source')
  const tags = parseTags(' White,白, Filtered , WHITE , fíltered, ')
  assert.deepEqual(tags, ['White', '白', 'Filtered'])
  const rows: LibraryRow[] = s.collection!.map((e, i) => ({
    entry: { ...e, tags, rating: i + 2, favorite: i > 0, bpm: 90 + i * 4, key: 1 },
    asset: { ...asset, name: ['Écho 12.wav', 'Echo 2.wav', 'Archived.wav'][i], id: e.assetId },
    available: i < 2,
    collected: i === 1,
  }))
  assert.equal(
    search(rows, { ...filter, text: 'echo FILTERED 白 c# check', sort: 'name' })[0].asset.name,
    'Echo 2.wav',
  )
  assert.equal(search(rows, { ...filter, favorites: true, ready: true })[0].asset.name, 'Echo 2.wav')
  assert.equal(search(rows, { ...filter, bpm: 98, stars: 4 })[0].asset.name, 'Archived.wav')
  assert.equal(search(rows, { ...filter, key: 2 }).length, 0)
})

test('tone and BPM matched insertion is sample-rate aware, targets the key active at the cursor and renders actual samples', () => {
  const song = songTemplate()
  song.keys = [
    { tick: 0, fifths: 4, minor: false },
    { tick: PPQ * 2, fifths: 0, minor: false },
  ]
  const plain = matchPlan(song, asset, options, RATE, { tempo: false, key: false })
  assert.equal(plain.shifted, false)
  assert.equal(plain.frames, RATE * 4)
  const target = matchPlan(song, asset, options, RATE, { tempo: true, key: true })
  assert.equal(target.root, 0)
  assert.equal(target.options.semitones, 1)
  assert.equal(target.options.length, 44100 * 3)
  assert.equal(target.frames, RATE * 3)
  const x = Float32Array.from(
    { length: asset.frames },
    (_, i) => 0.18 * Math.sin((i * 2 * Math.PI * 493.8833) / asset.rate),
  )
  const kernel = readFileSync('node_modules/signalsmith-stretch/SignalsmithStretch.mjs', 'utf8')
  const pcm = processStretch(
    kernel,
    { rate: asset.rate, channels: [x, x.map((v) => -v)] },
    { ...target.options, quality: 'studio' },
  )
  const [left, right] = pcm.channels
  assert.equal(left.length, 132300)
  assert.ok(left.every((v, i) => v === -right[i]))
  const crossings: number[] = []
  for (let i = 11025; i < 121275; i++)
    if (left[i] >= 0 && left[i - 1] < 0) crossings.push(i - left[i] / (left[i] - left[i - 1]))
  const measured = ((crossings.length - 1) * 44100) / (crossings.at(-1)! - crossings[0])
  assert.ok(Math.abs(measured - 523.251) < 0.5)
})

test('tempo-aware matching integrates ramps and steps with sub-sample native anchors, and caps preview duration', () => {
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 70, ramp: true },
    { tick: 4 * PPQ, bpm: 140 },
    { tick: 7 * PPQ, bpm: 90 },
  ]
  song.keys = [{ tick: 0, fifths: -3, minor: true }]
  const long = { ...asset, frames: 44100 * 29 }
  const map = new TempoMap(song.tempo)
  const start = 13654
  const plan = matchPlan(song, long, options, start, { tempo: true, key: true })
  assert.equal(plan.root, 0)
  assert.ok(plan.options.anchors.length > 10)
  const tick = map.frameToTick(start)
  const projectFrame = (native: number) => map.exactFrame(tick + ((native / 44100) * PPQ * 90) / 60) - start
  for (const p of plan.options.anchors)
    assert.ok(Math.abs((projectFrame(p.source) * 44100) / RATE - p.frame) <= 0.5000001)
  assert.equal(plan.frames, Math.round(projectFrame(long.frames)))
  const preview = matchPlan(song, long, options, start, { tempo: true, key: true }, true)
  assert.ok(preview.frames <= RATE * 12 && preview.sourceFrames <= 44100 * 12)
  assert.throws(() => matchPlan(song, long, { ...options, bpm: 1 }, 0, { tempo: true, key: false }), /speed/)
})

test('removing optional kit entries preserves active clip and instrument sources, history originals and unrelated user audio', () => {
  const generated = ['a', 'b', 'c'].map((v) => ({
    ...asset,
    id: v.repeat(64),
    metadata: { mixelryKit: kitId },
  }))
  const raw = { ...asset, id: 'd'.repeat(64) }
  const assets = Object.fromEntries([...generated, raw].map((a) => [a.id, a]))
  const song = songTemplate()
  collect(
    song,
    generated.map((a) => a.id),
    'Studio hits',
    kitRights,
  )
  collect(song, [raw.id], 'User')
  const t = newTrack('audio', 'Original')
  t.clips = [audioClip(generated[0])]
  const sampler = newTrack('instrument', 'Sampler')
  sampler.instrument = {
    type: 'sampler',
    params: {},
    zones: [{ root: 60, low: 60, high: 60, assetId: generated[1].id }],
  }
  song.tracks.push(t, sampler)
  const project = { ...newProject(song), assets }
  const u = { project, song }
  assert.equal(catalogAssets(u).length, 4)
  u.song = update(song, (s) => removeKit(s, assets))
  assert.deepEqual(u.song.collection, [{ assetId: raw.id, collection: 'User' }])
  assert.deepEqual(
    catalogAssets(u).map((a) => a.id),
    [generated[0].id, generated[1].id, raw.id],
  )
  assert.equal(catalogAssets(u, true).length, 4)
  const lean = currentOnly({ ...newProject(u.song), assets })
  assert.deepEqual(Object.keys(lean.assets), [generated[0].id, generated[1].id, raw.id])
  assert.equal(Object.keys(project.assets).length, 4)
  assert.equal(song.collection!.length, 4)
})
