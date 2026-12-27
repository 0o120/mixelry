import { result, transaction } from './db'

const LIFE = 120_000
type Gate = { token: string; mode: LockMode; expires: number; native: boolean }
const key = (token: string) => ['maintenance', token]
const busy = () => new Error('Browser storage is busy. Retry after the current save or cleanup finishes.')

async function register(mode: LockMode, native: boolean) {
  const token = crypto.randomUUID()
  await transaction(['leases'], 'readwrite', async (tx) => {
    const leases = tx.objectStore('leases')
    const keys = IDBKeyRange.bound(key(''), key('\uffff'))
    const others = await result<Gate[]>(leases.getAll(keys))
    const now = Date.now()
    for (const prior of others) {
      const conflicts = prior.mode === 'exclusive' || mode === 'exclusive'
      // Native conflicting locks cannot coexist. A leftover native claim
      // therefore belongs to a worker terminated before its finally block.
      if (prior.expires < now || (conflicts && native && prior.native)) leases.delete(key(prior.token))
      else if (conflicts) throw busy()
    }
    leases.add({ token, mode, native, expires: now + LIFE } satisfies Gate, key(token))
  })
  return token
}

async function renew(token: string) {
  await transaction(['leases'], 'readwrite', async (tx) => {
    const leases = tx.objectStore('leases')
    const gate = await result<Gate | undefined>(leases.get(key(token)))
    if (gate) leases.put({ ...gate, expires: Date.now() + LIFE }, key(token))
  })
}

/** Check in the very transaction that publishes or removes data. A suspended
 * fallback worker cannot commit after its lease was reclaimed. */
export async function assertGate(tx: IDBTransaction, token: string) {
  if (!(await result(tx.objectStore('leases').getKey(key(token))))) throw busy()
}

/** Native shared/exclusive locks handle failure quickly. The IDB gate also
 * coordinates browsers without Web Locks and fences paused writers. */
export async function guarded<T>(
  mode: LockMode,
  action: (token: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted()
  const run = async (native: boolean) => {
    const token = await register(mode, native)
    const timer = setInterval(() => {
      void renew(token).catch(() => undefined)
    }, LIFE / 3)
    try {
      signal?.throwIfAborted()
      return await action(token)
    } finally {
      clearInterval(timer)
      await transaction(['leases'], 'readwrite', (tx) => {
        tx.objectStore('leases').delete(key(token))
      }).catch(() => undefined) // Expiration also releases a crashed worker.
    }
  }
  if (typeof navigator.locks?.request !== 'function') return run(false)
  return navigator.locks.request('mixelry.storage.maintenance', { mode, signal }, () => run(true))
}
