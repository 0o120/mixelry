import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { audioClip, commit, head, newProject, newTrack, songTemplate } from '../src/domain'
import type { Asset, Project, Revision, Song } from '../src/model'
import { currentOnly, envelope, headerFor } from '../src/storage/archive'
import { packProject, unpackProject } from '../src/storage'
import {
  compactHistory,
  HISTORY_CODEC,
  MAX_EXPANDED,
  MAX_LOGICAL_NODES,
  MAX_OWNED_ENTRIES,
} from '../src/storage/history'
import { MAX_METADATA } from '../src/storage/validate'

const original = new Uint8Array(8000).fill(29)
const key = createHash('sha256').update(original).digest('hex')
const asset: Asset = {
  id: key,
  rate: 48000,
  channels: 1,
  frames: 4000,
  size: original.length,
  name: 'generated.pcm',
  codec: 'test',
}
const blobs = new Map([[key, new Blob([original])]])
const encoder = new TextEncoder()

function base() {
  const song = songTemplate('Mix ✦')
  const track = newTrack('audio', 'Track')
  track.clips = [audioClip(asset)]
  track.automation = [{ param: 'gainDb', points: [{ frame: 100, curve: 0.7, value: -3 }] }]
  song.tracks = [track]
  const project = newProject(song)
  project.assets[key] = asset
  Object.assign(project, { extension: { revisionMap: 'untouched' } })
  return project
}
function fixture() {
  const first = base()
  const root = head(first)
  const values = { a: null, b: true, c: [1e-24, 1e25, -745, false, null, '\nΩ✶🚀🎙️\\\udfff', { version: 2 }] }
  Object.assign(root.song, { opaque: values, duplicate: structuredClone(values) })
  const fresh = structuredClone(root.song)
  Object.assign(fresh, { opaque: { b: true, a: null, d: 'new', c: [1e-24, 27, false, null] } })
  fresh.name = 'Changed'
  fresh.tracks[0].clips.push({ ...fresh.tracks[0].clips[0], id: 'later', start: 1234 })
  const branch = commit(first, fresh, 'Edit', {
    note: 'Track edits',
    snapshot: 'Local',
    tags: ['one', 'two'],
  })
  const alt = commit({ ...branch, head: first.head }, structuredClone(root.song), 'Alternate', {
    branch: 'B',
    note: 'Rough cut',
  })
  const chosen = structuredClone(fresh)
  chosen.tracks[0].gainDb = 3
  const last = commit({ ...alt, head: branch.head }, chosen, 'Trim', { branch: 'A', tags: ['one'] })
  const [a, b, c, d] = last.revisions
  return { ...last, revisions: [d, c, a, b] }
}
function version(file: Blob) {
  return file
    .slice(8, 10)
    .arrayBuffer()
    .then((b) => new DataView(b).getUint16(0, true))
}
function forced(project: Project, full = true) {
  return new Blob([...envelope(project, full, 2), original])
}
type Wire = {
  encoding: string
  history: string
  expanded: number
  logical: number
  project: { schema: number; head: string; revisions: unknown[] }
}
async function rewrite(file: Blob, fn: (value: Wire) => void, raw?: (text: string) => string) {
  const stamp = new Uint8Array(await file.slice(0, 48).arrayBuffer())
  const size = new DataView(stamp.buffer).getUint32(12, true)
  const value: Wire = JSON.parse(await file.slice(48, 48 + size).text())
  fn(value)
  const text = JSON.stringify(value)
  const manifest = encoder.encode(raw ? raw(text) : text)
  return new Blob([...headerFor(manifest, stamp.subarray(0, 8), 2), file.slice(size + 48)])
}

