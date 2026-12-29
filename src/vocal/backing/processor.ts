import type { Region } from '../../analysis/read'
import type { Job } from '../../model'
import type { Observation } from './analysis'
import type { Report } from './align'
import type { Recipe, Result } from './resynthesis'

export type Analysis = { lead: Observation; take?: Observation; report?: Report }
export type Request = { op: 'scan'; lead: Region; take?: Region } | { op: 'build'; recipes: Recipe[] }
export type Reply = { progress: number } | { error: string } | { analysis: Analysis } | { result: Result[] }

/** One panel holds one dry worker cache. Closing or cancelling discards it.
 * Only newly copied clip windows and completed prints cross by transfer. */
export class Processor {
  private worker?: Worker
  private pending?: () => void
  get ready() {
    return !!this.worker && !this.pending
  }
  close() {
    const cancel = this.pending
    this.pending = undefined
    this.worker?.terminate()
    this.worker = undefined
    cancel?.()
  }
  async analyze(lead: Region, take: Region | undefined, job: Job) {
    this.close()
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry backing vocals',
    })
    const transfer = [...lead.pcm.channels, ...(take?.pcm.channels ?? [])].map((c) => c.buffer)
    const reply = await this.request({ op: 'scan', lead, take }, job, transfer)
    if (!('analysis' in reply)) throw Error('Could not read the vocal analysis.')
    return reply.analysis
  }
  async render(recipes: Recipe[], job: Job) {
    const reply = await this.request({ op: 'build', recipes }, job, [])
    if (!('result' in reply)) throw Error('Could not read the vocal render.')
    return reply.result
  }
  private request(request: Request, job: Job, transfer: Transferable[]) {
    return new Promise<Reply>((resolve, reject) => {
      const worker = this.worker
      if (!worker || this.pending) throw Error('Analyze the current phrase again before rendering.')
      const cleanup = () => {
        this.pending = undefined
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        job.signal?.removeEventListener('abort', cancel)
      }
      const fail = (error: unknown) => {
        cleanup()
        worker.terminate()
        if (this.worker === worker) this.worker = undefined
        reject(error)
      }
      const cancel = () => fail(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
      if (job.signal?.aborted) return cancel()
      this.pending = cancel
      job.signal?.addEventListener('abort', cancel, { once: true })
      worker.onerror = (e) => {
        e.preventDefault()
        fail(Error(e.message || 'The vocal processing worker stopped.'))
      }
      worker.onmessageerror = () => fail(Error('The vocal processing worker returned an unreadable result.'))
      worker.onmessage = (event: MessageEvent<Reply>) => {
        const reply = event.data
        if ('progress' in reply) {
          job.progress?.(reply.progress)
          return
        }
        if ('error' in reply) {
          if (request.op === 'scan') return fail(Error(reply.error))
          cleanup()
          reject(Error(reply.error))
          return
        }
        cleanup()
        resolve(reply)
      }
      try {
        worker.postMessage(request, { transfer })
      } catch (error) {
        fail(error)
      }
    })
  }
}
