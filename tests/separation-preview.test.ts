import { strict as assert } from 'node:assert'
import test from 'node:test'
import { audioClip, fx, newProject, newTrack, songTemplate, update } from '../src/domain'
import { Renderer } from '../src/engine/render'
import type { MediaFile, Song, Sources } from '../src/model'
import {
  addSources,
  canReplace,
  defaultFolder,
  folderError,
  insertSources,
  previewPair,
  stillCurrent,
  type SourcePreview,
} from '../src/separation/project'
import type { Studio } from '../src/studio'

function fixture(): SourcePreview & { files: Record<'vocals' | 'accompaniment', MediaFile> } {
  const frames = 14378,
    rate = 44100
  const parts = (key: string, a: Float32Array, b: Float32Array): MediaFile => ({
    asset: {
      name: key + '.wav',
      id: key,
      frames,
      rate,
      channels: 2,
      size: frames * 8 + 56,
      codec: 'WAV float',
    },
    blob: new Blob(),
    pcm: { rate, channels: [a, b] },
  })
  const signal = (shift: number, amplitude: number) =>
    Float32Array.from({ length: frames }, (_, i) => amplitude * Math.sin(i * (0.07 + shift + i * 0.0000009)))
  const vocals = parts('voice', signal(0.09, 1.42), signal(0.21, -1.76))
  const original = parts('dry', signal(0.3, 0.16), signal(0.24, 0.24))
  const residual = (c: number) => original.pcm.channels[c].map((x, i) => x - vocals.pcm.channels[c][i])
  const accompaniment = parts('rest', residual(0), residual(1))
  const song = songTemplate()
  const track = newTrack('audio', 'Input')
  const clip = audioClip(original.asset, 1287)
  clip.length = 8592
  clip.gainDb = 7
  clip.channel = 1
  clip.channelRight = 0
  clip.reverse = true
  clip.offset = 239.125
  clip.fadeIn = 290
  clip.fadeOut = 450
  clip.fadeRange = { inStart: 0, inEnd: 1, outStart: 0, outEnd: 1 }
  clip.hits = [400, 4000]
  clip.warp = [
    { frame: 0, source: clip.offset },
    { frame: 4590, source: 4598 },
    { frame: clip.length, source: 8276 },
  ]
  clip.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: 7, curve: 0.2 },
        { frame: clip.length, value: 12, curve: 0 },
      ],
      lfo: { shape: 'triangle', depth: 2, periodTicks: 360 },
    },
  ]
  track.clips.push(clip)
  track.effects.push(fx('saturation'))
  track.gainDb = 5
  track.pan = -0.8
  song.master.effects.push(fx('saturation'))
  song.tracks.push(track)
  const project = newProject(song)
  project.assets[original.asset.id] = original.asset
  return {
    input: { song, project, original, clip },
    set: 'pair',
    files: { vocals, accompaniment },
    report: {
      windows: 1,
      provider: 'wasm',
      rate,
      channels: 2,
      frames,
      model: 'controlled',
      elapsedMs: 256,
      voiceRms: 0.7,
      accompanimentRms: 0.74,
      monitorPeak: 2,
      reconstructionPeak: 1e-7,
    },
  }
}

test('dry A, B and A−B match the same edited clip inside the timeline with shared headroom', () => {
  const preview = fixture()
  const { input, files } = preview
  const sources: Sources = { dry: input.original.pcm }
  const pair = previewPair(preview, sources)
  assert.deepEqual(Object.keys(sources), ['dry'])
  assert.deepEqual(Object.keys(pair.additional), ['voice'])
  assert.equal(pair.start, input.clip.start)
  assert.equal(pair.end, input.clip.start + input.clip.length)
  assert.ok(pair.trim <= -26)
  const render = (song: Song) => {
    const engine = new Renderer(song, { ...sources, ...pair.additional, rest: files.accompaniment.pcm })
    const channels = [new Float32Array(pair.end + 21), new Float32Array(pair.end + 21)]
    engine.render(channels[0], channels[1])
    return channels
  }
  const dry = render(pair.a),
    isolated = render(pair.b)
  const residual = render(
    update(pair.b, (draft) => {
      const c = draft.tracks[0].clips[0]
      if (c.kind === 'audio') c.assetId = 'rest'
    }),
  )
  for (const song of [pair.a, pair.b]) {
    assert.equal(song.master.effects.length, 0)
    assert.equal(song.tracks.length, 1)
    assert.equal(song.tracks[0].effects.length, 0)
    assert.equal(song.tracks[0].sends.length, 0)
    assert.equal(song.master.gainDb, pair.trim)
  }
  let peak = 0,
    err = 0
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < dry[c].length; i++) {
      const a = dry[c][i],
        b = isolated[c][i],
        back = residual[c][i]
      if (i < pair.start || i >= pair.end) assert.ok(a === 0 && b === 0 && back === 0)
      peak = Math.max(peak, Math.abs(a), Math.abs(b), Math.abs(a - b))
      err = Math.max(err, Math.abs(a - b - back))
    }
  }
  assert.ok(peak > 0.05 && peak < 0.51, String(peak))
  assert.ok(err < 2e-7, String(err))
  assert.equal(input.song.tracks[0].effects.length, 1)
  assert.equal(input.song.master.effects.length, 1)
  const reuse = previewPair(preview, { ...sources, voice: files.vocals.pcm })
  assert.equal(Object.keys(reuse.additional).length, 0)
})

