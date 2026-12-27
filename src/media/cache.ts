import type { Sources } from '../model'

const namespace = 'mixelry/cache/decoded-v1/'
const namePattern = /^([a-f0-9]{64})\.f32$/
export const fileName = (id: string) => id + '.f32'
export const lockName = (id: string) => namespace + id
export const FOOTER_BYTES = 512
export const FOOTER_VERSION = 'mixelry.decoded-f32.1'
export const CACHE_LIMIT = 4 * 1024 ** 3
export const FALLBACK_LIMIT = 1536 * 1024 ** 2
const leases = new Map<string, () => void>()

function lease(id: string) {
  if (leases.has(id)) return
  let release!: () => void
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  leases.set(id, release)
  void navigator.locks
    .request(lockName(id), { mode: 'shared' }, () => done)
    .catch(() => {
      leases.delete(id)
    })
}

/** Keep only lock-release callbacks, never the project or its media. */
export function syncCacheLeases(sources: Sources) {
  if (!globalThis.navigator?.locks) return
  const active = new Set<string>()
  for (const source of Object.values(sources)) {
    if (source.stream?.backing !== 'opfs') continue
    const id = source.stream.id
    lease(id)
    active.add(id)
  }
  for (const [id, release] of leases) {
    if (!active.has(id)) {
      release()
      leases.delete(id)
    }
  }
}

export async function cacheDirectory(create = false) {
  const root = await navigator.storage.getDirectory()
  const app = await root.getDirectoryHandle('mixelry', { create })
  const cache = await app.getDirectoryHandle('cache', { create })
  return cache.getDirectoryHandle('decoded-v1', { create })
}

export type Footer = {
  version: typeof FOOTER_VERSION
  id: string
  digest: string
  frames: number
  rate: number
  channels: number
  firstTimestamp?: string
  decoder?: string
}
export async function footer(file: Blob, id: string): Promise<Footer | undefined> {
  if (file.size <= FOOTER_BYTES) return
  const raw = (await file.slice(-FOOTER_BYTES).text()).split('\0')[0]
  let value: Footer
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (
    !value ||
    value.version !== FOOTER_VERSION ||
    value.id !== id ||
    !/^[a-f0-9]{64}$/.test(value.digest) ||
    !Number.isSafeInteger(value.frames) ||
    value.frames <= 0 ||
    !Number.isSafeInteger(value.channels) ||
    value.channels < 1 ||
    value.channels > 32 ||
    !Number.isSafeInteger(value.rate) ||
    value.rate < 1000 ||
    value.rate > 768000 ||
    value.frames * value.channels * 4 !== file.size - FOOTER_BYTES ||
    (value.firstTimestamp !== undefined &&
      (typeof value.firstTimestamp !== 'string' || !Number.isFinite(+value.firstTimestamp)))
  )
    return
  return value
}

/** Explicit cleanup visits this algorithm's cache only. Unknown files,
 * incomplete identity checks, missing locks and in-use pages are retained. */
export async function cleanupDecodedCache() {
  const result = { files: 0, bytes: 0, kept: 0 }
  if (!globalThis.navigator?.locks || !navigator.storage?.getDirectory) return result
  Object.assign(result, await (await import('./member')).cleanupMembers())
  const directory = await cacheDirectory().catch(() => undefined)
  if (!directory) return result
  for await (const [name, handle] of directory.entries()) {
    const match = namePattern.exec(name)
    if (!match || handle.kind !== 'file') continue
    const id = match[1]
    if (leases.has(id)) {
      result.kept++
      continue
    }
    await navigator.locks
      .request(lockName(id), { ifAvailable: true }, async (lock) => {
        if (!lock) {
          result.kept++
          return
        }
        const file = await handle.getFile()
        if (!(await footer(file, id))) {
          result.kept++
          return
        }
        await directory.removeEntry(name)
        result.files++
        result.bytes += file.size
      })
      .catch(() => {
        result.kept++
      })
  }
  return result
}
