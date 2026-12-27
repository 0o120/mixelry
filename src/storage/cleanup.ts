import { all, prefix, result, transaction } from './db'
import { guarded, assertGate } from './guard'
import { directory, loadAsset, mediaKey, storedAddress, type Address } from './mediaStore'
import { generation, type Catalog, type Journal } from './projects'
import { dependency, isCheckpoint, isRevisionAddress, RevisionReader, type Document } from './local'
import { check, digestId, integer, record } from './validate'
import { BLOCK } from './hash'

export type CleanupReport = {
  /** Unique, unreachable storage file keys. */
  files: number
  /** Logical payload bytes, independent of browser-specific disk overhead. */
  bytes: number
  revisions: number
  generations: number
  chunks: number
}

async function retained() {
  const manifests = new Set<string>()
  for (const row of await all<Catalog>('catalog')) {
    // Includes all entries in the trash and both publication generations.
    manifests.add(row.current)
    if (row.previous) manifests.add(row.previous)
  }
  for (const item of await all<Journal>('journal')) {
    manifests.add(item.generation)
    if (item.base) manifests.add(item.base)
  }
  const revisions = new Set<string>(),
    media = new Map<string, number>()
  for (const hash of manifests) {
    // Fail closed if any live manifest is corrupt. Unreachable data could
    // contain the sole usable copy of a damaged project's assets.
    const root = await generation(hash)
    for (const ref of root.revisions) {
      revisions.add(ref.hash)
      const basis = dependency(ref.hash)
      if (basis) revisions.add(basis)
    }
    for (const { id, size } of Object.values(root.assets)) {
      check(!media.has(id) || media.get(id) === size, 'conflicting saved media sizes')
      media.set(id, size)
    }
  }
  return { manifests, revisions, media }
}

async function documentKeys(store: 'revisions' | 'generations', used: Set<string>, report: CleanupReport) {
  return transaction([store], 'readonly', async (tx) => {
    const db = tx.objectStore(store)
    const keys = (await result(db.getAllKeys())).filter(
      (id): id is string =>
        typeof id === 'string' &&
        (store === 'revisions' ? isRevisionAddress(id) || isCheckpoint(id) : digestId(id)) &&
        !used.has(id),
    )
    const encoder = new TextEncoder()
    const detached: string[] = []
    for (const id of keys) {
      const row = await result<Document>(db.get(id))
      if (
        !record(row) ||
        Object.keys(row).length !== 2 ||
        typeof row.text !== 'string' ||
        !integer(row.created, 0, Number.MAX_SAFE_INTEGER)
      )
        continue
      report.bytes += encoder.encode(row.text).length
      detached.push(id)
    }
    report[store] = detached.length
    return detached
  })
}

async function findChunks(used: Set<string>, report: CleanupReport, sizes: Set<number>) {
  const counts = new Map<string, { bytes: number; parts: number }>()
  await transaction(
    ['parts'],
    'readonly',
    (tx) =>
      new Promise<void>((resolve, reject) => {
        const parts = tx.objectStore('parts')
        const cursor = parts.openKeyCursor()
        cursor.onerror = () => reject(cursor.error)
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) {
            resolve()
            return
          }
          const key = row.key,
            id = Array.isArray(key) ? key[0] : undefined
          if (!mediaKey(id) || used.has(id)) {
            row.continue()
            return
          }
          if (!Array.isArray(key) || key.length !== 2 || !integer(key[1], 0, Number.MAX_SAFE_INTEGER)) {
            // A future chunk representation could share this prefix.
            used.add(id)
            counts.delete(id)
            row.continue()
            return
          }
          const entry = parts.get(key)
          entry.onerror = () => reject(entry.error)
          entry.onsuccess = () => {
            if (
              entry.result instanceof ArrayBuffer &&
              entry.result.byteLength > 0 &&
              entry.result.byteLength <= BLOCK
            ) {
              const count = counts.get(id) ?? { bytes: 0, parts: 0 }
              count.bytes += entry.result.byteLength
              count.parts++
              counts.set(id, count)
            } else {
              used.add(id)
              counts.delete(id)
            }
            row.continue()
          }
        }
      }),
  )
  for (const { bytes, parts } of counts.values()) {
    sizes.add(bytes)
    report.chunks += parts
    report.bytes += bytes
  }
  return new Set(counts.keys())
}

