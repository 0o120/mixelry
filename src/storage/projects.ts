import type { Blobs, Job, Project, Revision } from '../model'
import { all, read, result, transaction } from './db'
import { guarded, assertGate } from './guard'
import { shareRevision } from './history'
import { checkedDocument, encode, isCheckpoint, RevisionReader, RevisionWriter, type Document } from './local'
import {
  compactReferences,
  expandReferences,
  identicalReferences,
  type Ref,
  type StoredRef,
} from './references'
import { ensureMedia, loadBlobs } from './mediaStore'
import { check, checkJSON, checkProjectShape, checkRevision, checkRevisions, safeId } from './validate'
import { assertWriter } from './writer'

export type Summary = { id: string; name: string; time: number; hasPrevious?: boolean }
export type Catalog = Summary & { current: string; previous?: string; deletedAt?: number }
export type Journal = Summary & { projectId: string; generation: string; base?: string }
type Meta = Omit<Project, 'revisions'>
export type Patch = {
  header: Meta
  order: string[]
  changed: Revision[]
  blobs: Blobs
  base?: string
  reuse: boolean
  owner: string
}
export type Generation = Meta & { revisions: Ref[] }
type StoredGeneration = Meta & { revisions: StoredRef[] }
export async function generation(hash: string) {
  const data: StoredGeneration = JSON.parse((await checkedDocument('generations', hash)).doc.text)
  checkJSON(data)
  checkProjectShape(data)
  checkRevisions(data.head, data.revisions)
  return { ...data, revisions: expandReferences(data.revisions, data.assets) }
}

const STAGING_BYTES = 8 * 1024 ** 2
const STAGING_ROWS = 32

async function confirm(pending: Map<string, Document>, signal?: AbortSignal) {
  for (const [hash, expected] of pending) {
    signal?.throwIfAborted()
    const saved = await read<Document>('revisions', hash)
    check(saved?.text === expected.text, 'staged revision readback')
  }
}

/** Drain immutable documents in small transactions. Unpublished rows are
 * collectible after a failed operation. Keep the usual single-edit save
 * and its journal together in the publication preparation transaction. */
async function stagePatch(patch: Patch, token: string, base?: Generation, job: Job = {}) {
  const { signal } = job
  const { header, changed, order } = patch
  checkJSON(header)
  checkProjectShape(header)
  const records = new Map(base?.revisions.map((ref) => [ref.id, ref]))
  const writer = new RevisionWriter(base?.revisions.find((r) => r.id === base.head)?.hash)
  const pending = new Map<string, Document>()
  let bytes = 0,
    verified = 0
  const flush = async () => {
    if (!pending.size) return
    signal?.throwIfAborted()
    await transaction(['leases', 'revisions'], 'readwrite', async (tx) => {
      await assertGate(tx, token)
      if (patch.owner) await assertWriter(tx, header.id, patch.owner)
      const store = tx.objectStore('revisions')
      for (const [key, doc] of pending) {
        signal?.throwIfAborted()
        if (await result(store.getKey(key))) continue
        if (patch.owner) store.put(doc, key)
        else store.add(doc, key)
      }
    })
    await confirm(pending, signal)
    for (const key of pending.keys()) if (!isCheckpoint(key)) verified++
    job.progress?.(verified / changed.length)
    pending.clear()
    bytes = 0
  }
  const stage = async ({ hash, size, doc }: Awaited<ReturnType<typeof encode>>) => {
    if (bytes + size > STAGING_BYTES || pending.size >= STAGING_ROWS) await flush()
    if (!pending.has(hash)) bytes += size
    pending.set(hash, doc)
  }
  for (const revision of changed) {
    signal?.throwIfAborted()
    const refs = new Set<string>()
    checkJSON(revision, refs, 46)
    checkRevision(revision, header.assets)
    const { entry, checkpoint } = await writer.plan(revision, order.length >= 4)
    const assets = [...refs].filter((id) => Object.hasOwn(header.assets, id))
    const { id, parent } = revision
    records.set(id, { hash: entry.hash, id, parent, assets, name: revision.song.name })
    if (checkpoint) await stage(checkpoint)
    await stage(entry)
  }
  if (!patch.owner) await flush()
  const checked = new WeakSet<string[]>()
  const revisions = order.map((id) => {
    const ref = records.get(id)
    check(ref, 'missing revision')
    if (!checked.has(ref.assets)) {
      for (const assetId of ref.assets)
        check(Object.hasOwn(header.assets, assetId), 'media still used by another revision')
      checked.add(ref.assets)
    }
    return ref
  })
  checkRevisions(header.head, revisions)
  const name = records.get(header.head)!.name
  const unchanged = new Set<string>()
  if (base) {
    for (const [id, asset] of Object.entries(header.assets)) {
      const before = base.assets[id]
      if (!before) continue
      check(
        before.size === asset.size &&
          before.channels === asset.channels &&
          before.frames === asset.frames &&
          before.rate === asset.rate,
        'changed media shape',
      )
      unchanged.add(id)
    }
  }
  return {
    pending,
    unchanged,
    name,
    ...(await encode({ ...header, revisions: compactReferences(revisions) } satisfies StoredGeneration)),
  }
}