test('small layout 1 and forced layout 2 preserve arbitrary branch order, opaque JSON and exact asset bytes', async () => {
  const project = fixture()
  const expected = JSON.stringify(project)
  const compact = compactHistory(project)
  assert.equal(compact.expanded, encoder.encode(expected).byteLength)
  assert.equal(await version(await packProject(project, blobs, true)), 1)
  const file = forced(project)
  assert.equal(await version(file), 2)
  const saved = await unpackProject(file)
  assert.equal(JSON.stringify(saved.project), expected)
  assert.deepEqual(saved.project, project)
  assert.deepEqual(new Uint8Array(await saved.blobs.get(key)!.arrayBuffer()), original)
  const [last, alt, root, edited] = saved.project.revisions
  assert.equal(last.parent, edited.id)
  assert.equal(edited.parent, root.id)
  assert.equal(alt.parent, root.id)
  assert.equal(alt.song, root.song)
  assert.equal(last.song.master, root.song.master)
  assert.notEqual(last.song.tracks[0], root.song.tracks[0])
  assert.equal(Object.isFrozen(root.song.master), true)
  assert.throws(() => {
    root.song.master.gainDb = -18
  }, TypeError)
  assert.equal(last.song.master.gainDb, 0)
  const opaque = root.song as Song & { opaque: object; duplicate: object }
  assert.deepEqual(opaque.opaque, opaque.duplicate)
  assert.notEqual(opaque.opaque, opaque.duplicate)
  assert.equal(JSON.stringify(project), expected)
  const now = currentOnly(project)
  const restored = await unpackProject(forced(now, false))
  assert.deepEqual(restored.project, now)
  assert.equal(restored.project.revisions[0].parent, null)
})

test('forced v2 preserves nested extension edits, empty and numeric keys, deletion, sparse changes, reordering and array growth', async () => {
  let project = base()
  let seed = 6544
  const roll = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % limit
  }
  type Extension = { version: number; store: Record<string, unknown>; points: (number | null)[] }
  const names = ['valueOf', 'toJSON', 'toString', '0', '01', '', 'abc', 'artist', 'last', '45']
  let data: Extension = { version: 1, store: {}, points: [] }
  for (let i = 0; i < 100; i++) {
    const key = names[roll(names.length)]
    data = structuredClone(data)
    if (i % 3 === 0) delete data.store[key]
    else data.store[key] = i % 5 ? i : ['future', null, i, {}]
    if (i % 4 === 0) data.points.unshift(roll(5))
    else if (i % 9 === 0) data.points.pop()
    else if (data.points.length) data.points[roll(data.points.length)] = i % 7 ? i : null
    if (i % 10 === 0) data.store = Object.fromEntries(Object.entries(data.store).reverse())
    const song = Object.assign({ ...head(project).song }, { extension: data })
    project = commit(project, song, 'Rotate ' + i, { ...(i % 4 ? { snapshot: 'Check ' + i } : {}) })
  }
  const file = forced(project)
  const output = await unpackProject(file)
  assert.equal(JSON.stringify(output.project), JSON.stringify(project))
})

