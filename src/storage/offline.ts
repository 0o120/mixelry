/** Opt-in only. Looking up status never registers or updates a worker. */
function locationInfo() {
  const scope = new URL('./', document.baseURI)
  const script = new URL('mixelry-sw.js', scope)
  const prefix = 'mixelry:offline:v1:' + encodeURIComponent(scope.pathname) + '@'
  return { scope, script, prefix }
}

function available() {
  return (
    typeof window !== 'undefined' && window.isSecureContext && !!navigator.serviceWorker && !!window.caches
  )
}

async function registration() {
  const { scope, script } = locationInfo()
  // Match the exact scope. A parent site's worker may also control the URL.
  // WebKit can return a stale getRegistration() result after unregister.
  const existing = (await navigator.serviceWorker.getRegistrations()).find((row) => row.scope === scope.href)
  if (!existing) return
  for (const worker of [existing.installing, existing.waiting, existing.active]) {
    if (worker && worker.scriptURL !== script.href) {
      throw new Error(
        'A different app manages offline files at this address. Save a portable project instead.',
      )
    }
  }
  return existing
}

function installed(worker: ServiceWorker) {
  return new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(
      () => finish('The offline download timed out. Check your connection and retry.'),
      120_000,
    )
    function finish(message?: string) {
      window.clearTimeout(timeout)
      worker.removeEventListener('statechange', check)
      if (message) reject(new Error(message))
      else resolve()
    }
    function check() {
      if (worker.state === 'redundant')
        finish('Offline download failed. Check free space and your connection, then retry.')
      else if (['activated', 'activating', 'installed'].includes(worker.state)) finish()
    }
    worker.addEventListener('statechange', check)
    check()
  })
}

type CacheAction = 'status' | 'repair' | 'separation-status' | 'separation-enable' | 'separation-remove'
function inspect(worker: ServiceWorker, action: CacheAction) {
  return new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timeout = window.setTimeout(
      () => finish(false),
      action === 'repair' || action === 'separation-enable' ? 120_000 : 8_000,
    )
    function finish(ok: boolean) {
      window.clearTimeout(timeout)
      port1.close()
      resolve(ok)
    }
    port1.onmessage = (event) => finish(event.data?.app === 'mixelry' && event.data.ready === true)
    port1.onmessageerror = () => finish(false)
    try {
      worker.postMessage({ app: 'mixelry', version: 1, action }, [port2])
    } catch {
      finish(false)
    }
  })
}

async function change(action: () => Promise<void>) {
  if (!available())
    throw new Error('Offline mode needs HTTPS, service workers and browser storage. Keep a portable copy.')
  if (typeof navigator.locks?.request !== 'function') return action()
  return navigator.locks.request(locationInfo().prefix + 'change', action)
}

export async function offlineReady(): Promise<boolean> {
  try {
    if (!available()) return false
    const existing = await registration()
    const worker = existing?.active ?? existing?.waiting
    return worker ? await inspect(worker, 'status') : false
  } catch {
    return false
  }
}

/** The optional model runtime is separate from the offline shell. User
 * selected weight files never enter the deployment cache. */
export async function offlineSeparationReady(): Promise<boolean> {
  try {
    if (!available()) return false
    const worker = (await registration())?.active
    return worker ? await inspect(worker, 'separation-status') : false
  } catch {
    return false
  }
}

export async function setOfflineSeparation(enabled: boolean): Promise<void> {
  if (enabled && !(await offlineReady())) await enableOffline()
  return change(async () => {
    const current = await registration()
    if (!current?.active || current.waiting) {
      throw new Error(
        'Close and reopen the studio to finish its update before changing the separation cache.',
      )
    }
    if (!(await inspect(current.active, enabled ? 'separation-enable' : 'separation-remove'))) {
      throw new Error('The optional separation runtime could not be updated. Check storage and connectivity.')
    }
  })
}

export function enableOffline(): Promise<void> {
  return change(async () => {
    if (import.meta.env?.DEV)
      throw new Error(
        'Offline mode is available in a production build. Run npm run build and npm run preview.',
      )
    const { scope, script } = locationInfo()
    const previous = await registration()
    let next: ServiceWorkerRegistration
    try {
      next = previous
        ? await previous.update()
        : await navigator.serviceWorker.register(script.href, { scope: scope.href, updateViaCache: 'none' })
    } catch (error) {
      throw new Error(
        'Could not download the offline studio. Check your connection and browser storage settings.',
        { cause: error },
      )
    }
    const worker = next.installing ?? next.waiting ?? next.active
    if (!worker) throw new Error('The offline worker did not start. Please retry.')
    await installed(worker)
    if (!(await inspect(worker, 'status')) && !(await inspect(worker, 'repair'))) {
      throw new Error('Some offline files are missing. Reconnect and retry before closing the studio.')
    }
    // The browser activates an update once old controlled clients close.
    // Never force a reload, take control of a running tab or skip waiting.
  })
}

export function removeOffline(): Promise<void> {
  return change(async () => {
    const current = await registration()
    if (current?.installing) await installed(current.installing).catch(() => undefined)
    if (current) await current.unregister()
    const { prefix } = locationInfo()
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix)) await caches.delete(name)
    }
  })
}