function checkBaseline(catalog: Catalog | undefined, base: string | undefined) {
  if (catalog?.deletedAt) throw new Error('This project is in the trash. Restore it before editing.')
  if (catalog?.current !== base) {
    throw new Error(
      'A different save exists in this browser. Reopen it or save this version under a new project ID.',
    )
  }
}

/** First seal media, revision data and the manifest, then verify the staged
 * records. Only the last strict transaction can change the visible head. */
export async function commit(patch: Patch) {
  return guarded('shared', (token) => save(patch, token))
}

async function save(patch: Patch, token: string) {
  const { header, owner, base } = patch
  const id = header.id
  check(safeId(id), 'project ID')
  const stored = await read<Catalog>('catalog', id)
  checkBaseline(stored, base)
  // Even a replacement with no reusable revision objects must refuse a
  // generation from an unknown format or a different project.
  const current = base ? await generation(base) : undefined
  if (current) check(current.id === id, 'current project ID')
  const prior = patch.reuse ? current : undefined
  const staged = await stagePatch(patch, token, prior)
  const sealed = await ensureMedia(header, patch.blobs, staged.unchanged, token)

  const journal: Journal = {
    id: crypto.randomUUID(),
    name: staged.name,
    projectId: id,
    generation: staged.hash,
    base,
    time: Date.now(),
  }
  await transaction(['leases', 'revisions', 'generations', 'journal'], 'readwrite', async (tx) => {
    await assertGate(tx, token)
    await assertWriter(tx, id, owner)
    const revisions = tx.objectStore('revisions')
    for (const [hash, doc] of staged.pending)
      if (!(await result(revisions.getKey(hash)))) revisions.put(doc, hash)
    tx.objectStore('generations').put(staged.doc, staged.hash)
    tx.objectStore('journal').put(journal, journal.id)
  })
  await generation(staged.hash)
  await confirm(staged.pending)

  await transaction(['leases', 'catalog', 'journal'], 'readwrite', async (tx) => {
    await assertGate(tx, token)
    await assertWriter(tx, id, owner)
    const catalog = tx.objectStore('catalog')
    const prior = await result<Catalog | undefined>(catalog.get(id))
    checkBaseline(prior, base)
    const next: Catalog = {
      id,
      name: staged.name,
      time: Date.now(),
      current: staged.hash,
      previous: staged.hash === prior?.current ? prior.previous : prior?.current,
    }
    catalog.put(next, id)
    tx.objectStore('journal').delete(journal.id)
  })
  return { hash: staged.hash, sealed }
}

export async function recent(trash = false): Promise<Summary[]> {
  return (await all<Catalog>('catalog'))
    .filter((row) => !!row.deletedAt === trash)
    .map(({ id, name, time, deletedAt, previous }) => ({
      id,
      name,
      time: deletedAt ?? time,
      hasPrevious: !!previous,
    }))
    .sort((a, b) => b.time - a.time)
}

export async function move(id: string, trash: boolean, owner: string) {
  await transaction(['leases', 'catalog'], 'readwrite', async (tx) => {
    await assertWriter(tx, id, owner)
    const catalog = tx.objectStore('catalog')
    const current = await result<Catalog | undefined>(catalog.get(id))
    if (!current) throw new Error('Project not found.')
    if (trash) current.deletedAt = Date.now()
    else delete current.deletedAt
    catalog.put(current, id)
  })
}

