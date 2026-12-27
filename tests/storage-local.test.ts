import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { newProject, newTrack, songTemplate } from '../src/domain'
import type { Revision } from '../src/model'
import { applyLocalDelta } from '../src/storage/history'
import { digestId, validateProject } from '../src/storage/validate'
import {
  dependency,
  isCheckpoint,
  isRevisionAddress,
  LOCAL_MIN_BYTES,
  logicalHash,
  MAX_PATCH_BYTES,
  RevisionWriter,
} from '../src/storage/local'
import { hashDocument } from '../src/storage/hash'
import type { Asset } from '../src/model'
import {
  compactReferences,
  expandReferences,
  identicalReferences,
  type Ref,
  type StoredRef,
} from '../src/storage/references'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const digest = (row: Revision) => sha(JSON.stringify(row))

function seed(bytes = LOCAL_MIN_BYTES + 1024) {
  const song = songTemplate('Immutable checkpoint')
  song.tracks = [newTrack('audio', 'Channel')]
  Object.assign(song, { future: { label: '✓ extension', state: 'x'.repeat(bytes) } })
  const project = newProject(song)
  validateProject(project)
  return project.revisions[0]
}
function edit(base: Revision, gainDb: number): Revision {
  const next = structuredClone(base)
  next.id = 'child-' + Math.abs(gainDb)
  next.parent = base.id
  next.label = 'Mix edit'
  next.song.tracks[0].gainDb = gainDb
  return next
}

test('only large, low-cost edits produce reserved addresses carrying the exact expanded SHA-256', async () => {
  const first = seed(),
    second = edit(first, -1),
    third = edit(second, -2)
  const before = JSON.stringify([first, second, third])
  const writer = new RevisionWriter()
  const root = await writer.plan(first, true)
  assert.equal(root.entry.hash, digest(first))
  assert.equal(root.entry.doc.text, JSON.stringify(first))
  assert.equal(root.checkpoint, undefined)
  const follow = await writer.plan(second, true)
  assert.equal(follow.entry.hash, 'delta1:' + digest(first) + ':' + digest(second))
  assert.equal(follow.checkpoint!.hash, 'base1:' + digest(first))
  assert.equal(follow.checkpoint!.doc.text, root.entry.doc.text)
  const tip = await writer.plan(third, true)
  assert.equal(tip.checkpoint, undefined, 'the same checkpoint is staged only once')
  for (const [value, packed] of [
    [second, follow],
    [third, tip],
  ] as const) {
    const key = packed.entry.hash
    assert.equal(dependency(key), follow.checkpoint!.hash)
    assert.equal(logicalHash(key), digest(value))
    assert.ok(isCheckpoint(dependency(key)))
    assert.ok(isRevisionAddress(key))
    // The previous reader's generation gate and old orphan-key predicate.
    assert.equal(digestId(key), false)
    assert.equal(digestId(dependency(key)), false)
    assert.ok(packed.entry.size < JSON.stringify(value).length * 0.25)
    assert.ok(packed.entry.size <= MAX_PATCH_BYTES)
    const restored = applyLocalDelta(first, JSON.parse(packed.entry.doc.text))
    assert.deepEqual(restored, value)
    assert.equal(digest(restored), digest(value))
    assert.equal(restored.song.tracks[0].clips, first.song.tracks[0].clips)
    assert.notEqual(restored.song.tracks[0], first.song.tracks[0])
  }
  assert.equal(JSON.stringify([first, second, third]), before)
})

test('small snapshots, disabled compression, wholesale edits and oversized patches remain standalone', async () => {
  for (const [bytes, enable] of [
    [1024, true],
    [LOCAL_MIN_BYTES + 1, false],
  ] as const) {
    const writer = new RevisionWriter()
    const root = seed(bytes)
    await writer.plan(root, enable)
    const next = edit(root, -4)
    const saved = await writer.plan(next, enable)
    assert.equal(saved.entry.hash, digest(next))
    assert.equal(saved.entry.doc.text, JSON.stringify(next))
    assert.equal(dependency(saved.entry.hash), undefined)
  }
  const writer = new RevisionWriter()
  const first = seed(MAX_PATCH_BYTES * 5)
  await writer.plan(first, true)
  const second = edit(first, -1)
  Object.assign(second.song, { newProperty: 'v'.repeat(MAX_PATCH_BYTES + 10) })
  const large = await writer.plan(second, true)
  assert.equal(large.entry.hash, digest(second))
  const third = edit(second, -2)
  Object.assign(third.song, { future: { state: 'y'.repeat(MAX_PATCH_BYTES * 5) } })
  const replacement = await writer.plan(third, true)
  assert.equal(replacement.entry.hash, digest(third))
  const smallEdit = await writer.plan(edit(third, -3), true)
  assert.equal(dependency(smallEdit.entry.hash), 'base1:' + digest(third))
})

