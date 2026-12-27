import type { Job } from '../model'
import type { Report, ScanRequest, Scanned } from './scan'

export function scan(request: ScanRequest, job: Job) {
  return new Promise<Scanned>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry audio index',
    })
    function close() {
      worker.terminate()
      job.signal?.removeEventListener('abort', abort)
    }
    function fail(reason: unknown) {
      close()
      reject(reason)
    }
    function abort() {
      fail(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    job.signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = (e) => {
      e.preventDefault()
      fail(new Error(e.message || 'Could not start the library worker.'))
    }
    worker.onmessageerror = () => fail(new Error('Could not read the completed scan.'))
    worker.onmessage = (event: MessageEvent<Report>) => {
      const data = event.data
      if ('progress' in data) {
        job.progress?.(data.progress)
        return
      }
      if ('error' in data) {
        fail(new Error(data.error))
        return
      }
      close()
      resolve(data.result)
    }
    try {
      worker.postMessage(request)
    } catch (error) {
      fail(error)
    }
  })
}
