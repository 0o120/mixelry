import { result, transaction } from './db'
import { safeId } from './validate'

const LIFETIME = 45_000

type Lease = { owner: string; expires: number; native: boolean }
type Writer = {
  owner: string
  acquired: Promise<boolean>
  releaseNative?: () => void
  finished?: Promise<void>
  timer?: ReturnType<typeof setInterval>
}
const writers = new Map<string, Writer>()
const releasing = new Map<string, Promise<void>>()

export function conflict() {
  return new Error('This project is open for editing in another tab. Close that tab or save a copy.')
}

/** Fence delayed worker messages. A new owner invalidates all old writes,
 * including those from a suspended tab returning after a lease timed out. */
export async function assertWriter(tx: IDBTransaction, id: string, owner: string) {
  const lease = await result<Lease | undefined>(tx.objectStore('leases').get(id))
  if (!lease || lease.owner !== owner) throw conflict()
}

async function claim(id: string, writer: Writer, native: boolean) {
  return transaction(['leases'], 'readwrite', async (tx) => {
    const leases = tx.objectStore('leases')
    const prior = await result<Lease | undefined>(leases.get(id))
    const now = Date.now()
    // The native lock was actually granted. A remaining native record is
    // stale after closing/crashing a tab. IDB-only leases must still expire.
    if (prior && prior.owner !== writer.owner && prior.expires > now && !(native && prior.native))
      return false
    if (writers.get(id) !== writer) return false
    leases.put({ owner: writer.owner, expires: now + LIFETIME, native } satisfies Lease, id)
    return true
  })
}

async function heartbeat(id: string, writer: Writer) {
  return transaction(['leases'], 'readwrite', async (tx) => {
    const leases = tx.objectStore('leases')
    const prior = await result<Lease | undefined>(leases.get(id))
    if (!prior || prior.owner !== writer.owner) {
      if (writers.get(id) === writer) releaseWriter(id)
      return
    }
    leases.put({ ...prior, expires: Date.now() + LIFETIME }, id)
  })
}

function nativeLock(id: string, writer: Writer, opening: boolean) {
  return new Promise<boolean>((resolve, reject) => {
    // An old document may still be releasing its lock on reload. Wait only
    // during project open and only before the read. Never promote stale data.
    const wait = opening ? new AbortController() : undefined
    const timeout = wait && setTimeout(() => wait.abort(), 350)
    const options = wait ? { signal: wait.signal } : { ifAvailable: true }
    writer.finished = navigator.locks
      .request('mixelry.writer.' + id, options, async (lock) => {
        clearTimeout(timeout)
        if (!lock || writers.get(id) !== writer) return resolve(false)
        const held = new Promise<void>((release) => {
          writer.releaseNative = release
        })
        try {
          const ok = await claim(id, writer, true)
          resolve(ok)
          if (ok) await held
        } catch (error) {
          // Forward the failure directly to the caller. A rejected native
          // lock callback can also surface as a page error in Firefox.
          reject(error)
        }
      })
      .catch((error) => {
        clearTimeout(timeout)
        if (wait?.signal.aborted && error?.name === 'AbortError') resolve(false)
        else reject(error)
      })
  })
}

async function acquire(id: string, writer: Writer, opening: boolean) {
  try {
    const granted = await (typeof navigator.locks?.request === 'function'
      ? nativeLock(id, writer, opening)
      : claim(id, writer, false))
    if (!granted || writers.get(id) !== writer) return false
    writer.timer = setInterval(() => {
      // Publication always checks the durable token again. A temporarily
      // unavailable database must not turn this into an unhandled rejection.
      void heartbeat(id, writer).catch(() => undefined)
    }, LIFETIME / 3)
    return true
  } finally {
    if (!writer.timer && writers.get(id) === writer) releaseWriter(id)
  }
}

export function hasWriter(id: string) {
  return writers.has(id)
}

export function acquireWriter(id: string, purpose: 'open' | 'edit' = 'edit'): Promise<boolean> {
  if (!safeId(id)) return Promise.reject(new Error('Invalid project ID.'))
  const prior = writers.get(id)
  if (prior) return prior.acquired
  const writer: Writer = { owner: crypto.randomUUID(), acquired: Promise.resolve(false) }
  writers.set(id, writer)
  const retiring = releasing.get(id)
  const start = () => acquire(id, writer, purpose === 'open')
  writer.acquired = retiring ? retiring.then(start) : start()
  return writer.acquired
}

export async function writerToken(id: string) {
  if (!(await acquireWriter(id))) throw conflict()
  const current = writers.get(id)
  if (!current) throw conflict()
  return current.owner
}

export function releaseWriter(id: string) {
  const writer = writers.get(id)
  if (!writer) return releasing.get(id) ?? Promise.resolve()
  writers.delete(id)
  clearInterval(writer.timer)
  writer.releaseNative?.()
  const removeLease = transaction(['leases'], 'readwrite', async (tx) => {
    const leases = tx.objectStore('leases')
    const prior = await result<Lease | undefined>(leases.get(id))
    if (prior?.owner === writer.owner) leases.delete(id)
  }).catch(() => {
    // Expiration or a new native lock also clears stale owners after a crash.
  })
  const done = Promise.all([removeLease, writer.finished]).then(() => {
    if (releasing.get(id) === done) releasing.delete(id)
  })
  releasing.set(id, done)
  return done
}
