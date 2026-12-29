import { id } from '../domain'
import type { Job } from '../model'
import { MAX_BYTES, MAX_META, patchCheck } from './state'

/** Summary keys are strings, payload keys are [id,index]. Native Blob
 * storage can fail in private WebKit contexts, so write byte blocks.
 * Listing patches never traverses the payloads. */
export type Summary = {
  id: string
  name: string
  time: number
  size: number
  bundled: boolean
  pending?: boolean
}
type Entry = Summary & { file?: Blob }
const DB = 'mixelry.patches'
const STORE = 'patches'
const BLOCK = 2 * 1024 ** 2
const range = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
async function run<T>(write: boolean, fn: (store: IDBObjectStore) => Promise<T>) {
  if (typeof indexedDB === 'undefined')
    throw Error('Browser storage is unavailable. Open a patch file instead.')
  const opening = indexedDB.open(DB, 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE)
  const db = await request(opening)
  try {
    const tx = db.transaction(
      STORE,
      write ? 'readwrite' : 'readonly',
      write ? { durability: 'strict' } : undefined,
    )
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? Error('The patch library operation was interrupted.'))
    })
    void done.catch(() => undefined)
    try {
      const result = await fn(tx.objectStore(STORE))
      await done
      return result
    } catch (e) {
      try {
        tx.abort()
      } catch {
        /* Already settled. */
      }
      await done.catch(() => undefined)
      throw e
    }
  } finally {
    db.close()
  }
}
export async function saveLocal(name: string, file: Blob, bundled: boolean, job: Job = {}) {
  const key = id(),
    row: Summary = { id: key, name, size: file.size, bundled, time: Date.now() }
  job.signal?.throwIfAborted()
  await run(true, (s) => request(s.add({ ...row, pending: true }, key)))
  try {
    let index = 0
    for (let from = 0; from < file.size; from += BLOCK) {
      job.signal?.throwIfAborted()
      const bytes = await file.slice(from, from + BLOCK).arrayBuffer()
      patchCheck(bytes.byteLength === Math.min(BLOCK, file.size - from), 'Incomplete patch read.')
      await run(true, async (s) => {
        const stage = await request<Entry | undefined>(s.get(key))
        patchCheck(stage?.pending, 'This patch save has been cancelled.')
        job.signal?.throwIfAborted()
        await request(s.add(bytes, [key, index]))
      })
      index++
      job.progress?.((from + bytes.byteLength) / file.size)
    }
    await run(true, async (s) => {
      patchCheck((await request(s.count(range(key)))) === index, 'A saved patch block is missing.')
      job.signal?.throwIfAborted()
      await request(s.put(row, key))
    })
  } catch (error) {
    await removeLocal(key).catch(() => undefined)
    throw error
  }
  return key
}

export async function localPatches(): Promise<Summary[]> {
  const rows = await run<Entry[]>(false, (s) => request(s.getAll(IDBKeyRange.bound('', '\uffff'))))
  return rows
    .filter((r) => !r?.pending || Date.now() - r.time > 3600000)
    .map((r) => {
      const size = r?.file?.size ?? r?.size
      patchCheck(
        r &&
          typeof r.id === 'string' &&
          typeof r.name === 'string' &&
          typeof r.bundled === 'boolean' &&
          Number.isSafeInteger(size) &&
          Number.isSafeInteger(r.time),
        'A patch library entry is unreadable.',
      )
      return { id: r.id, name: r.name, bundled: r.bundled, time: r.time, size, pending: r.pending }
    })
    .sort((a, b) => b.time - a.time)
}
export async function loadLocal(key: string) {
  return run(false, async (s) => {
    const item = await request<Entry | undefined>(s.get(key))
    patchCheck(item?.id === key && !item.pending, 'This local patch is missing. Refresh the list.')
    if (item.file instanceof Blob) return item.file
    patchCheck(
      Number.isSafeInteger(item.size) && item.size >= 48 && item.size <= MAX_BYTES + MAX_META + 48,
      'Invalid local patch size.',
    )
    const chunks: Blob[] = []
    for (let from = 0; from < item.size; from += BLOCK) {
      const bytes = await request<ArrayBuffer>(s.get([key, chunks.length]))
      patchCheck(
        bytes instanceof ArrayBuffer && bytes.byteLength === Math.min(BLOCK, item.size - from),
        'A saved patch block is unreadable.',
      )
      chunks.push(new Blob([bytes]))
    }
    return new Blob(chunks, { type: 'application/x-mixelry-patch' })
  })
}
export async function removeLocal(key: string) {
  await run(true, async (s) => {
    await request(s.delete(range(key)))
    await request(s.delete(key))
  })
}