test('local records use one typed level and reject unknown versions, paths, nested addresses and unsafe operations', () => {
  const root = seed()
  const full = digest(root),
    key = 'delta1:' + full + ':' + full
  assert.ok(isRevisionAddress(full) && isRevisionAddress(key))
  for (const variant of [
    null,
    42,
    {},
    '',
    'base1:' + full,
    key.toUpperCase(),
    key.slice(1),
    key + '/x',
    'delta2:' + full + ':' + full,
    'delta1:' + key + ':' + full,
  ]) {
    assert.ok(!isRevisionAddress(variant))
  }
  for (const variant of [full, key, 'base2:' + full, 'base1:' + key, 'base1:' + full.slice(1)])
    assert.ok(!isCheckpoint(variant))
  for (const op of [
    [3, {}],
    [1, ['__proto__'], {}],
    [1, ['constructor'], {}],
    [1, null, { other: [0, 0] }],
    [2, 50, {}],
    [1, null, { song: [1, null, { tracks: [2, 2, { '-1': [0, {}] }] }] }],
  ]) {
    assert.throws(() => applyLocalDelta(root, op), /history/)
  }
})

test('metadata digest is stable across the synchronous and native worker thresholds', async () => {
  for (const size of [2048, 32767, 32768, 32769, 256 * 1024]) {
    const text = 'A'.repeat(size - 3) + '✦'
    const bytes = new TextEncoder().encode(text)
    assert.equal(bytes.length, size)
    assert.equal(await hashDocument(bytes), sha(text))
  }
})

function addresses(n: number) {
  const assets: Record<string, Asset> = {}
  const ids = Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, '0'))
  for (const id of ids)
    assets[id] = { id, size: 100, channels: 1, frames: 50, rate: 48000, name: 'A.pcm', codec: 'generated' }
  return { assets, ids }
}
function ref(i: number, assets: string[], full = false): Ref {
  const root = 'f'.repeat(64)
  const content = sha('revision ' + i)
  return {
    id: 'item-' + i,
    parent: i ? 'item-' + (i - 1) : null,
    name: 'Dense fixture',
    assets,
    hash: full ? content : 'delta1:' + root + ':' + content,
  }
}
test('compact references reuse only identical ordered lists and leave full, empty and short references unmodified', () => {
  const { assets, ids } = addresses(6)
  const reverse = ids.slice().reverse()
  const source = [
    ref(0, ids, true),
    ref(1, reverse),
    ref(2, ids.slice()),
    ref(3, reverse.slice()),
    ref(4, ids.slice(0, 3)),
    ref(5, ids.slice(0, 3)),
    ref(6, ids, true),
    ref(7, []),
  ]
  const before = structuredClone(source)
  const packed = compactReferences(source)
  assert.deepEqual(source, before)
  assert.deepEqual(packed[2].assets, { sameAs: 0, count: 6 })
  assert.deepEqual(packed[3].assets, { sameAs: 1, count: 6 })
  for (const i of [0, 1, 4, 5, 6, 7]) assert.equal(packed[i], source[i])
  const restored = expandReferences(packed, assets)
  assert.deepEqual(restored, before)
  assert.equal(restored[0].assets, restored[2].assets)
  assert.notEqual(restored[0].assets, restored[3].assets)
  assert.equal(restored[3].assets, restored[1].assets)
  assert.equal(identicalReferences(source, restored), true)
  const changed = structuredClone(before)
  changed[3].assets.reverse()
  assert.equal(identicalReferences(source, changed), false)
  const shifted = source.slice(1)
  assert.deepEqual(expandReferences(compactReferences(shifted), assets), shifted)
})

