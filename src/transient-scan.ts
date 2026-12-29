import type { DetectionInput, Reply } from './transient-detect'
import type { Detection } from './transient-guide'
import type { Job, Sources, Tempo } from './model'
import type { TimingKit } from './transient-edit'

export function scanKit(
  kit: TimingKit,
  ids: string[],
  sensitivity: number,
  tempo: Tempo[],
  sources: Sources,
  job: Job,
) {
  return new Promise<Detection[]>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const data: DetectionInput = {
      range: kit.range,
      tracks: [],
      sensitivity,
      tempo,
      sources: Object.create(null),
    }
    for (const id of new Set(ids.filter(Boolean))) {
      const lane = kit.lanes.find((v) => v.track.id === id)
      if (!lane) throw Error('Choose guide sources from the included microphone tracks.')
      data.tracks.push({ id, clips: lane.clips })
      for (const clip of lane.clips) data.sources[clip.assetId] = sources[clip.assetId]
    }
    const worker = new Worker(new URL('./transient-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry drum guide',
    })
    function close() {
      worker.terminate()
      job.signal?.removeEventListener('abort', cancel)
    }
    function cancel() {
      close()
      reject(job.signal?.reason ?? new DOMException('Guide scan cancelled.', 'AbortError'))
    }
    job.signal?.addEventListener('abort', cancel, { once: true })
    worker.onerror = (e) => {
      e.preventDefault()
      close()
      reject(Error(e.message || 'The drum guide processor could not start.'))
    }
    worker.onmessageerror = () => {
      close()
      reject(Error('The drum guide result could not be read.'))
    }
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('fraction' in data) {
        job.progress?.(data.fraction)
        return
      }
      close()
      if ('error' in data) reject(Error(data.error))
      else resolve(data.hits)
    }
    try {
      worker.postMessage(data)
    } catch (cause) {
      close()
      reject(cause)
    }
  })
}
