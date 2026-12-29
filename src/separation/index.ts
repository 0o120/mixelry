import type { Job, PCM } from '../model'
import {
  checkSelection,
  sourceShape,
  type JobRequest,
  type ModelInput,
  type Options,
  type Reply,
  type Result,
} from './model'

export { MODEL, PAIR, selectModels, sourceShape } from './model'
export type { Options, Result, Report } from './model'

let active = false

function work(request: JobRequest, job: Job) {
  return new Promise<Result>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const worker = new Worker(new URL('./separation-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry source separation',
    })
    const end = () => {
      job.signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    function abort() {
      end()
      reject(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    job.signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = (event) => {
      event.preventDefault()
      end()
      reject(
        new Error(
          event.message || 'The local separation runtime could not start. Check offline availability.',
        ),
      )
    }
    worker.onmessageerror = () => {
      end()
      reject(new Error('Could not read the estimated sources.'))
    }
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('progress' in data) {
        job.progress?.(data.progress)
        return
      }
      end()
      if ('error' in data) reject(new Error(data.error))
      else resolve(data.result)
    }
    try {
      worker.postMessage(request)
    } catch (error) {
      end()
      reject(error)
    }
  })
}

export async function separateSource(
  source: PCM,
  models: ModelInput[],
  options: Options = { gpu: false },
  job: Job = {},
): Promise<Result> {
  if (active) throw new Error('A separation job is already running.')
  sourceShape(source)
  checkSelection(models, options.set ?? 'pair')
  const input = source.stream ? { rate: source.rate, channels: [], stream: source.stream } : source
  active = true
  try {
    const result = await work({ version: 1, source: input, models, options }, job)
    job.signal?.throwIfAborted()
    return result
  } finally {
    active = false
  }
}
