import type { Job } from '../model'
import type { KitKey } from './drum-map'
import type { Bank, Hit } from './banks'
import { legacyPlan, recipeFor, sampleCount } from './banks'
import { assembleKit, type HitRenderer } from './build-kit'
import { mixdown, decode } from '../media'
import { portion } from '../media/types'

const studio: HitRenderer = async (_recipe, pad, _strike, _index, job) => {
  const blob = await mixdown(legacyPlan(pad), {}, { format: 'wav', bits: 32 }, portion(job, 0, 0.75))
  return decode(blob, pad.name + '.wav', portion(job, 0.75, 1))
}

type Reply = { bytes: number; pcmBytes: number } | { hits: Hit[] } | { progress: number } | { error: string }
export function prepareKit(key: KitKey, job: Job, ready?: (hits: Hit[]) => void) {
  const recipe = recipeFor(key)
  if (key === 'studio') {
    const received: Hit[] = []
    return assembleKit(recipe, studio, job, (hit) => {
      received.push(hit)
      ready?.(received.slice())
    })
  }
  return new Promise<Bank>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const worker = new Worker(new URL('./kit.worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry isolated percussion',
    })
    const hits: Hit[] = []
    function close() {
      worker.terminate()
      job.signal?.removeEventListener('abort', cancel)
    }
    function fail(error: unknown) {
      close()
      reject(error)
    }
    function cancel() {
      fail(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('progress' in data) {
        job.progress?.(data.progress)
        return
      }
      if ('error' in data) {
        fail(new Error(data.error))
        return
      }
      if ('hits' in data) {
        hits.push(...data.hits)
        ready?.(hits.slice())
        return
      }
      if (hits.length !== sampleCount(key)) {
        fail(new Error('The kit worker returned an incomplete result.'))
        return
      }
      close()
      resolve({ key, hits, ...data })
    }
    worker.onerror = (event) => {
      event.preventDefault()
      fail(new Error(event.message || 'Could not start the kit worker.'))
    }
    worker.onmessageerror = () => fail(new Error('Could not receive the prepared samples.'))
    job.signal?.addEventListener('abort', cancel, { once: true })
    try {
      worker.postMessage(recipe)
    } catch (e) {
      fail(e)
    }
  })
}