async function findFiles(
  used: Set<string>,
  report: CleanupReport,
  containsOpfs: boolean,
  sizes: Set<number>,
) {
  const keys = new Set<string>()
  if (!navigator.storage?.getDirectory) {
    if (containsOpfs) throw new Error('File storage is unavailable. Retry cleanup in the original browser.')
    return keys
  }
  let dir: FileSystemDirectoryHandle
  try {
    dir = await directory(false)
  } catch (error) {
    // Playwright WebKit on Windows exposes getDirectory but can return
    // UnknownError in a private context. IDB-only cleanup remains safe.
    if (
      !containsOpfs &&
      error instanceof DOMException &&
      ['NotFoundError', 'SecurityError', 'NotAllowedError', 'UnknownError'].includes(error.name)
    )
      return keys
    throw error
  }
  for await (const [key, file] of dir.entries()) {
    if (file.kind !== 'file' || !mediaKey(key) || used.has(key)) continue
    const snapshot = await file.getFile()
    report.bytes += snapshot.size
    sizes.add(snapshot.size)
    keys.add(key)
  }
  return keys
}

/** Re-evaluate reachability under an exclusive gate for both preview and
 * execution. No user-provided list of paths or stale preview is trusted. */
export function sweep(remove: boolean): Promise<CleanupReport> {
  return guarded('exclusive', async (token) => {
    const roots = await retained()
    const report: CleanupReport = { files: 0, bytes: 0, revisions: 0, generations: 0, chunks: 0 }
    const liveKeys = new Set<string>()
    const liveIds = new Set<string>()
    const sizes = new Set<number>()
    const addresses: Address[] = []
    const registry = await all<Address>('media')
    for (const row of registry) {
      check(storedAddress(row, row?.id), 'unrecognized local media registry')
      if (roots.media.has(row.id)) {
        check(
          !liveIds.has(row.id) && !liveKeys.has(row.key) && row.size === roots.media.get(row.id),
          'stored media address',
        )
        liveIds.add(row.id)
        liveKeys.add(row.key)
      } else addresses.push(row)
    }
    // A missing address can make the last valid file appear detached.
    // Do not even offer it in the cleanup preview.
    if (liveIds.size !== roots.media.size)
      throw new Error('A saved media link is missing. Recover or locate the original before cleanup.')
    const generations = await documentKeys('generations', roots.manifests, report)
    const revisions = await documentKeys('revisions', roots.revisions, report)
    const chunks = await findChunks(liveKeys, report, sizes)
    const files = await findFiles(
      liveKeys,
      report,
      registry.some((row) => row.mode === 'opfs'),
      sizes,
    )
    const detached = addresses.filter((row) => !liveKeys.has(row.key))
    report.files = new Set([...detached.map((row) => row.key), ...chunks, ...files]).size
    if (!remove) return report

    // A damaged revision or address can leave a usable recovery copy
    // outside the graph. Verify before any matching data can be deleted.
    if (generations.length || revisions.length || report.files) {
      const reader = new RevisionReader()
      for (const hash of roots.revisions) if (!isCheckpoint(hash)) await reader.load(hash)
    }
    if (sizes.size)
      for (const [id, size] of roots.media)
        if (sizes.has(size)) {
          try {
            await loadAsset({ id, size })
          } catch (error) {
            throw new Error('A saved original is missing or damaged. Relink it before cleanup.', {
              cause: error,
            })
          }
        }

    await transaction(['leases', 'media', 'generations', 'revisions', 'parts'], 'readwrite', async (tx) => {
      await assertGate(tx, token)
      for (const key of generations) tx.objectStore('generations').delete(key)
      for (const key of revisions) tx.objectStore('revisions').delete(key)
      for (const item of detached) tx.objectStore('media').delete(item.id)
      for (const key of chunks) tx.objectStore('parts').delete(prefix(key))
    })
    // Immutable keys are never reused. If interrupted, a later scan sees
    // only detached UUID files in mixelry's own media directory.
    if (files.size) {
      const dir = await directory(false)
      for (const key of files) {
        try {
          await dir.removeEntry(key)
        } catch (error) {
          if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
        }
      }
    }
    return report
  })
}
