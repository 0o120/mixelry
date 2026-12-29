import type { OutputWriter } from '../media/encode'
import type { Song, Sources } from '../model'
import { renderSpatial, type SpatialReport, type SpatialRequest } from './render'

export type Task = { song: Song; sources: Sources; request: SpatialRequest; direct: boolean }
export type Reply =
  | { type: 'progress'; fraction: number }
  | { type: 'write'; bytes: Uint8Array<ArrayBuffer>; position: number }
  | { type: 'done'; result: SpatialReport }
  | { type: 'failure'; message: string }
function reply(message: Reply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}
// Bound the writer queue to one block. The UI owns the temporary writable
// and closes it only once this worker confirms a complete render.
let resume: (() => void) | undefined
const write: OutputWriter = (bytes, position) =>
  new Promise((resolve) => {
    resume = resolve
    reply({ type: 'write', bytes, position }, [bytes.buffer])
  })

self.onmessage = (event: MessageEvent<Task | null>) => {
  if (!event.data) {
    resume?.()
    resume = undefined
    return
  }
  const { song, sources, request, direct } = event.data
  let last = -1
  function progress(fraction: number) {
    if (fraction - last < 0.002 && fraction < 1) return
    last = fraction
    reply({ type: 'progress', fraction })
  }
  void renderSpatial(song, sources, request, { progress }, direct ? write : undefined)
    .then((result) => {
      reply(
        { type: 'done', result },
        result.preview?.channels.map((v) => v.buffer),
      )
    })
    .catch((e: unknown) => {
      reply({ type: 'failure', message: e instanceof Error ? e.message : 'Spatial render failed.' })
    })
}
