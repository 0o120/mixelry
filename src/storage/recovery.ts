import type { Asset, Job } from '../model'
import { read, result, transaction } from './db'
import { assertGate, guarded } from './guard'
import { BLOCK, hashBlob } from './hash'
import { directory, mediaKey, storedAddress, storedBytes, type Address } from './mediaStore'
import { generation, type Catalog } from './projects'
import { check, digestId, MAX_PAYLOAD, record, safeId } from './validate'
import { assertWriter } from './writer'

type Wanted = Pick<Asset, 'id' | 'size' | 'frames' | 'rate' | 'channels'>
type Candidate = Pick<Address, 'key' | 'size' | 'mode'>
type Match = Candidate & { id: string; before?: Address }
type Found = Match & { blob: Blob }
export type BrowserSearch = {
  projectId: string
  generation: string
  matches: Found[]
  checked: number
  unreadable: number
}
export type Recovery = Pick<BrowserSearch, 'projectId' | 'generation'> & { matches: Match[] }

const MAX_ITEMS = 250000
const MAX_CHUNKS = Math.ceil(MAX_PAYLOAD / BLOCK) + MAX_ITEMS
const changed = () => new Error('Local storage changed. Reopen the saved project and search again.')

async function snapshot(id: string) {
  check(safeId(id), 'recovery project')
  const catalog = await read<Catalog>('catalog', id)
  if (!catalog || catalog.deletedAt || catalog.id !== id || !digestId(catalog.current)) throw changed()
  const doc = await generation(catalog.current)
  if (doc.id !== id) throw changed()
  return { assets: doc.assets, hash: catalog.current }
}

function same(a: unknown, b: unknown, id: string) {
  if (a === undefined || b === undefined) return a === b
  return (
    storedAddress(a, id) &&
    storedAddress(b, id) &&
    a.key === b.key &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.created === b.created
  )
}

/** Scan only mixelry's own registry and block keys. The cursor never reads
 * take packets, decoded caches, imported archives or another database. */
function scan(
  table: 'parts' | 'media',
  visit: (key: IDBValidKey, value: unknown) => void,
  signal?: AbortSignal,
  range?: IDBKeyRange,
) {
  return transaction(
    [table],
    'readonly',
    (tx) =>
      new Promise<void>((resolve, reject) => {
        const store = tx.objectStore(table)
        const request = table === 'parts' ? store.openKeyCursor(range) : store.openCursor(range)
        let count = 0
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          try {
            signal?.throwIfAborted()
            const cursor = request.result
            if (!cursor) {
              resolve()
              return
            }
            check(++count <= (table === 'parts' ? MAX_CHUNKS : MAX_ITEMS), 'local search limit')
            visit(cursor.primaryKey, 'value' in cursor ? cursor.value : undefined)
            cursor.continue()
          } catch (error) {
            reject(error)
          }
        }
      }),
  )
}

/** Preserve unrecognized records, including an unknown generation's
 * address format. Never reassign a UUID owned by a different content ID. */
async function inventory(wanted: Set<string>, signal?: AbortSignal) {
  const current = new Map<string, Address>()
  const blocked = new Set<string>()
  const owners = new Map<string, string | null>()
  await scan(
    'media',
    (key, row) => {
      const id = digestId(key) ? key : ''
      const valid = !!id && storedAddress(row, id)
      if (wanted.has(id)) {
        if (valid) current.set(id, row)
        else blocked.add(id)
      }
      if (record(row) && mediaKey(row.key)) {
        owners.set(row.key, valid && !owners.has(row.key) ? id : null)
      }
    },
    signal,
  )
  const allowed = (key: string, id?: string) => {
    const owner = owners.get(key)
    return (
      owner === undefined || (!!owner && wanted.has(owner) && (!id || owner === id) && !blocked.has(owner))
    )
  }
  return { current, blocked, allowed }
}

