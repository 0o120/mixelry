import { delivery, profiles, verify } from './separation-four-model'

const tab: ArrayBuffer[] = []
export function preflight() {
  const worker = new Worker(new URL('./separation-four-worker.ts', import.meta.url), { type: 'module' })
  return new Promise<boolean>((resolve, reject) => {
    worker.onerror = (e) => {
      worker.terminate()
      reject(Error(e.message))
    }
    worker.onmessage = (e) => {
      worker.terminate()
      resolve(e.data.error === 'Error: Invalid experiment.')
    }
    worker.postMessage({ models: [], gpu: false, repeat: 1 })
  })
}
export async function load() {
  if (tab.length) throw Error('Models already in tab.')
  const ready: ArrayBuffer[] = []
  const elapsed: number[] = []
  for (const [i, profile] of profiles.entries()) {
    const start = performance.now()
    const control = new AbortController()
    const timer = setTimeout(() => control.abort(), 90000)
    try {
      const response = await fetch(profile.url, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: control.signal,
      })
      if (
        response.status !== 200 ||
        !response.body ||
        !(response.url === profile.url || response.url.startsWith(delivery))
      )
        throw Error('Unexpected response for ' + profile.name)
      const length = response.headers.get('content-length')
      if (length !== null && +length !== profile.bytes) throw Error('Incorrect length for ' + profile.name)
      const bytes = new Uint8Array(profile.bytes)
      const reader = response.body.getReader()
      let used = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (used + value.length > bytes.length) throw Error('Oversized graph.')
        bytes.set(value, used)
        used += value.length
      }
      reader.releaseLock()
      if (used !== profile.bytes) throw Error('Short response for ' + profile.name)
      await verify(bytes.buffer, i)
      ready.push(bytes.buffer)
      elapsed.push(performance.now() - start)
      console.info('Verified ' + profile.name + ' ' + profile.bytes)
    } finally {
      clearTimeout(timer)
      control.abort()
    }
  }
  tab.push(...ready)
  return elapsed
}
export function clear() {
  tab.length = 0
}

export function run(options: { gpu: boolean; cancel?: boolean; repeat?: number }) {
  if (tab.length !== profiles.length) throw Error('Load and verify all four models before the benchmark.')
  const started = performance.now()
  const worker = new Worker(new URL('./separation-four-worker.ts', import.meta.url), { type: 'module' })
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.terminate()
      reject(Error('Worker stalled.'))
    }, 240000)
    function end() {
      clearTimeout(timeout)
      worker.terminate()
    }
    worker.onerror = (e) => {
      end()
      reject(Error(e.message))
    }
    worker.onmessage = (e) => {
      if (e.data.progress) {
        if (options.cancel && e.data.progress === 'predicting') {
          end()
          resolve({ cancelled: true, jobMs: performance.now() - started })
        }
        return
      }
      end()
      if (e.data.error) reject(Error(e.data.error))
      else resolve({ ...e.data.report, jobMs: performance.now() - started })
    }
    worker.postMessage({ models: tab, gpu: options.gpu, repeat: options.repeat ?? 1 })
  })
}
