import type { Instrument, Job, MediaFile, PCM, Song, Sources } from '../model'
import type { OutputWriter } from './encode'
import { consumeVerifiedMediaId } from '../storage'
import type {
  CodecState,
  CodecProfile,
  ExportOptions,
  ExportReport,
  Mixdown,
  Request,
  Result,
  WorkerMessage,
  WriteChunk,
} from './types'

export type { CodecState, ExportOptions, ExportReport, Mixdown } from './types'

// One isolated worker per job makes cancellation release large buffers and codec
// instances immediately. Keep the queue bounded even on high core-count systems.
const waiting = new Set<() => void>()
let running = 0

function run<T extends Result>(request: Request, job: Job): Promise<T> {
  return new Promise((resolve, reject) => {
    const { signal, progress } = job
    signal?.throwIfAborted()
    let worker: Worker | undefined
    let started = false
    let done = false
    function close() {
      if (done) return
      done = true
      waiting.delete(start)
      signal?.removeEventListener('abort', abort)
      worker?.terminate()
      if (started) running--
      waiting.values().next().value?.()
    }
    function fail(error: unknown) {
      close()
      reject(error)
    }
    function abort() {
      fail(signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    function start() {
      if (running >= 2 || done || started) return
      waiting.delete(start)
      started = true
      running++
      try {
        worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
        worker.onerror = (event) => {
          event.preventDefault()
          fail(
            new Error(event.message || 'The local audio worker could not start. Reload the page and retry.'),
          )
        }
        worker.onmessageerror = () => fail(new Error('Could not receive audio data from the worker.'))
        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
          const data = event.data
          if (data.type === 'progress') {
            progress?.(data.fraction)
          } else if (data.type === 'error') {
            fail(Object.assign(new Error(data.message), { name: data.name }))
          } else {
            close()
            resolve(data.value as T)
          }
        }
        // Project media is immutable and may still be playing. Never transfer
        // those buffers out of the live session.
        worker.postMessage(request, 'port' in request && request.port ? [request.port] : [])
      } catch (error) {
        fail(error)
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    waiting.add(start)
    start()
  })
}

export { run as mediaTask }

/** Project libraries include inactive branches and undo history. Only clone
 * sources reachable by this print, and leave timeline peak previews behind. */
export function printSources(song: Song, library: Sources): Sources {
  const selected: Sources = Object.create(null)
  for (const id of printAssetIds(song)) {
    if (!Object.hasOwn(library, id)) continue
    const source = library[id]
    selected[id] = source.stream ? { ...source, channels: [] } : source
  }
  return selected
}

export function printAssetIds(song: Song) {
  const selected = new Set<string>()
  const include = (id?: string) => {
    if (id) selected.add(id)
  }
  function instrument(value: Instrument, depth = 0) {
    if (depth > 8) throw new Error('Instrument layers exceed the supported depth.')
    include(value.assetId)
    for (const zone of value.zones ?? []) include(zone.assetId)
    for (const layer of value.layers ?? []) instrument(layer, depth + 1)
  }
  for (const track of [...song.tracks, song.master]) {
    for (const clip of track.clips) if (clip.kind === 'audio') include(clip.assetId)
    if (track.instrument) instrument(track.instrument)
    for (const fx of track.effects) if (fx.enabled) include(fx.assetId)
  }
  return selected
}

export function decode(file: Blob, name: string, job: Job = {}): Promise<MediaFile> {
  const verifiedId = consumeVerifiedMediaId(file)
  return run({ op: 'decode', file, name, verifiedId }, job)
}

/** Local library previews must never create persistent decoded PCM caches. */
export function decodeTemporary(file: Blob, name: string, job: Job = {}): Promise<MediaFile> {
  return run({ op: 'decode', file, name, temporary: true }, job)
}

export function recording(pcm: PCM, name: string, job: Job = {}): Promise<MediaFile> {
  return run({ op: 'recording', pcm, name }, job)
}

let supported: Promise<CodecState[]> | undefined
const checked = new Map<string, CodecState>()
export async function verifyCodec(config: CodecProfile, job: Job = {}) {
  job.signal?.throwIfAborted()
  const key = JSON.stringify(config)
  const prior = checked.get(key)
  if (prior) return prior
  const [state] = await run<CodecState[]>({ op: 'capabilities', config }, job)
  if (state.ok) {
    if (checked.size >= 64) checked.clear()
    checked.set(key, state)
  }
  return state
}
/** Opt-in, session-cached round trip. This starts no jobs at application boot. */
export async function codecCapabilities(refresh = false) {
  if (refresh) checked.clear()
  if (!supported || refresh) {
    supported = run<CodecState[]>({ op: 'capabilities' }, {}).catch((error) => {
      supported = undefined
      throw error
    })
  }
  return (await supported).map((state) => ({ ...state }))
}

export async function availableExports(): Promise<ExportOptions['format'][]> {
  return (await codecCapabilities()).filter((state) => state.ok).map((state) => state.format)
}

export function mixdownWithReport(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  job: Job = {},
): Promise<Mixdown> {
  // Snapshot all mutable controls at the request boundary even if the pool is busy.
  return run(
    { op: 'mixdown', ...structuredClone({ song, options }), sources: printSources(song, sources) },
    job,
  )
}

export function measureMix(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  job: Job = {},
): Promise<ExportReport> {
  return run(
    { op: 'measure', ...structuredClone({ song, options }), sources: printSources(song, sources) },
    job,
  )
}

export async function mixdown(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  job: Job = {},
): Promise<Blob> {
  return (await mixdownWithReport(song, sources, options, job)).blob
}

function printRequest(song: Song, sources: Sources, options: ExportOptions) {
  return { ...structuredClone({ song, options }), sources: printSources(song, sources) }
}

type WriterRequest = (port: MessagePort) => Request
async function writeRequest<T extends Result>(request: WriterRequest, write: OutputWriter, job: Job) {
  job.signal?.throwIfAborted()
  const { port1, port2 } = new MessageChannel()
  let failure: unknown
  let disposed = false
  port1.onmessage = async (event: MessageEvent<WriteChunk>) => {
    const { bytes, position } = event.data
    try {
      if (disposed) return
      job.signal?.throwIfAborted()
      await write(bytes, position)
      if (!disposed) port1.postMessage(null)
    } catch (error) {
      failure = error
      if (!disposed)
        port1.postMessage(
          error instanceof Error && error.message ? error.message : 'Could not write the audio file.',
        )
    }
  }
  port1.onmessageerror = () => port1.postMessage('Could not transfer encoded audio.')
  try {
    const report = await run<T>(request(port2), job)
    job.signal?.throwIfAborted()
    return report
  } catch (error) {
    throw failure ?? error
  } finally {
    disposed = true
    port1.close()
    port2.close()
  }
}

/** One acknowledged write at a time, with the same encoder and cancellation
 * semantics as single-file delivery. ZIP streams opt into this path too. */
export function mixdownToWriter(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  write: OutputWriter,
  job: Job = {},
) {
  const request = printRequest(song, sources, options)
  return writeRequest<ExportReport>((port) => ({ op: 'write', ...request, port }), write, job)
}

/** The picker belongs to the originating gesture. The destination is committed
 * only after all worker chunks and header corrections have been acknowledged. */
export async function mixdownToHandle(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  handle: FileSystemFileHandle,
  job: Job = {},
): Promise<ExportReport> {
  job.signal?.throwIfAborted()
  const request = printRequest(song, sources, options)
  return saveMediaToHandle<ExportReport>(handle, (port) => ({ op: 'write', ...request, port }), job)
}

export async function saveMediaToHandle<T extends Result>(
  handle: FileSystemFileHandle,
  request: WriterRequest,
  job: Job,
) {
  job.signal?.throwIfAborted()
  const destination = await handle.createWritable()
  try {
    const report = await writeRequest<T>(
      request,
      (bytes, position) => destination.write({ type: 'write', data: bytes, position }),
      portionForFile(job),
    )
    job.signal?.throwIfAborted()
    await destination.close()
    job.progress?.(1)
    return report
  } catch (error) {
    // A failed close can leave a stream already errored. Preserve the cause.
    await destination.abort().catch(() => {})
    throw error
  }
}

function portionForFile(job: Job): Job {
  return { signal: job.signal, progress: (fraction) => job.progress?.(fraction * 0.995) }
}
