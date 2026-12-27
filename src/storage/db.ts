export const DATABASE = 'mixelry.studio'
const stores = [
  'catalog',
  'generations',
  'revisions',
  'journal',
  'leases',
  'media',
  'parts',
  'takes',
  'takeChunks',
] as const
export type Store = (typeof stores)[number]
let opening: Promise<IDBDatabase> | undefined

function open() {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Browser storage is unavailable. Save a portable copy before closing the tab.'))
      return
    }
    const request = indexedDB.open(DATABASE, 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Close other mixelry tabs to finish updating browser storage.'))
    }
    request.onupgradeneeded = () => {
      const db = request.result
      for (const store of stores) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store)
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open browser storage.'))
    request.onsuccess = () => {
      const db = request.result
      if (blocked) {
        db.close()
        return
      }
      db.onclose = () => {
        opening = undefined
      }
      db.onversionchange = () => {
        db.close()
        opening = undefined
      }
      resolve(db)
    }
  })
  opening.catch(() => {
    opening = undefined
  })
  return opening
}

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Storage request failed.'))
  })
}

/** Await only requests from the supplied transaction in fn. The public
 * promise resolves on complete, never on successful enqueue or put. */
export async function transaction<T>(
  names: Store[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => T | Promise<T>,
): Promise<T> {
  const db = await open()
  const tx = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted.'))
  })
  // Request-level errors may arrive before the final abort event.
  void done.catch(() => undefined)
  try {
    const value = await fn(tx)
    await done
    return value
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* A failed transaction may already be closed. */
    }
    await done.catch(() => undefined)
    throw error
  }
}

export function read<T>(store: Store, key: IDBValidKey) {
  return transaction([store], 'readonly', (tx) => result<T | undefined>(tx.objectStore(store).get(key)))
}

export function all<T>(store: Store) {
  return transaction([store], 'readonly', (tx) => result<T[]>(tx.objectStore(store).getAll()))
}

export function write(store: Store, key: IDBValidKey, value: unknown) {
  return transaction([store], 'readwrite', (tx) => {
    tx.objectStore(store).put(value, key)
  })
}

export function prefix(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])
}
