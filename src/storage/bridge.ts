import type { Job } from '../model'
import type { Args, Operation, Output, Reply, Request, Cancel } from './operations'

type Listener = {
  result: (value: unknown) => void
  error: (reason: unknown) => void
  progress?: Job['progress']
}

/** Recording writes have their own queue. Slow archive verification cannot
 * obstruct capture, and canceling an archive cannot terminate a save. */
export class Bridge {
  private worker?: Worker
  private counter = 0
  private listeners = new Map<number, Listener>()

  private start() {
    if (this.worker) return this.worker
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const msg = event.data
      if (msg.version !== 1) return this.close(new Error('The storage worker needs an updated app.'))
      const pending = this.listeners.get(msg.id)
      if (!pending) return
      if ('progress' in msg) {
        pending.progress?.(msg.progress)
        return
      }
      this.listeners.delete(msg.id)
      if ('error' in msg) {
        const error = new Error(
          msg.name === 'QuotaExceededError'
            ? 'Browser storage is full. Save a portable copy and free space before retrying.'
            : msg.error,
        )
        error.name = msg.name
        pending.error(error)
      } else pending.result(msg.result)
    }
    worker.onerror = (event) =>
      this.close(new Error(event.message || 'Storage worker stopped. Please retry.'))
    worker.onmessageerror = () => this.close(new Error('The browser could not transfer project data.'))
    this.worker = worker
    return worker
  }

  /** Load the worker ahead of real-time input without creating any records. */
  warm() {
    if (typeof Worker !== 'undefined') this.start()
  }

  async call<K extends Operation>(op: K, args: Args<K>, job: Job = {}): Promise<Output<K>> {
    job.signal?.throwIfAborted()
    const request: Request = { version: 1, id: ++this.counter, op, args }
    if (typeof Worker === 'undefined') {
      const { execute } = await import('./operations')
      return (await execute(request, job)) as Output<K>
    }
    const worker = this.start()
    return new Promise((resolve, reject) => {
      this.listeners.set(request.id, {
        result: (value) => resolve(value as Output<K>),
        error: reject,
        progress: job.progress,
      })
      try {
        worker.postMessage(request)
      } catch (error) {
        this.listeners.delete(request.id)
        reject(error)
      }
    })
  }

  cancel() {
    for (const id of this.listeners.keys())
      this.worker?.postMessage({ version: 1, id, cancel: true } satisfies Cancel)
  }

  close(reason: unknown = new Error('Storage job interrupted.')) {
    this.worker?.terminate()
    this.worker = undefined
    for (const pending of this.listeners.values()) pending.error(reason)
    this.listeners.clear()
  }
}
