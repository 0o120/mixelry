import type { Entry, Job } from '../model'
import { validFolderItem, type IndexedItem } from './catalog'
import { scan } from './scanClient'

export const databaseName = 'mixelry.library.index.v1'
const table = 'sounds'

function openIndex() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    let blocked = false
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(table))
        request.result.createObjectStore(table, { keyPath: 'asset.id' })
    }
    request.onblocked = () => {
      blocked = true
      reject(new Error('Close older mixelry tabs before reconnecting this index.'))
    }
    request.onerror = () => reject(request.error ?? new Error('Local database unavailable.'))
    request.onsuccess = () => {
      const db = request.result
      if (blocked) {
        db.close()
        return
      }
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}
async function transaction<T>(
  mode: IDBTransactionMode,
  queue: (store: IDBObjectStore) => () => T,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const db = await openIndex()
  try {
    return await new Promise<T>((resolve, reject) => {
      signal?.throwIfAborted()
      const tx = db.transaction(table, mode)
      const abort = () => {
        try {
          tx.abort()
        } catch {
          /* already committed */
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
      const cleanup = () => signal?.removeEventListener('abort', abort)
      tx.onabort = () => {
        cleanup()
        reject(signal?.reason ?? tx.error ?? new Error('Index update cancelled.'))
      }
      try {
        const finish = queue(tx.objectStore(table))
        tx.oncomplete = () => {
          cleanup()
          try {
            resolve(finish())
          } catch (error) {
            reject(error)
          }
        }
      } catch (error) {
        cleanup()
        abort()
        reject(error)
      }
    })
  } finally {
    db.close()
  }
}

type State = {
  ready: boolean
  temporary: boolean
  items: Map<string, IndexedItem>
  linked: number
  warning: string
}
type Event = 'clear' | 'update'
/** Only technical metadata and compact waveforms cross the IndexedDB
 * boundary. File permissions are session-local, reconnected by their digest. */
export class DirectoryIndex {
  private readonly files = new Map<string, File>()
  private listeners = new Set<() => void>()
  private channel?: BroadcastChannel
  private loading?: Promise<void>
  private generation = 0
  private state: State = { ready: false, temporary: false, items: new Map(), linked: 0, warning: '' }
  snapshot = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    if (!this.channel && typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(databaseName)
        this.channel.onmessage = (event: MessageEvent<Event>) => {
          if (event.data === 'clear') this.clearSession()
          else if (event.data === 'update') void this.open(true)
        }
      } catch {
        /* private browsing can deny cross-tab messaging */
      }
    }
    return () => {
      this.listeners.delete(fn)
      if (!this.listeners.size) {
        this.channel?.close()
        this.channel = undefined
      }
    }
  }
  private publish(value: Partial<State>, event?: Event) {
    this.generation++
    this.state = { ...this.state, ...value, linked: this.files.size }
    if (event && !this.state.temporary) this.channel?.postMessage(event)
    for (const notify of this.listeners) notify()
  }
  private clearSession() {
    this.files.clear()
    this.publish({ items: new Map() })
  }
  open(refresh = false) {
    if (this.loading) return this.loading
    if (this.state.ready && (!refresh || this.state.temporary)) return Promise.resolve()
    const before = this.generation
    const read = transaction('readonly', (store) => {
      const request = store.getAll()
      return () => request.result as unknown[]
    })
    this.loading = read
      .then(
        (rows) => {
          if (before !== this.generation) return
          const valid = rows.filter(validFolderItem)
          const items = new Map(valid.map((row) => [row.asset.id, row]))
          for (const id of this.files.keys()) if (!items.has(id)) this.files.delete(id)
          this.publish({
            items,
            ready: true,
            temporary: false,
            warning: valid.length !== rows.length ? 'Some unreadable index records were ignored.' : '',
          })
        },
        () => {
          if (before === this.generation)
            this.publish({
              ready: true,
              temporary: true,
              warning: 'Browser storage unavailable. The folder index lasts only until this tab reloads.',
            })
        },
      )
      .finally(() => {
        this.loading = undefined
      })
    return this.loading
  }
  selected(id: string) {
    return this.files.get(id)
  }
  disconnect(id?: string) {
    if (id) this.files.delete(id)
    else this.files.clear()
    this.publish({})
  }
  async index(files: File[], group: string, job: Job) {
    await this.open()
    job.signal?.throwIfAborted()
    const before = this.generation
    const result = await scan(
      { mode: 'index', group, files, known: [...this.state.items.keys()] },
      { signal: job.signal, progress: (f) => job.progress?.(f * 0.95) },
    )
    job.signal?.throwIfAborted()
    if (this.generation !== before)
      throw new Error('The index changed during the scan. Reconnect the selection again.')
    if (result.entries.some((row) => !validFolderItem(row)))
      throw new Error('Invalid index metadata. Choose a different file.')
    if (result.entries.length && !this.state.temporary) {
      await transaction(
        'readwrite',
        (store) => {
          for (const row of result.entries) store.add(row)
          return () => undefined
        },
        job.signal,
      )
    }
    const items = new Map(this.state.items)
    for (const item of result.entries) items.set(item.asset.id, item)
    const connected = new Set<string>()
    for (const { id, i } of result.found)
      if (items.has(id) && !connected.has(id)) {
        this.files.set(id, files[i])
        connected.add(id)
      }
    this.publish({ items }, result.entries.length ? 'update' : undefined)
    job.progress?.(1)
    return { ...result, connected: connected.size }
  }
  async edit(id: string, patch: Partial<Entry>) {
    const update = (current: IndexedItem | undefined) => {
      if (!current) throw new Error('The selected index record has been removed.')
      const changed = { ...current, entry: { ...current.entry, ...patch, assetId: id } }
      if (!validFolderItem(changed)) throw new Error('Choose valid library details.')
      return changed
    }
    let next = update(this.state.items.get(id))
    if (!this.state.temporary) {
      await transaction('readwrite', (store) => {
        const request = store.get(id)
        request.onsuccess = () => {
          try {
            if (!validFolderItem(request.result)) throw new Error('Missing library record.')
            next = update(request.result)
            store.put(next)
          } catch {
            store.transaction.abort()
          }
        }
        return () => undefined
      })
    }
    const items = new Map(this.state.items)
    if (!items.has(id)) return
    items.set(id, next)
    this.publish({ items }, 'update')
  }
  async remove(id?: string) {
    if (!this.state.temporary) {
      await transaction('readwrite', (store) => {
        if (id) store.delete(id)
        else store.clear()
        return () => undefined
      })
    }
    const items = new Map(this.state.items)
    if (id) {
      items.delete(id)
      this.files.delete(id)
    } else {
      items.clear()
      this.files.clear()
    }
    this.publish({ items }, id ? 'update' : 'clear')
  }
}

export const directoryIndex = new DirectoryIndex()
