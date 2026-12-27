import type { PCM, Job } from '../model'
import type { Region } from './read'
import type { Alignment } from './align'
import type { Contour, Rhythm } from './music'
import type { Repair, Tile, TileRequest } from './spectrum'

type Inputs = {
  align: { ref: Region; target: Region; maxLag: number; analysisRate: number }
  spectrum: { region: Region; request: TileRequest }
  repair: { pcm: PCM; settings: Repair }
  rhythm: { region: Region; options?: import('./music').MusicOptions }
  pitch: { region: Region; options?: import('./music').MusicOptions }
}
type Return = { align: Alignment; spectrum: Tile; repair: PCM; rhythm: Rhythm; pitch: Contour }
export type Request = { [K in keyof Inputs]: { op: K; data: Inputs[K] } }[keyof Inputs]
export type Reply = { fraction: number } | { error: string } | { value: Return[keyof Return] }
export function analyze<K extends keyof Inputs>(op: K, data: Inputs[K], job: Job = {}): Promise<Return[K]> {
  return new Promise((resolve, reject) => {
    const { signal } = job
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry analysis',
    })
    function close() {
      worker.terminate()
      signal?.removeEventListener('abort', cancel)
    }
    function cancel() {
      close()
      reject(signal?.reason ?? Error('Analysis cancelled'))
    }
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = (e: MessageEvent<Reply>) => {
      if ('fraction' in e.data) {
        job.progress?.(e.data.fraction)
        return
      }
      close()
      if ('error' in e.data) reject(Error(e.data.error))
      else resolve(e.data.value as Return[K])
    }
    worker.onerror = (e) => {
      e.preventDefault()
      close()
      reject(Error(e.message || 'Local analysis failed.'))
    }
    try {
      worker.postMessage({ op, data })
    } catch (e) {
      close()
      reject(e)
    }
  })
}
