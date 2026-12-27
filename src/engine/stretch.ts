import type { Job, PCM } from '../model'
import { checkStretch, type StretchOptions } from './stretch-core'
import { copyStretchWindow, fileInput, StretchBlob, type FileCommand, type FileReport } from './stretch-file'
import { checkStretchGroup, type StretchTake } from './stretch-plan'

export type { StretchOptions } from './stretch-core'
export type { StretchTake } from './stretch-plan'
type Response = { fraction: number } | { result: PCM } | { error: string }

// Keep one worker for a sequence of edits. Each successful job has
// released its messages and DSP heap before the next request is received.
let idle: { worker: Worker; expiry: ReturnType<typeof setTimeout> } | undefined
function acquire() {
  if (!idle)
    return new Worker(new URL('./stretch-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry stretch',
    })
  const { worker, expiry } = idle
  clearTimeout(expiry)
  idle = undefined
  return worker
}
function release(worker: Worker, success: boolean) {
  worker.onmessage = worker.onerror = worker.onmessageerror = null
  if (!success || idle) {
    worker.terminate()
    return
  }
  const discard = () => {
    if (idle?.worker !== worker) return
    clearTimeout(idle.expiry)
    idle = undefined
    worker.terminate()
  }
  worker.onerror = (e) => {
    e.preventDefault()
    discard()
  }
  worker.onmessageerror = discard
  idle = { worker, expiry: setTimeout(discard, 20_000) }
}

/** Optional gesture hint. The job API still reports worker or CSP errors
 * on use. Only the local kernel is loaded, without sending any audio. */
export function warmStretch(): void {
  if (!globalThis.WebAssembly || typeof Worker === 'undefined') return
  let worker: Worker | undefined
  try {
    const cold = !idle
    worker = acquire()
    if (cold) worker.postMessage({ op: 'warm' })
    release(worker, true)
  } catch {
    worker?.terminate()
  }
}

/** Bounce a selected source slice at its native rate. Retain the original
 * arrays in the main thread so cancellation never detaches project media. */
export async function stretch(pcm: PCM, options: StretchOptions, job: Job = {}): Promise<PCM> {
  job.signal?.throwIfAborted()
  checkStretch(pcm, options)
  if (!globalThis.WebAssembly)
    throw new Error('This browser cannot run the local stretch processor. Try varispeed instead.')
  const worker = acquire()
  let success = false
  const signal = job.signal
  let abort: () => void
  try {
    const result = await new Promise<PCM>((resolve, reject) => {
      abort = () => reject(signal?.reason ?? new DOMException('Stretch cancelled.', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = (e) => reject(new Error(e.message || 'Could not load the local stretch processor.'))
      worker.onmessageerror = () => reject(new Error('Could not transfer the stretch result.'))
      worker.onmessage = (event: MessageEvent<Response>) => {
        const data = event.data
        try {
          if ('error' in data) reject(new Error(data.error))
          else if ('result' in data) resolve(data.result)
          else job.progress?.(data.fraction)
        } catch (error) {
          reject(error)
        }
      }
      worker.postMessage({ pcm, options })
    })
    signal?.throwIfAborted()
    success = true
    return result
  } finally {
    release(worker, success)
    signal?.removeEventListener('abort', abort!)
  }
}

/** Print a half-open native slice to seekable Float32 WAV/RF64. The
 * worker receives a stream descriptor or individual resident pages,
 * never a structured clone of the complete source or result. */
export async function stretchFile(
  pcm: PCM,
  startNative: number,
  endNative: number,
  options: StretchOptions,
  job: Job = {},
): Promise<Blob> {
  return (await stretchTogether([{ pcm, startNative, endNative }], options, job))[0]
}

/** Related mic takes share one phase calculation and one control clock.
 * The return order and each take's original channel layout are preserved. */
export async function stretchTogether(
  takes: readonly StretchTake[],
  options: StretchOptions,
  job: Job = {},
): Promise<Blob[]> {
  const signal = job.signal
  signal?.throwIfAborted()
  checkStretchGroup(takes, options)
  const sources = takes.map((t) => fileInput(t.pcm, t.startNative, t.endNative, options))
  if (!globalThis.WebAssembly) throw new Error('This browser cannot run the local stretch processor.')
  const worker = acquire()
  let success = false
  const outputs = takes.map(() => new StretchBlob())
  let abort: (() => void) | undefined
  try {
    const sizes = await new Promise<number[]>((resolve, reject) => {
      abort = () => reject(signal?.reason ?? new DOMException('Stretch cancelled.', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = (e) => reject(new Error(e.message || 'Could not load the local stretch processor.'))
      worker.onmessageerror = () => reject(new Error('Could not transfer a stretch page.'))
      worker.onmessage = ({ data }: MessageEvent<FileReport>) => {
        try {
          signal?.throwIfAborted()
          if (data.op === 'failed') reject(new Error(data.message))
          else if (data.op === 'progress') job.progress?.(Math.min(0.999, data.fraction))
          else if (data.op === 'complete') resolve(data.sizes)
          else if (data.op === 'read') {
            const source = sources[data.take]
            const { pcm, startNative, endNative } = takes[data.take]
            if (source.stream || data.start < startNative || data.end > endNative)
              throw new Error('Stretch requested unavailable source data.')
            const channels = copyStretchWindow(pcm, data.start, data.end, data.reuse)
            const reply: FileCommand = { op: 'samples', channels }
            worker.postMessage(
              reply,
              channels.map((c) => c.buffer),
            )
          } else {
            outputs[data.take].append(data.bytes)
            const buffer = data.bytes.buffer
            const reply: FileCommand = { op: 'reuse', buffer }
            worker.postMessage(reply, [buffer])
          }
        } catch (error) {
          reject(error)
        }
      }
      const request: FileCommand = { op: 'file', sources }
      worker.postMessage(request)
    })
    signal?.throwIfAborted()
    if (sizes.length !== outputs.length) throw new Error('A linked stretch result is missing.')
    const files = await Promise.all(outputs.map((out, i) => out.finish(sizes[i])))
    signal?.throwIfAborted()
    job.progress?.(1)
    signal?.throwIfAborted()
    success = true
    return files
  } finally {
    release(worker, success)
    if (abort) signal?.removeEventListener('abort', abort)
  }
}