export async function journalEntries(id?: string) {
  return (await all<Journal>('journal'))
    .filter((item) => !id || item.projectId === id)
    .sort((a, b) => b.time - a.time)
}

/** Retire a recoverable journal only after the restored copy is durable
 * and has the exact same revision references, assets and active head. */
export async function acknowledge(entry: Journal, copyId: string) {
  const saved = await read<Catalog>('catalog', copyId)
  if (!saved || saved.deletedAt) throw new Error('Keep the recovery entry until its copy is saved.')
  const source = await generation(entry.generation)
  const copy = await generation(saved.current)
  const normalized = (doc: Generation) => JSON.stringify({ ...doc, id: copyId, revisions: [] })
  if (normalized(source) !== normalized(copy) || !identicalReferences(source.revisions, copy.revisions)) {
    throw new Error('The restored copy changed. The recovery entry is still available.')
  }
  // A recovered copy can have different physical checkpoints despite
  // identical logical IDs. Check the actual copy before retiring its
  // potentially independent, and still usable, recovery source.
  const reader = new RevisionReader()
  for (const ref of copy.revisions) {
    const value = await reader.load(ref.hash)
    check(value.id === ref.id && value.parent === ref.parent, 'recovered revision identity')
    checkRevision(value, copy.assets)
  }
  await transaction(['catalog', 'journal'], 'readwrite', async (tx) => {
    const current = await result<Catalog | undefined>(tx.objectStore('catalog').get(copyId))
    const journal = tx.objectStore('journal')
    const staged = await result<Journal | undefined>(journal.get(entry.id))
    if (current?.current !== saved.current || current?.deletedAt || staged?.generation !== entry.generation) {
      throw new Error('The recovery entry changed. Refresh the project list.')
    }
    journal.delete(entry.id)
  })
}

export type Load = { id: string; previous?: boolean; journalId?: string; allowMissing?: boolean }
export type Loaded = { project: Project; blobs: Blobs; base?: string; missing: string[] }

export async function readProject(id: string, hash: string, signal?: AbortSignal) {
  const doc = await generation(hash)
  check(doc.id === id, 'wrong project ID')
  const revisions: Revision[] = []
  const reader = new RevisionReader()
  for (const ref of doc.revisions) {
    signal?.throwIfAborted()
    const rev = await reader.load(ref.hash)
    check(rev?.id === ref.id && rev.parent === ref.parent, 'revision mismatch')
    checkRevision(rev, doc.assets)
    revisions.push(shareRevision(revisions.at(-1), rev))
  }
  // The generation already checked every parent and the complete order.
  // Checking each revision independently avoids expanding shared metadata.
  return { ...doc, revisions }
}

export async function load({ id, previous, journalId, allowMissing }: Load): Promise<Loaded> {
  check(safeId(id), 'project ID')
  const catalog = await read<Catalog>('catalog', id)
  if (catalog?.deletedAt) throw new Error('Restore this project from the trash before opening it.')
  let hash = previous ? catalog?.previous : catalog?.current
  if (journalId) {
    const journal = await read<Journal>('journal', journalId)
    if (!journal || journal.projectId !== id) throw new Error('The recovery entry is no longer available.')
    hash = journal.generation
  }
  if (!hash)
    throw new Error(
      previous ? 'No previous save exists for this project.' : 'This project is unavailable in this browser.',
    )
  const project = await readProject(id, hash)
  return { project, ...(await loadBlobs(project, !!allowMissing)), base: catalog?.current }
}

/** Stage an imported document under a fresh ID. This leaves the catalog and
 * all open sessions untouched until the entire collection can be published. */
export async function stageCopy(project: Project, token: string, job: Job = {}): Promise<Catalog> {
  const { revisions, ...header } = project
  header.id = crypto.randomUUID()
  const staged = await stagePatch(
    {
      header,
      changed: revisions,
      order: revisions.map((r) => r.id),
      blobs: new Map(),
      owner: '',
      reuse: false,
    },
    token,
    undefined,
    job,
  )
  job.signal?.throwIfAborted()
  await transaction(['leases', 'generations'], 'readwrite', async (tx) => {
    await assertGate(tx, token)
    tx.objectStore('generations').add(staged.doc, staged.hash)
  })
  const saved = await generation(staged.hash)
  check(saved.id === header.id, 'staged project identity')
  return { id: header.id, current: staged.hash, time: Date.now(), name: staged.name }
}
