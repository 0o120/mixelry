import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { rebase } from '../src/analysis/musical/tuning'
import { reconcileLinks } from '../src/arrange'
import { audioClip, commit, head, newProject, newTrack, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { waveHeader } from '../src/media/pcm'
import { RATE, type AudioClip, type MediaFile, type StretchSource } from '../src/model'
import { addSources } from '../src/separation/project'
import { packProject, unpackProject } from '../src/storage'
import { currentOnly, envelope, headerFor } from '../src/storage/archive'
import { checkStretchGeometry } from '../src/storage/stretch'
import { checkJSON, checkRevision, validateProject } from '../src/storage/validate'
import { printedClip, resized, stretchRoot } from '../src/stretch-edit'

function audio(frames: number, marker: number, rate = 44100): MediaFile {
  const channels = 3
  const header = waveHeader({ channels, rate, frames, bits: 32 })
  const samples = new Uint8Array(frames * 4 * channels)
  const data = new DataView(samples.buffer)
  data.setFloat32(marker * 4, 0.125, true)
  data.setFloat32(samples.byteLength - 4, -0.25, true)
  const id = createHash('sha256').update(header).update(samples).digest('hex')
  const blob = new Blob([header, samples])
  return {
    asset: {
      id,
      size: blob.size,
      name: 'Impulse ' + marker + '.wav',
      channels,
      rate,
      frames,
      bits: 32,
      codec: 'wav',
    },
    blob,
    pcm: { rate, channels: [] },
  }
}
function fixture() {
  const root = audio(4096, 13)
  const length = 5193
  const printed = audio(Math.round((length * root.asset.rate) / RATE), 19)
  const other = audio(printed.asset.frames, 21)
  const files = [root, printed, other]
  const song = songTemplate('Duration')
  const track = newTrack('audio', 'Timing')
  track.clips = [audioClip(other.asset)]
  song.tracks = [track]
  const first = newProject(song)
  first.assets = Object.fromEntries(files.map((f) => [f.asset.id, f.asset]))
  const chosen = structuredClone(song)
  const clip = audioClip(printed.asset, 321)
  const source: StretchSource = {
    assetId: root.asset.id,
    rendered: printed.asset.id,
    renderedLength: length,
    offset: 100.25,
    speed: 1.125,
    length: 3200,
    warp: [
      { frame: 0, source: 100.25 },
      { frame: 1317.5, source: 903.125 },
      { frame: 3200, source: 3333.5 },
    ],
  }
  clip.length = length
  clip.channel = 2
  clip.channelRight = 0
  clip.reverse = true
  clip.stretchSource = source
  chosen.tracks[0].clips = [clip]
  const project = commit(first, chosen, 'Stretch clip')
  const blobs = new Map(files.map((f) => [f.asset.id, f.blob]))
  return { root, printed, other, clip, source, project, blobs }
}

test('portable clips keep transposition, formant and pitch points and reject malformed clip timing', async () => {
  const { project, blobs, clip, source } = fixture()
  source.pitch = {
    semitones: -4.25,
    formant: 0,
    points: [
      { at: 0.25, semitones: -4 },
      { at: 0.75, semitones: 7.12 },
    ],
  }
  const result = await unpackProject(await packProject(project, blobs, false))
  assert.deepEqual(head(result.project).song.tracks[0].clips[0], clip)
  source.pitch.semitones = 30
  assert.throws(() => validateProject(project), /stretch pitch/)
  source.pitch.semitones = 1
  source.pitch.points![1].at = 0.25
  assert.throws(() => validateProject(project), /stretch pitch point/)
  delete source.pitch
  for (const invalid of [0, -1, Number.MAX_VALUE]) {
    clip.linkedStretch = invalid
    assert.throws(() => validateProject(project), /linked stretch/)
  }
})

function phaseFixture(rate: number, length: number, frames: number, phase?: number) {
  const original = audio(8192, 3, rate)
  const printed = audio(frames, 1, rate)
  const song = songTemplate('Fractional native window')
  const track = newTrack('audio', 'Handles')
  const clip = audioClip(printed.asset, 5)
  // The clip can be trimmed inside the render. Its current source offset
  // and the original cut need not equal the retained render's first phase.
  const trim = length > 100 ? 40 : 0
  clip.offset = (phase ?? 0) + (trim * rate) / RATE
  clip.length = length - trim
  const source: StretchSource = {
    assetId: original.asset.id,
    rendered: printed.asset.id,
    renderedLength: length,
    ...(phase === undefined ? {} : { renderOffset: phase }),
    length: 2600,
    offset: 83.125,
    speed: 1,
  }
  clip.stretchSource = source
  track.clips = [clip]
  song.tracks = [track]
  const project = commit(newProject(), song, 'Expose native handles')
  const files = [original, printed]
  project.assets = Object.fromEntries(files.map((f) => [f.asset.id, f.asset]))
  const blobs = new Map(files.map((f) => [f.asset.id, f.blob]))
  return { project, blobs, clip, source }
}

test('Fractional native render handles survive current-only transfers, including legacy missing phase and half-sample ties', async () => {
  // 3,200 project frames are an exact native frame count at all three
  // rates. A 3,207-frame render at 44.1 kHz has a fractional tail of .43125.
  const cases: [number, number, number, number, number][] = [
    // rate, project length, unshifted frames, quarter phase, half phase
    [44100, 3200, 2940, 2940, 2941],
    [44100, 3207, 2946, 2947, 2947],
    [48000, 3200, 3200, 3200, 3201],
    [96000, 3200, 6400, 6400, 6401],
    [8000, 1, 1, 1, 1],
  ]
  for (const [rate, length, zero, quarter, half] of cases) {
    for (const [phase, frames] of [
      [undefined, zero],
      [0, zero],
      [0.25, quarter],
      [0.5, half],
    ] as const) {
      const { project, blobs, clip } = phaseFixture(rate, length, frames, phase)
      const saved = await unpackProject(await packProject(project, blobs, false))
      assert.equal(saved.project.revisions.length, 1)
      assert.equal(head(saved.project).parent, null)
      const copy = head(saved.project).song.tracks[0].clips[0] as AudioClip
      assert.deepEqual(copy, clip)
      assert.equal(Object.hasOwn(copy.stretchSource!, 'renderOffset'), phase !== undefined)
      assert.equal(saved.project.assets[copy.assetId].frames, frames)
      if (copy.length !== length) assert.equal(stretchRoot(copy), copy)
      const full = { ...copy, offset: phase ?? 0, length }
      const root = stretchRoot(full)
      assert.equal(root.assetId, copy.stretchSource!.assetId)
      assert.equal(root.offset, 83.125)
      assert.equal(root.length, 2600)
      const reprinted = printedClip(full, root, copy.assetId, phase)
      assert.equal(reprinted.offset, phase ?? 0)
      assert.equal(reprinted.stretchSource!.renderOffset ?? 0, phase ?? 0)
      assert.equal(saved.blobs.size, 2)
      for (const [id, blob] of blobs)
        assert.deepEqual(await saved.blobs.get(id)?.arrayBuffer(), await blob.arrayBuffer())
    }
  }
})

test('Render phase must be finite and below one sample, with a matching native shape and live render digest', () => {
  for (const [rate, native] of [
    [44100, 2940],
    [48000, 3200],
    [96000, 6400],
  ]) {
    const { project, source, clip } = phaseFixture(rate, 3200, native + 1, 0.5)
    validateProject(project)
    source.renderOffset = 1 - Number.EPSILON
    validateProject(project)
    for (const invalid of [
      -1,
      -Number.EPSILON,
      1,
      1.25,
      NaN,
      Infinity,
      -Infinity,
      null,
      '0.5',
      true,
      {},
      [],
    ]) {
      Object.assign(source, { renderOffset: invalid })
      assert.throws(() => checkRevision(head(project), project.assets), /stretch render offset/)
    }
    source.renderOffset = 0.25
    assert.throws(() => validateProject(project), /stretch render shape/)
    delete source.renderOffset
    assert.throws(() => validateProject(project), /stretch render shape/)
    source.renderOffset = 0.5
    clip.assetId = source.assetId
    assert.throws(() => validateProject(project), /stale stretch render/)
    assert.throws(
      () => validateProject(phaseFixture(rate, 3200, native, 0.5).project),
      /stretch render shape/,
    )
  }
})

test('Both portable readers reject a modified render phase even with an updated manifest checksum', async () => {
  const { project, blobs } = phaseFixture(44100, 3200, 2941, 0.5)
  const current = currentOnly(project)
  const payload = Object.keys(current.assets)
    .sort()
    .map((id) => blobs.get(id)!)
  for (const version of [1, 2] as const) {
    const [header, bytes] = envelope(current, false, version)
    const original = await unpackProject(new Blob([header, bytes, ...payload]))
    assert.deepEqual(original.project, current)
    const json = new TextDecoder().decode(bytes)
    const changed = json.replace('"renderOffset":0.5', '"renderOffset":0.4')
    assert.notEqual(changed, json)
    const rebuilt = headerFor(new TextEncoder().encode(changed), header.slice(0, 8), version)
    await assert.rejects(unpackProject(new Blob([...rebuilt, ...payload])), /stretch render shape/)
  }
})

test('Full and current-only archives in both layouts retain the native root and exact warp for a rendered clip', async () => {
  const { root, printed, other, source, project, blobs } = fixture()
  const ids = new Set<string>()
  checkJSON(head(project), ids)
  assert.deepEqual(ids, new Set([root.asset.id, printed.asset.id]))
  for (const full of [true, false]) {
    const saved = full ? project : currentOnly(project)
    const keys = Object.keys(saved.assets).sort()
    assert.equal(keys.includes(other.asset.id), full)
    const payload = keys.map((id) => blobs.get(id)!)
    for (const version of [1, 2] as const) {
      const [header, manifest] = envelope(saved, full, version)
      const restored = await unpackProject(new Blob([header, manifest, ...payload]))
      assert.deepEqual(restored.project, saved)
      assert.deepEqual([...restored.blobs.keys()], keys)
      for (const file of [root, printed])
        assert.deepEqual(
          await restored.blobs.get(file.asset.id)?.arrayBuffer(),
          await file.blob.arrayBuffer(),
        )
      if (!full) {
        const text = new TextDecoder().decode(manifest)
        const stale = text.replace(
          '"rendered":"' + source.rendered + '"',
          '"rendered":"' + source.assetId + '"',
        )
        assert.notEqual(stale, text)
        const rebuilt = headerFor(new TextEncoder().encode(stale), header.slice(0, 8), version)
        await assert.rejects(unpackProject(new Blob([...rebuilt, ...payload])), /stale stretch render/)
      }
    }
    const archive = await packProject(project, blobs, full)
    assert.deepEqual((await unpackProject(archive)).project, saved)
  }
  blobs.delete(root.asset.id)
  await assert.rejects(packProject(project, blobs, false), /Missing or incomplete media/)
  blobs.set(root.asset.id, new Blob([new Uint8Array(root.asset.size)]))
  await assert.rejects(packProject(project, blobs, false), /checksum mismatch/)
})

test('A stretch source stays reachable inside a playlist, frozen track or live slot after a non-destructive trim', async () => {
  for (const location of ['playlist', 'frozen', 'live']) {
    const { root, printed, clip, project, blobs } = fixture()
    const song = head(project).song
    const t = song.tracks[0]
    t.clips = []
    clip.offset = 42.5
    clip.length -= 215
    if (location === 'playlist') t.playlists = [{ id: 'alt', name: 'Alt', clips: [clip] }]
    if (location === 'frozen') t.frozen = { kind: 'audio', clips: [clip], effects: [], automation: [] }
    if (location === 'live')
      song.liveSets = [
        {
          id: 'set',
          name: 'Set',
          scenes: [
            {
              id: 'scene',
              name: 'Live',
              cells: [
                {
                  id: 'slot',
                  trackId: t.id,
                  clips: [clip],
                  mode: 'once',
                  loop: false,
                  cycles: 1,
                  gainDb: 0,
                },
              ],
            },
          ],
        },
      ]
    const restored = await unpackProject(await packProject(project, blobs, false))
    assert.deepEqual(head(restored.project).song, song)
    assert.deepEqual(new Set(restored.blobs.keys()), new Set([root.asset.id, printed.asset.id]))
    clip.assetId = root.asset.id
    assert.throws(() => validateProject(project), /stale stretch render/)
  }
})

test('Stretch metadata rejects stale renders, absent originals, invalid maps and incompatible native shapes', () => {
  const bad: Partial<StretchSource>[] = [
    { rendered: 'x' },
    { assetId: 'd'.repeat(64) },
    { length: 0 },
    { length: 0.5 },
    { speed: 0 },
    { speed: Infinity },
    { speed: -1 },
    { speed: 1025 },
    { offset: 4097 },
    { offset: -1 },
    { renderedLength: 5193.5 },
    { renderedLength: 0 },
    { renderedLength: 2500 },
    { warp: [{ frame: 0, source: 100 }] },
    {
      warp: [
        { frame: 1, source: 100 },
        { frame: 3200, source: 3500 },
      ],
    },
    {
      warp: [
        { frame: 0, source: 100 },
        { frame: 3201, source: 3000 },
      ],
    },
    {
      warp: [
        { frame: 0, source: 100 },
        { frame: 3200, source: 5000 },
      ],
    },
    {
      warp: [
        { frame: 0, source: 100 },
        { frame: 100, source: 2500 },
        { frame: 3200, source: 1500 },
      ],
    },
    {
      warp: [
        { frame: 0, source: 100 },
        { frame: 1600, source: 2000 },
        { frame: 1600, source: 2400 },
        { frame: 3200, source: 3100 },
      ],
    },
    { warp: undefined, offset: 4095.99, length: 1, speed: 0.01 },
  ]
  for (const patch of bad) {
    const { source, project } = fixture()
    Object.assign(source, patch)
    assert.throws(() => validateProject(project), /Invalid mixelry project/)
  }
  for (const patch of [
    { rate: 48000 },
    { channels: 2 },
    { channels: 0, rate: 48000, metadata: { pictureKind: 'video' } },
  ]) {
    const { root, project } = fixture()
    Object.assign(root.asset, patch)
    assert.throws(() => validateProject(project), /stretch render shape|no audio channels/)
  }
  const { project, clip, other } = fixture()
  clip.assetId = other.asset.id
  assert.throws(() => validateProject(project), /stale stretch render/)
})

const rates = [
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000,
  768000,
]
test('Edit preflight accepts whole imports at mixed rates, fractional warp tails, half-frame ties and one-frame files', () => {
  const template = audio(31, 3).asset
  for (const rate of rates) {
    for (const frames of [
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      13,
      15,
      16,
      17,
      31,
      32,
      33,
      147,
      159,
      160,
      161,
      511,
      512,
      513,
      1001,
      4095,
      4096,
      4097,
      65537,
      rate - 1,
      rate + 1,
    ]) {
      const asset = { ...template, rate, frames }
      const clip = audioClip(asset)
      checkStretchGeometry(clip, asset)
      checkStretchGeometry({ ...clip, warp: [] }, asset)
      checkStretchGeometry({ ...clip, length: clip.length * 5, speed: 0.2 }, asset)
      const end = (clip.length * rate) / RATE
      const warped = {
        ...clip,
        warp: [
          { frame: 0, source: 0 },
          { frame: clip.length / 3, source: end / 4 },
          { frame: clip.length, source: end },
        ],
      }
      checkStretchGeometry(warped, asset)
      assert.throws(() => checkStretchGeometry({ ...clip, length: clip.length + RATE }, asset), /Trim/)
      assert.throws(() => checkStretchGeometry({ ...clip, offset: frames }, asset), /Trim/)
    }
  }
})

test('Current-only transfers preserve the final native sample even when project duration rounds up or down', async () => {
  for (const rate of rates) {
    for (const frames of [1, 511, 513]) {
      const root = audio(frames, 0, rate)
      const source = audioClip(root.asset)
      const length = source.length + 97
      const output = audio(Math.round((length * rate) / RATE), 1, rate)
      const preview = resized(source, 0, length, new TempoMap([{ tick: 0, bpm: 120 }])) as AudioClip
      const project = newProject()
      const t = newTrack('audio', 'Test')
      t.clips = [printedClip(preview, source, output.asset.id)]
      head(project).song.tracks = [t]
      const files = [root, output]
      project.assets = Object.fromEntries(files.map((f) => [f.asset.id, f.asset]))
      const blobs = new Map(files.map((f) => [f.asset.id, f.blob]))
      const restored = await unpackProject(await packProject(project, blobs, false))
      const reopened = head(restored.project).song.tracks[0].clips[0] as AudioClip
      const base = stretchRoot(reopened)
      assert.equal(base.assetId, root.asset.id)
      assert.equal(base.length, source.length)
      assert.equal(restored.project.assets[base.assetId].frames, frames)
      assert.deepEqual(await restored.blobs.get(base.assetId)!.arrayBuffer(), await root.blob.arrayBuffer())
      checkStretchGeometry(base, restored.project.assets[base.assetId])
    }
  }
})

test('An identical output may share its root digest, including a rounded final source frame', async () => {
  const { root, source, clip, project, blobs } = fixture()
  const whole = audioClip(root.asset)
  clip.assetId = root.asset.id
  clip.length = whole.length
  source.rendered = root.asset.id
  source.renderedLength = whole.length
  source.length = whole.length
  source.offset = 0
  source.speed = 1
  delete source.warp
  const restored = await unpackProject(await packProject(project, blobs, false))
  assert.deepEqual([...restored.blobs.keys()], [root.asset.id])
  assert.deepEqual(head(restored.project).song, head(project).song)
})

test('Repeated current-only transfers keep Ctrl-edge edits rooted in the first source and can restore it exactly', async () => {
  const { source, root, project, blobs } = fixture()
  let saved = await unpackProject(await packProject(project, blobs, false))
  const targets = [6321, 4017, 7825, source.length]
  for (const [i, length] of targets.entries()) {
    const song = structuredClone(head(saved.project).song)
    const track = song.tracks[0]
    const before = track.clips[0] as AudioClip
    const original = stretchRoot(before)
    assert.equal(original.assetId, source.assetId)
    assert.equal(original.offset, source.offset)
    assert.equal(original.length, source.length)
    assert.equal(original.speed, source.speed)
    assert.deepEqual(original.warp, source.warp)
    const output =
      length === source.length ? undefined : audio(Math.round((length * root.asset.rate) / RATE), 90 + i)
    const preview = resized(before, before.start, length, new TempoMap(song.tempo)) as AudioClip
    const next = printedClip(preview, original, output?.asset.id)
    track.clips = [next]
    const assets = { ...saved.project.assets }
    if (output) {
      assets[output.asset.id] = output.asset
      saved.blobs.set(output.asset.id, output.blob)
    }
    const revision = commit(saved.project, song, 'Stretch clip', {}, assets)
    saved = await unpackProject(await packProject(revision, saved.blobs, false))
    assert.equal(saved.blobs.size, output ? 2 : 1)
    assert.deepEqual(await saved.blobs.get(root.asset.id)!.arrayBuffer(), await root.blob.arrayBuffer())
  }
  const restored = head(saved.project).song.tracks[0].clips[0] as AudioClip
  assert.equal(restored.assetId, root.asset.id)
  assert.equal(restored.stretchSource, undefined)
  assert.equal(restored.length, source.length)
  assert.equal(restored.offset, source.offset)
  assert.equal(restored.speed, source.speed)
  assert.deepEqual(restored.warp, source.warp)
  assert.deepEqual([restored.channel, restored.channelRight, restored.reverse], [2, 0, true])
})

test('Source replacement invalidates the old mapping without changing the prior clip or its timing', () => {
  const { project, clip, other, printed, source } = fixture()
  const song = head(project).song
  const corrected = rebase(clip, other.asset.id, 0)
  assert.equal(corrected.stretchSource, undefined)
  const layers = structuredClone(song)
  addSources(layers, clip.id, [other, printed])
  for (const t of layers.tracks.slice(1)) assert.equal((t.clips[0] as AudioClip).stretchSource, undefined)
  assert.deepEqual((layers.tracks[0].clips[0] as AudioClip).stretchSource, source)
  clip.group = 'linked'
  const linked = { ...clip, id: 'copy', start: 20000 }
  song.tracks[0].clips.push(linked)
  const edited = structuredClone(song)
  const changed = edited.tracks[0].clips[0] as AudioClip
  changed.assetId = other.asset.id
  delete changed.stretchSource
  const result = reconcileLinks(song, edited)
  for (const c of result.tracks[0].clips as AudioClip[]) {
    assert.equal(c.assetId, other.asset.id)
    assert.equal(c.stretchSource, undefined)
    assert.equal(c.length, clip.length)
  }
  assert.equal(clip.stretchSource, source)
  assert.equal(linked.stretchSource, source)
})
