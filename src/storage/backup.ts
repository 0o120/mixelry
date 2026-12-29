import type { Asset, Job, Project } from '../model'
import { copyWithMasters } from '../release/links'
import { manifestParts, headerFor, metadata, parseDocument, readHeader, type Version } from './archive'
import { MAX_EXPANDED } from './history'
import { all, transaction } from './db'
import { hashBlob } from './hash'
import { guarded, assertGate } from './guard'
import { loadAsset, ensureMedia } from './mediaStore'
import { readProject, stageCopy, type Catalog, type Summary } from './projects'
import { check, integer, MAX_METADATA, MAX_PAYLOAD, record, safeId } from './validate'

const MAGIC = new TextEncoder().encode('MIXBACK\x1a')
type Entry = { id: string; size: number }
const MAX_LIBRARY_HISTORY = 8 * MAX_EXPANDED

function collect(originals: Map<string, Asset>, project: Project) {
  for (const asset of Object.values(project.assets)) {
    const other = originals.get(asset.id)
    if (other && other.size !== asset.size) throw new Error('Conflicting descriptions of a shared recording.')
    originals.set(asset.id, asset)
  }
}

function payload(originals: Map<string, Asset>) {
  const ids = [...originals.keys()].sort()
  let size = 0
  for (const asset of originals.values()) size += asset.size
  check(integer(size, 0, MAX_PAYLOAD), 'backup content size')
  return { ids, size }
}

/** One manifest per active project and only one copy of each content hash
 * across the entire library. Hold at most one expanded project at a time. */
export async function backup(job: Job = {}) {
  const catalog = (await all<Catalog>('catalog')).filter((row) => !row.deletedAt)
  if (!catalog.length)
    throw new Error('Save at least one project in this browser before making a library backup.')
  const entries: Entry[] = []
  const parts: Blob[] = []
  const originals = new Map<string, Asset>()
  let version: Version = 1,
    expanded = 0
  for (const row of catalog) {
    job.signal?.throwIfAborted()
    const project = await readProject(row.id, row.current, job.signal)
    const saved = manifestParts(project, true, undefined, { signal: job.signal })
    const document = new Blob(saved.parts)
    if (saved.version === 2) version = 2
    expanded += saved.expanded
    if (version === 2) check(expanded <= MAX_LIBRARY_HISTORY, 'expanded library history exceeds 8 GiB')
    collect(originals, project)
    parts.push(document)
    entries.push({ id: row.id, size: document.size })
    job.progress?.((0.25 * entries.length) / catalog.length)
  }
  const index = new TextEncoder().encode(JSON.stringify({ projects: entries }))
  check(index.length <= MAX_METADATA, 'library index size')
  const { ids, size } = payload(originals)
  let done = 0
  for (const id of ids) {
    job.signal?.throwIfAborted()
    const file = await loadAsset(originals.get(id)!)
    parts.push(file)
    done += file.size
    job.progress?.(0.25 + (0.75 * done) / size)
  }
  job.signal?.throwIfAborted()
  const file = new Blob([...headerFor(index, MAGIC, version), ...parts], {
    type: 'application/x-mixelry-backup',
  })
  check(file.size <= MAX_PAYLOAD, 'library backup size')
  job.progress?.(1)
  return file
}

export async function restoreBackup(blob: Blob, job: Job = {}): Promise<Summary[]> {
  return guarded('shared', (token) => restore(blob, job, token))
}

async function restore(blob: Blob, job: Job, token: string): Promise<Summary[]> {
  const { manifest, start, version } = await readHeader(blob, MAGIC, job)
  check(blob.size <= MAX_PAYLOAD, 'library backup size')
  const index = parseDocument(manifest)
  check(record(index) && Array.isArray(index.projects) && index.projects.length > 0, 'library index')
  const incoming = new Map<string, string>()
  const rows: Catalog[] = []
  const originals = new Map<string, Asset>()
  let cursor = start,
    expanded = 0,
    compact = false
  const count = index.projects.length
  let total = start
  for (const entry of index.projects as Entry[]) {
    job.signal?.throwIfAborted()
    check(record(entry) && safeId(entry.id) && !incoming.has(entry.id), 'duplicate or invalid backup project')
    check(
      integer(entry.size, 49, MAX_METADATA + 48) && (total += entry.size) <= blob.size,
      'backup manifest length',
    )
    incoming.set(entry.id, crypto.randomUUID())
  }
  for (const entry of index.projects as Entry[]) {
    const stage = (f: number) => job.progress?.((0.25 * (rows.length + f)) / count)
    const {
      project,
      start: end,
      version: layout,
      expanded: budget,
    } = await metadata(blob.slice(cursor, cursor + entry.size), {
      signal: job.signal,
      progress: (f) => stage(0.4 * f),
    })
    check(layout <= version, 'backup project version')
    compact ||= layout === 2
    expanded += budget
    if (version === 2) check(expanded <= MAX_LIBRARY_HISTORY, 'expanded library history exceeds 8 GiB')
    check(project.id === entry.id && end === entry.size, 'backup project mismatch')
    collect(originals, project)
    const fresh = copyWithMasters(project, incoming.get(entry.id)!, incoming)
    rows.push(await stageCopy(fresh, token, { signal: job.signal, progress: (f) => stage(0.4 + 0.6 * f) }))
    cursor += entry.size
    job.progress?.((0.25 * rows.length) / index.projects.length)
  }
  check(compact === (version === 2), 'library history version')

  const { ids, size } = payload(originals)
  check(cursor + size === blob.size, 'truncated backup media or trailing bytes')
  const source = cursor
  for (const id of ids) {
    const asset = originals.get(id)!
    const file = blob.slice(cursor, cursor + asset.size)
    const hash = await hashBlob(file, {
      signal: job.signal,
      progress: (f) => job.progress?.(0.25 + (0.7 * (cursor - source + asset.size * f)) / size),
    })
    if (hash !== id) throw new Error('Library backup checksum mismatch. No projects were imported.')
    await ensureMedia({ assets: { [id]: asset } }, new Map([[id, file]]), new Set(), token, false)
    cursor += file.size
  }
  job.signal?.throwIfAborted()

  // New IDs and add-only writes make collisions abort the entire batch.
  await transaction(['catalog', 'leases'], 'readwrite', async (tx) => {
    await assertGate(tx, token)
    job.signal?.throwIfAborted()
    const catalog = tx.objectStore('catalog')
    for (const row of rows) catalog.add(row, row.id)
  })
  job.progress?.(1)
  return rows.map(({ id, name, time }) => ({ id, name, time }))
}