async function candidates(sizes: Set<number>, allowed: (key: string) => boolean, job: Job) {
  const output: Candidate[] = []
  let unreadable = 0
  let bytes = 0
  function include(item: Candidate) {
    if (!sizes.has(item.size)) return
    bytes += item.size
    check(bytes <= MAX_PAYLOAD && output.length < MAX_ITEMS, 'local search size')
    output.push(item)
  }

  // Do not create the directory while searching. Ignore subdirectories
  // and every name other than the UUID format issued for original media.
  if (typeof navigator.storage?.getDirectory === 'function') {
    let dir: FileSystemDirectoryHandle | undefined
    try {
      dir = await directory(false)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) unreadable++
    }
    if (dir) {
      let count = 0
      for await (const [key, entry] of dir.entries()) {
        job.signal?.throwIfAborted()
        check(++count <= MAX_ITEMS, 'local search limit')
        if (!mediaKey(key) || entry.kind !== 'file' || !allowed(key)) continue
        let size: number
        try {
          size = (await entry.getFile()).size
        } catch {
          unreadable++
          continue
        }
        include({ key, mode: 'opfs', size })
      }
    }
  }
  job.progress?.(0.04)
  const groups = new Map<string, { count: number; valid: boolean }>()
  await scan(
    'parts',
    (key) => {
      if (!Array.isArray(key) || !mediaKey(key[0]) || !allowed(key[0])) return
      const id = key[0]
      const group = groups.get(id) ?? { count: 0, valid: true }
      if (key.length !== 2 || key[1] !== group.count) group.valid = false
      group.count++
      groups.set(id, group)
      check(groups.size <= MAX_ITEMS, 'local search limit')
    },
    job.signal,
  )
  const possibleCounts = new Set([...sizes].map((size) => Math.ceil(size / BLOCK)))
  for (const [key, { count, valid }] of groups) {
    job.signal?.throwIfAborted()
    if (!valid) {
      unreadable++
      continue
    }
    if (!possibleCounts.has(count)) continue
    const tail = await read<unknown>('parts', [key, count - 1])
    if (!(tail instanceof ArrayBuffer) || !tail.byteLength || tail.byteLength > BLOCK) {
      unreadable++
      continue
    }
    include({ key, mode: 'idb', size: (count - 1) * BLOCK + tail.byteLength })
  }
  return { output, bytes, unreadable }
}

async function inspect(item: Candidate, job: Job) {
  const cost = item.mode === 'idb' ? 0.35 : 0
  const blob = await storedBytes(item, { signal: job.signal, progress: (f) => job.progress?.(f * cost) })
  const digest = await hashBlob(blob, {
    signal: job.signal,
    progress: (f) => job.progress?.(cost + f * (1 - cost)),
  })
  job.signal?.throwIfAborted()
  return { blob, digest }
}

async function confirmBlocks(item: Candidate, signal?: AbortSignal) {
  if (item.mode !== 'idb') return
  let count = 0
  const range = IDBKeyRange.bound([item.key], [item.key + '\0'], false, true)
  await scan(
    'parts',
    (key) => {
      if (!Array.isArray(key) || key.length !== 2 || key[0] !== item.key || key[1] !== count) throw changed()
      count++
    },
    signal,
    range,
  )
  if (count !== Math.ceil(item.size / BLOCK)) throw changed()
}

/** Read-only search. Return bytes only for exact original hashes that
 * the requested, currently saved project already references. */
