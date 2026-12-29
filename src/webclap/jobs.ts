import type { Job } from '../model'
import { webclapBytes } from './bundle'
import type { Message, Request, Results } from './run'

/** No shared input buffers or executable project assets. Every action uses
 * a fresh worker. A watchdog also covers module startup and guest callbacks. */
export function request<T extends Request>(file: Blob, request: T, { signal, progress }: Job = {}) {
  return new Promise<Results[T['op']]>((resolve, reject) => {
    signal?.throwIfAborted()
    if (!file?.size || file.size > webclapBytes) throw Error('Choose a WebCLAP file up to 32 MiB.')
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry WebCLAP',
    })
    let timer = 0
    const total = window.setTimeout(timeout, 120000)
    function done() {
      window.clearTimeout(timer)
      window.clearTimeout(total)
      signal?.removeEventListener('abort', cancel)
      worker.terminate()
    }
    function timeout() {
      done()
      reject(Error('The plug-in stopped responding. The original clip is unchanged.'))
    }
    function heartbeat() {
      window.clearTimeout(timer)
      timer = window.setTimeout(timeout, 6000)
    }
    function cancel() {
      done()
      reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onerror = (e) => {
      e.preventDefault()
      done()
      reject(Error('Could not start this WebCLAP job. Reload the plug-in and try again.'))
    }
    worker.onmessageerror = () => {
      done()
      reject(Error('The WebCLAP job returned an invalid response.'))
    }
    worker.onmessage = ({ data }: MessageEvent<Message>) => {
      if (data.type === 'progress') {
        heartbeat()
        progress?.(data.fraction)
        return
      }
      done()
      if (data.type === 'ok') resolve(data.value as Results[T['op']])
      else reject(Error(data.message))
    }
    heartbeat()
    try {
      worker.postMessage({ file, request })
    } catch (e) {
      done()
      reject(e)
    }
  })
}