test('choosing accompaniment alone inserts only that file in the named folder with no duplicated edit links', () => {
  const { input, files } = fixture()
  const before = input.song
  const next = update(before, (s) => {
    addSources(s, input.clip.id, [files.accompaniment], {
      roles: ['accompaniment'],
      folder: '  Extracted  ',
      replace: true,
    })
  })
  const [original, selected] = next.tracks
  assert.equal(next.tracks.length, 2)
  assert.equal(original.clips[0].muted, true)
  assert.ok(!before.tracks[0].clips[0].muted)
  assert.equal(selected.muted, false)
  assert.equal(selected.folder, 'Extracted')
  const c = selected.clips[0]
  if (c.kind !== 'audio') throw Error('Not audio')
  assert.equal(c.assetId, 'rest')
  assert.match(c.name, /^Accompaniment/)
  assert.notEqual(c.id, input.clip.id)
  for (const key of ['fadeRange', 'warp', 'automation', 'hits'] as const) {
    assert.deepEqual(c[key], input.clip[key])
    assert.notEqual(c[key], input.clip[key])
  }
  for (const key of [
    'start',
    'offset',
    'length',
    'speed',
    'channel',
    'channelRight',
    'reverse',
    'gainDb',
  ] as const)
    assert.equal(c[key], input.clip[key])
  assert.equal(selected.output, original.output)
  assert.ok(!c.group && !selected.group)
  assert.ok(!folderError(next, 'Fresh'))
  for (const value of ['Extracted', ' ', 'Nested/folder', 'one\\two', 'a'.repeat(81)])
    assert.ok(folderError(next, value))
  const initial = defaultFolder(next, 'Signal')
  selectedFolder(next, initial)
  function selectedFolder(s: Song, folder: string) {
    const changed = update(s, (draft) => {
      draft.tracks[1].folder = folder
    })
    assert.notEqual(defaultFolder(changed, 'Signal'), folder)
  }
})

test('insert both in one edit, deduplicate prior assets, stop the comparison and refuse stale selections', () => {
  const preview = fixture()
  const { input, files } = preview
  input.project.assets.rest = files.accompaniment.asset
  const calls: string[] = []
  const stub = {
    project: input.project,
    song: input.song,
    clip: input.clip,
    selected: [input.clip.id],
    stretches: { busy: false },
    sources: { dry: input.original.pcm },
    midi: {},
    capture: {},
    live: {},
    endAudition(owner: string) {
      calls.push(owner)
    },
    writable() {
      return true
    },
    edit(label: string, fn: (song: Song) => void, added: MediaFile[]) {
      calls.push(label, ...added.map((f) => f.asset.id))
      this.song = update(this.song, fn)
      this.project = newProject(this.song)
    },
    select() {
      calls.push('select')
    },
    alert() {
      calls.push('alert')
    },
  }
  const u = stub as unknown as Studio
  assert.ok(stillCurrent(u, input))
  const options = { roles: ['vocals', 'accompaniment'] as const, folder: 'Parts', replace: false }
  assert.ok(insertSources(u, preview, options))
  assert.deepEqual(calls, ['separation', 'Separate source', 'voice', 'select', 'alert'])
  assert.equal(u.song.tracks.length, 3)
  assert.ok(u.song.tracks.slice(1).every((t) => t.muted && t.folder === 'Parts'))
  assert.equal(u.song.tracks[0], input.song.tracks[0])
  assert.throws(() => insertSources(u, preview, options), /changed/)
  assert.equal(calls.filter((t) => t === 'Separate source').length, 1)
})

test('refuse replacement on protected material and reject empty or duplicate requests before a mutation', () => {
  const { input, files } = fixture()
  const song = input.song
  assert.ok(canReplace(song, input.clip.id))
  for (const flag of ['locked', 'muted', 'solo'] as const) {
    const protectedSong = update(song, (s) => {
      s.tracks[0][flag] = true
    })
    assert.equal(canReplace(protectedSong, input.clip.id), false)
    assert.throws(
      () =>
        update(protectedSong, (s) => {
          addSources(s, input.clip.id, [files.vocals], { roles: ['vocals'], folder: 'Parts', replace: true })
        }),
      /muted/,
    )
  }
  for (const selected of [[], ['vocals', 'vocals']] as const) {
    assert.throws(
      () =>
        addSources(
          song,
          input.clip.id,
          selected.map(() => files.vocals),
          { roles: selected, folder: 'Select', replace: false },
        ),
      /available source/,
    )
  }
  assert.equal(song.tracks.length, 1)
})