export async function findRetained(
  projectId: string,
  requested: Wanted[],
  job: Job = {},
): Promise<BrowserSearch> {
  job.signal?.throwIfAborted()
  const { assets, hash } = await snapshot(projectId)
  const wanted = new Map<string, number>()
  check(
    Array.isArray(requested) && requested.length > 0 && requested.length <= MAX_ITEMS,
    'local search targets',
  )
  for (const item of requested) {
    check(record(item) && digestId(item.id) && !wanted.has(item.id), 'local search target')
    const saved = assets[item.id]
    if (
      !saved ||
      item.size !== saved.size ||
      item.rate !== saved.rate ||
      item.channels !== saved.channels ||
      item.frames !== saved.frames
    )
      throw changed()
    wanted.set(item.id, item.size)
  }
  const registry = await inventory(new Set(wanted.keys()), job.signal)
  for (const key of registry.blocked) wanted.delete(key)
  const matches: Found[] = []
  const counts = new Map<number, number>()
  for (const size of wanted.values()) counts.set(size, (counts.get(size) ?? 0) + 1)
  const sizes = new Set(counts.keys())
  const options = sizes.size
    ? await candidates(sizes, registry.allowed, job)
    : { output: [], bytes: 0, unreadable: 0 }
  // A different tab may have relinked an original since this dialog
  // opened. Prefer that valid address over any detached duplicate.
  const location = (item: Candidate) => item.mode + '/' + item.key
  const live = new Set([...registry.current.values()].map(location))
  options.output.sort((a, b) => Number(live.has(location(b))) - Number(live.has(location(a))))
  let unreadable = options.unreadable + registry.blocked.size,
    checked = 0,
    offset = 0
  job.progress?.(0.1)
  for (const item of options.output) {
    job.signal?.throwIfAborted()
    if (!wanted.size) break
    if (sizes.has(item.size)) {
      try {
        const { blob, digest } = await inspect(item, {
          signal: job.signal,
          progress: (f) => job.progress?.(0.1 + (0.9 * (offset + item.size * f)) / options.bytes),
        })
        checked++
        if (wanted.get(digest) === item.size && registry.allowed(item.key, digest)) {
          matches.push({ ...item, id: digest, before: registry.current.get(digest), blob })
          wanted.delete(digest)
          const remaining = counts.get(item.size)! - 1
          counts.set(item.size, remaining)
          if (!remaining) sizes.delete(item.size)
        }
      } catch {
        job.signal?.throwIfAborted()
        unreadable++
      }
    }
    offset += item.size
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return { projectId, generation: hash, matches, checked, unreadable }
}

/** The editor verifies decoded dimensions before asking to link these
 * candidates. Under an exclusive maintenance gate, repeat the exact byte
 * checks and atomically change only missing or damaged registry pointers.
 * No revision, physical file, or chunk is created, removed or rewritten. */
export async function linkRetained(request: Recovery, owner: string, job: Job = {}) {
  const { projectId, generation: expected, matches } = request
  check(Array.isArray(matches) && matches.length > 0 && matches.length <= MAX_ITEMS, 'empty recovery')
  return guarded(
    'exclusive',
    async (token) => {
      const { assets, hash } = await snapshot(projectId)
      if (hash !== expected) throw changed()
      const ids = new Set<string>(),
        keys = new Set<string>()
      let total = 0,
        offset = 0
      for (const item of matches) {
        check(
          record(item) &&
            digestId(item.id) &&
            mediaKey(item.key) &&
            !ids.has(item.id) &&
            !keys.has(item.key) &&
            (item.mode === 'opfs' || item.mode === 'idb') &&
            assets[item.id]?.size === item.size,
          'recovery match',
        )
        ids.add(item.id)
        keys.add(item.key)
        total += item.size
      }
      const registry = await inventory(ids, job.signal)
      for (const item of matches) {
        if (
          registry.blocked.has(item.id) ||
          !registry.allowed(item.key, item.id) ||
          !same(registry.current.get(item.id), item.before, item.id)
        )
          throw changed()
        await confirmBlocks(item, job.signal)
        const { digest } = await inspect(item, {
          signal: job.signal,
          progress: (f) => job.progress?.((0.98 * (offset + item.size * f)) / total),
        })
        if (digest !== item.id) throw changed()
        offset += item.size
      }

      job.signal?.throwIfAborted()
      await transaction(['leases', 'catalog', 'media'], 'readwrite', async (tx) => {
        await assertGate(tx, token)
        await assertWriter(tx, projectId, owner)
        const project = await result<Catalog | undefined>(tx.objectStore('catalog').get(projectId))
        if (!project || project.current !== hash || project.deletedAt) throw changed()
        const media = tx.objectStore('media')
        for (const item of matches) {
          const { id, key, size, mode, before } = item
          const row = await result<unknown>(media.get(id))
          if (!same(row, before, id)) throw changed()
          job.signal?.throwIfAborted()
          if (before && before.key === key && before.mode === mode && before.size === size) continue
          const address: Address = { id, key, size, mode, created: Date.now() }
          if (before) media.put(address, id)
          else media.add(address, id)
        }
      })
      job.progress?.(1)
      return [...ids]
    },
    job.signal,
  )
}