test('shared media list pointers cannot target other pointers, future rows, wrong counts, invalid keys or legacy addresses', () => {
  const { assets, ids } = addresses(6)
  const first = ref(0, ids, true),
    pointer = { ...ref(1, ids), assets: { sameAs: 0, count: 6 } },
    last = ref(2, ids)
  const check = (row: StoredRef, pattern = /saved media/) =>
    assert.throws(() => expandReferences([first, pointer, row], assets), pattern)
  for (const [sameAs, count] of [
    [-1, 6],
    [0, 5],
    [0, 3],
    [0, 7],
    [0, 6.5],
    [0.5, 6],
    [1, 6],
    [2, 6],
    [9, 6],
  ]) {
    check({ ...last, assets: { sameAs, count } })
  }
  check({ ...ref(2, ids, true), assets: { sameAs: 0, count: 6 } })
  check({ ...last, assets: { sameAs: 0, count: 6, unknown: true } as { sameAs: number; count: number } })
  check({ ...last, assets: [ids[0], 'missing'] })
  check({ ...last, hash: 'delta9:' + last.hash }, /revision address/)
  assert.throws(
    () => expandReferences([{ ...first, assets: [ids[0], ...ids.slice(0, 5)] }, pointer], assets),
    /duplicate/,
  )
})

test('a 1,024-source, 1,024-version generation remains bounded and recovery compares all references without flattening', () => {
  const { ids, assets } = addresses(1024)
  const full = Array.from({ length: 1024 }, (_, i) => ref(i, i % 17 ? ids : ids.slice(), true))
  const input = full.map((row, i) => (i ? ref(i, row.assets) : row))
  // Exact legacy byte count. All digest strings are ASCII and contain
  // 64 hexadecimal characters and two quotes, plus intervening commas.
  const original =
    Buffer.byteLength(JSON.stringify({ revisions: [] })) +
    full.reduce(
      (sum, r, i) =>
        sum +
        Buffer.byteLength(JSON.stringify({ ...r, assets: [] })) +
        r.assets.length * 67 -
        1 +
        (i ? 1 : 0),
      0,
    )
  assert.ok(original > 64 * 1024 ** 2)
  const packed = compactReferences(input)
  const bytes = Buffer.byteLength(JSON.stringify({ revisions: packed }))
  assert.ok(bytes < 384 * 1024)
  const restored = expandReferences(packed, assets)
  assert.equal(new Set(restored.map((r) => r.assets)).size, 1)
  assert.equal(identicalReferences(restored, full), true)
  assert.equal(identicalReferences(restored, full.slice(0, -1)), false)
  console.log('Generation bytes for 1,024 sources and snapshots', { original, bytes })
})

test('typed checkpoint edits preserve changed opaque state, field order, deletions, ancestry and reordered tracks', async () => {
  const first = seed()
  Object.assign(first.song, {
    extension: { v: 3, state: ['A', 'B', 'C'], labels: { initial: true, removed: 2 } },
  })
  first.song.tracks.push(newTrack('audio', 'Second'))
  const writer = new RevisionWriter()
  const basis = await writer.plan(first, true)
  const changed = edit(first, -7)
  changed.parent = 'different-visible-parent'
  changed.branch = 'Nonlinear'
  changed.tags = ['B', 'A']
  changed.song.tracks.reverse()
  Object.assign(changed.song, {
    extension: { labels: { updated: false, initial: true }, state: ['Z', 'B', 'C', null, '☽'], v: 4 },
  })
  const encoded = await writer.plan(changed, true)
  assert.equal(dependency(encoded.entry.hash), 'base1:' + basis.entry.hash)
  const replay = applyLocalDelta(JSON.parse(basis.entry.doc.text), JSON.parse(encoded.entry.doc.text))
  assert.equal(JSON.stringify(replay), JSON.stringify(changed))
  assert.equal(logicalHash(encoded.entry.hash), digest(replay))
  const resized = edit(changed, -12)
  resized.song.tracks.pop()
  resized.tags = undefined
  const sparse = await writer.plan(resized, true)
  assert.equal(dependency(sparse.entry.hash), 'base1:' + basis.entry.hash)
  const again = applyLocalDelta(JSON.parse(basis.entry.doc.text), JSON.parse(sparse.entry.doc.text))
  assert.equal(JSON.stringify(again), JSON.stringify(resized))
})

test('one large mixed change falls back to a complete record instead of allocating an oversized operation tree', async () => {
  const original = seed()
  Object.assign(original.song, { list: Array(8192).fill(0) })
  const next = edit(original, -1)
  Object.assign(next.song, { list: Array.from({ length: 8192 }, (_, i) => (i % 4 === 0 ? 0 : i)) })
  const writer = new RevisionWriter()
  await writer.plan(original, true)
  const saved = await writer.plan(next, true)
  assert.equal(saved.entry.hash, digest(next))
  assert.equal(saved.entry.doc.text, JSON.stringify(next))
  assert.equal(saved.checkpoint, undefined)
})