test('layout 2 never accepts malformed changes, ambiguous metadata or cycles even with recomputed envelope hashes', async () => {
  const project = fixture()
  const file = forced(project)
  const edit = (op: unknown) => (wire: Wire) => {
    wire.project.revisions[1] = op
  }
  const errors: [(wire: Wire) => void, RegExp][] = [
    [
      (v) => {
        v.encoding = 'future'
      },
      /encoding/,
    ],
    [
      (v) => {
        v.expanded++
      },
      /expansion/,
    ],
    [
      (v) => {
        v.logical--
      },
      /expansion/,
    ],
    [
      (v) => {
        v.history = 'current'
      },
      /current-only/,
    ],
    [
      (v) => {
        v.project.schema = 2
      },
      /schema/,
    ],
    [
      (v) => {
        v.project.head = 'absent'
      },
      /head/,
    ],
    [
      (v) => {
        ;(v.project.revisions[0] as Revision).parent = project.head
      },
      /cycle/,
    ],
    [edit([3, null, {}]), /array/],
    [edit([1, null, { song: [0] }]), /literal/],
    [edit([1, ['id', 'id'], {}]), /key/],
    [edit([1, ['constructor'], {}]), /key/],
    [edit([1, ['missing'], {}]), /field/],
    [edit([1, null, { absent: [0, 123] }]), /fields/],
    [edit([1, null, { song: [1, null, { tracks: [2, 1, { '00': [0, null] }] }] }]), /index/],
    [edit([1, null, { song: [1, null, { tracks: [2, 1, { '-1': [0, null] }] }] }]), /index/],
    [edit([1, null, { song: [1, null, { tracks: [2, MAX_OWNED_ENTRIES, {}] }] }]), /length/],
    [edit([1, null, { song: [1, null, { tracks: [2, 1, { '1': [0, {}] }] }] }]), /index/],
    [edit([1, null, { song: [1, null, { tracks: [2, 1e30, {}] }] }]), /array/],
    [edit([1, null, { song: [1, null, { tracks: [1, null, {}] }] }]), /object/],
    [edit([1, null, { song: [1, null, { rate: [0, 85000] }] }]), /project rate|sample rate|song/],
    [edit([1, null, { id: [0, project.head] }]), /duplicate/],
  ]
  for (const [fn, pattern] of errors) await assert.rejects(unpackProject(await rewrite(file, fn)), pattern)
  for (const [bad, pattern] of [
    ['"schema":1,"schema":1', /duplicate/],
    ['"schema":1,"__proto__":{}', /key/],
  ] as const) {
    const fake = await rewrite(
      file,
      () => {},
      (s) => s.replace('"schema":1', bad),
    )
    await assert.rejects(unpackProject(fake), pattern)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  for (const index of [8, 16, 47, 48, bytes.length - 1]) {
    const bad = bytes.slice()
    bad[index] ^= 128
    await assert.rejects(unpackProject(new Blob([bad])))
  }
  const downgrade = bytes.slice()
  downgrade[8] = 1
  await assert.rejects(unpackProject(new Blob([downgrade])), /encoding/)
  await assert.rejects(unpackProject(file.slice(0, -1)), /truncated/)
  await assert.rejects(unpackProject(new Blob([file, 'x'])), /trailing/)
  assert.deepEqual((await unpackProject(file)).project, project)
})

test('layout 2 enforces the reconstructed depth rather than counting typed wrappers as user content', async () => {
  function nested(depth: number, end: unknown) {
    let value = end
    for (let i = 0; i < depth; i++) value = { value, unchanged: 1 }
    return value
  }
  const project = base()
  const song = head(project).song
  Object.assign(song, { nested: nested(42, 1) })
  const next = commit(project, Object.assign({ ...song }, { nested: nested(42, 2) }), 'Deep edit')
  assert.deepEqual((await unpackProject(forced(next))).project, next)
  Object.assign(next, { extension: nested(47, 'leaf') })
  const deep = await packProject(next, blobs, true)
  assert.equal(await version(deep), 2)
  assert.deepEqual((await unpackProject(deep)).project, next)
  const invalid = await rewrite(forced(next), (v) => {
    const rev = v.project.revisions[0] as Revision
    Object.assign(rev.song, { nested: nested(48, 1) })
  })
  await assert.rejects(unpackProject(invalid), /metadata size/)
})

test('bounded expansion rejects a small manifest representing over 1 GiB, independently of its declared size', async () => {
  const file = forced(base())
  const bomb = await rewrite(file, (doc) => {
    const root = doc.project.revisions[0] as Revision
    const content = 'Z'.repeat(2 ** 21)
    Object.assign(root.song, { opaque: { content } })
    let parent = root.id
    for (let i = 0; i < Math.ceil(MAX_EXPANDED / content.length); i++) {
      const id = 'r' + i
      doc.project.revisions.push([1, null, { id: [0, id], parent: [0, parent] }])
      parent = id
    }
    doc.project.head = parent
  })
  assert.ok(bomb.size < 3 * 1024 ** 2)
  await assert.rejects(unpackProject(bomb), /expanded history exceeds/)
})

test('wire allocation counts repeated literal positions even when the source JS object is aliased', async () => {
  const doc = base()
  const row = { extra: ['v', null, true], author: 'test' }
  Object.assign(head(doc).song, { metadata: [row, row, row] })
  const stats = compactHistory(doc)
  const cloned = JSON.parse(JSON.stringify(doc)) as Project
  assert.equal(compactHistory(cloned).owned, stats.owned)
  const saved = await unpackProject(forced(doc))
  const song = head(saved.project).song as Song & { metadata: object[] }
  assert.deepEqual(song.metadata, [row, row, row])
  assert.notEqual(song.metadata[0], song.metadata[1])
})

if (process.env.MX_STORAGE_HISTORY_LIMITS === '1') {
  for (const change of [true, false])
    test(
      change
        ? 'wide array copies are charged before allocation'
        : 'inherited nodes count toward the total logical work limit',
      async () => {
        const file = forced(base())
        const width = 250000
        const bomb = await rewrite(file, (doc) => {
          const root = doc.project.revisions[0] as Revision
          Object.assign(root.song, { points: Array(width).fill(0) })
          let parent = root.id
          const cap = change ? MAX_OWNED_ENTRIES : MAX_LOGICAL_NODES
          for (let i = 0; i < Math.ceil(cap / width); i++) {
            const id = 'r' + i
            const fields: Record<string, unknown> = { id: [0, id], parent: [0, parent] }
            if (change) fields.song = [1, null, { points: [2, width, { '0': [0, i + 1] }] }]
            doc.project.revisions.push([1, null, fields])
            parent = id
          }
          doc.project.head = parent
        })
        assert.ok(bomb.size < 1024 ** 2)
        await assert.rejects(unpackProject(bomb), change ? /history allocation limit/ : /history node limit/)
      },
    )
}

function realistic() {
  let project = base()
  const song = head(project).song
  const points = Array.from({ length: 256 }, (_, i) => ({
    frame: i * 147,
    value: (0 - i) / 128,
    curve: (i % 5) / 10,
  }))
  for (let t = 0; t < 18; t++) {
    const track = newTrack('audio', 'Lane ' + t, t + 1)
    track.clips = Array.from({ length: 36 }, (_, i) => audioClip(asset, i * 4000))
    track.automation = [{ param: 'gainDb', points: structuredClone(points) }]
    song.tracks.push(track)
  }
  Object.assign(song, { presets: { state: 'q'.repeat(310000) } })
  for (let i = 1; i <= 120; i++) {
    const prior = head(project).song
    const tracks = prior.tracks.slice()
    const index = 1 + ((i * 7) % 18)
    const track = (tracks[index] = { ...tracks[index], gainDb: -i / 10 })
    if (i % 10 === 0) {
      track.clips = track.clips.slice()
      track.clips[7] = { ...track.clips[7], gainDb: -i / 4 }
    }
    const branch = i === 80
    project = commit(
      branch ? { ...project, head: project.revisions[29].id } : project,
      { ...prior, tracks },
      'Edit ' + i,
      branch ? { branch: 'B', snapshot: 'Alternate' } : {},
    )
  }
  return project
}

test('full history survives more than 64 MiB of repeated snapshots and a branch without retaining copies of unchanged tracks', async () => {
  const project = realistic()
  const estimated = encoder.encode(JSON.stringify(head(project))).length * project.revisions.length
  assert.ok(estimated > MAX_METADATA)
  const progress: number[] = []
  const file = await packProject(project, blobs, true, { progress: (f) => progress.push(f) })
  assert.equal(await version(file), 2)
  assert.ok(file.size < 2 * 1024 ** 2)
  const size = new DataView(await file.slice(0, 48).arrayBuffer()).getUint32(12, true)
  const doc = JSON.parse(await file.slice(48, 48 + size).text()) as Wire
  assert.equal(doc.encoding, HISTORY_CODEC)
  assert.ok(doc.expanded > MAX_METADATA)
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((v, i) => !i || progress[i - 1] <= v))
  const out = await unpackProject(file)
  const restored = out.project.revisions
  assert.equal(restored.length, 121)
  assert.equal(restored[80].parent, restored[29].id)
  assert.equal(restored[0].song.tracks[0], restored[120].song.tracks[0])
  assert.equal(restored[120].song.tracks[1].automation, restored[0].song.tracks[1].automation)
  for (let i = 0; i < restored.length; i++) assert.deepEqual(restored[i], project.revisions[i])
  assert.equal(await version(await packProject(project, blobs, false)), 1)
  assert.deepEqual(new Uint8Array(await out.blobs.get(key)!.arrayBuffer()), original)
  console.log('Shared history', {
    count: restored.length,
    expanded: doc.expanded,
    wire: size,
    ratio: doc.expanded / size,
  })
})
