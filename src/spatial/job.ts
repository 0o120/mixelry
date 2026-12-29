import { printSources } from '../media'
import type { Job, Song, Sources } from '../model'
import type { SpatialReport, SpatialRequest } from './render'
import type { Reply, Task } from './worker'

async function run(task: Task, job: Job, destination?: FileSystemWritableFileStream): Promise<SpatialReport> {
  const { signal } = job
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  let abort: (() => void) | undefined
  try {
    return await new Promise<SpatialReport>((resolve, reject) => {
      abort = () => reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      worker.onerror = (event) => {
        event.preventDefault()
        reject(Error(event.message || 'Unable to start the local spatial worker.'))
      }
      worker.onmessageerror = () => reject(Error('Could not receive the spatial render.'))
      worker.onmessage = async (event: MessageEvent<Reply>) => {
        try {
          signal?.throwIfAborted()
          const data = event.data
          if (data.type === 'progress') job.progress?.(data.fraction * (destination ? 0.995 : 1))
          else if (data.type === 'failure') reject(Error(data.message))
          else if (data.type === 'done') resolve(data.result)
          else {
            if (!destination) throw Error('No file destination for the spatial print.')
            await destination.write({ type: 'write', position: data.position, data: data.bytes })
            signal?.throwIfAborted()
            worker.postMessage(null)
          }
        } catch (error) {
          reject(error)
        }
      }
      // PCM is immutable and may be playing on the main graph. Only return
      // planes and rendered byte blocks cross this boundary by transfer.
      worker.postMessage(task)
    })
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
    worker.terminate()
  }
}

export async function spatialJob(
  song: Song,
  sources: Sources,
  request: SpatialRequest,
  job: Job = {},
  handle?: FileSystemFileHandle,
): Promise<SpatialReport> {
  job.signal?.throwIfAborted()
  if (handle && request.action !== 'bed' && request.action !== 'adm' && request.action !== 'fold')
    throw Error('Choose a spatial print to save audio.')
  const task = { song, sources: printSources(song, sources), request, direct: !!handle }
  const destination = await handle?.createWritable()
  try {
    const result = await run(task, job, destination)
    job.signal?.throwIfAborted()
    await destination?.close()
    job.progress?.(1)
    return result
  } catch (error) {
    await destination?.abort().catch(() => {})
    throw error
  }
}
