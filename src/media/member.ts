import type { Job } from '../model'
import type { OutputWriter } from './encode'
import { portion } from './types'

type Produce<T> = (write: OutputWriter, job: Job) => Promise<T>
type Read = (stream: ReadableStream<Uint8Array<ArrayBuffer>>, signal: AbortSignal) => Promise<void>

/** Store-only ZIP entries for forward encoders. A single pending read and
 * one write bound the queue. Either side failing cancels the other side. */
export async function streamMember<T>(produce: Produce<T>, consume: Read, job: Job) {
  job.signal?.throwIfAborted()
  const stop = new AbortController()
  let control!: TransformStreamDefaultController<Uint8Array<ArrayBuffer>>
  const pipe = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    start(controller) {
      control = controller
    },
  })
  const output = pipe.writable.getWriter()
  const cancel = (reason: unknown) => {
    if (stop.signal.aborted) return
    stop.abort(reason)
    control.error(reason)
  }
  const abort = () => cancel(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
  job.signal?.addEventListener('abort', abort, { once: true })
  let bytes = 0
  const encoded = Promise.resolve().then(async () => {
    const report = await produce(
      async (data, position) => {
        stop.signal.throwIfAborted()
        if (position !== bytes)
          throw new Error('The encoder needs a seekable output. Choose a single-file export.')
        if (data.length) await output.write(data)
        bytes += data.length
      },
      { signal: stop.signal, progress: job.progress },
    )
    await output.close()
    return report
  })
  const saved = Promise.resolve().then(() => consume(pipe.readable, stop.signal))
  try {
    const [report] = await Promise.all([encoded, saved])
    stop.signal.throwIfAborted()
    return { report, bytes }
  } catch (error) {
    cancel(error)
    await Promise.allSettled([encoded, saved])
    throw job.signal?.reason ?? error
  } finally {
    job.signal?.removeEventListener('abort', abort)
    output.releaseLock()
  }
}

const namespace = 'mixelry/cache/delivery-v1/'
const pattern = /^member-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.part$/
const nameFor = (id: string) => 'member-' + id + '.part'
const marker = (id: string) => new TextEncoder().encode('mixelry temporary delivery 1\n' + id + '\n')
async function directory(create: boolean) {
  const root = await navigator.storage.getDirectory()
  const app = await root.getDirectoryHandle('mixelry', { create })
  const cache = await app.getDirectoryHandle('cache', { create })
  return cache.getDirectoryHandle('delivery-v1', { create })
}

export type ScratchUse = (file: Blob, job: Job) => Promise<void>

/** MP3, FLAC and packetized WebCodecs outputs patch headers at finish.
 * For direct archive saves, stage only that member in private origin storage,
 * then stream its verified extent into the ZIP. Never use a user directory. */
export async function seekableMember<T>(
  produce: Produce<T>,
  consume: ScratchUse,
  job: Job,
  estimate: number,
) {
  job.signal?.throwIfAborted()
  if (!globalThis.navigator?.locks || !navigator.storage?.getDirectory || !globalThis.crypto?.randomUUID)
    return
  const dir = await directory(true).catch(() => undefined)
  if (!dir) return
  const quota = await navigator.storage.estimate?.().catch(() => undefined)
  if (quota?.quota && quota.quota - (quota.usage ?? 0) < estimate + 1024 * 1024) return
  const id = crypto.randomUUID(),
    name = nameFor(id)
  const prefix = marker(id)
  let attempted = false
  try {
    return await navigator.locks.request(namespace + id, { mode: 'exclusive' }, async () => {
      job.signal?.throwIfAborted()
      const handle = await dir.getFileHandle(name, { create: true })
      if ((await handle.getFile()).size > 0) return
      let stream: FileSystemWritableFileStream | undefined
      try {
        stream = await handle.createWritable()
        await stream.write(prefix)
        attempted = true
        const destination = stream
        let bytes = 0
        const report = await produce(
          async (data, position) => {
            job.signal?.throwIfAborted()
            if (
              position < 0 ||
              !Number.isSafeInteger(position) ||
              !Number.isSafeInteger(position + data.length)
            )
              throw new Error('Invalid encoded file position.')
            await destination.write({ type: 'write', data, position: prefix.length + position })
            bytes = Math.max(bytes, position + data.length)
          },
          portion(job, 0, 0.91),
        )
        job.signal?.throwIfAborted()
        await destination.close()
        stream = undefined
        const file = await handle.getFile()
        if (!bytes || file.size !== prefix.length + bytes)
          throw new Error('Incomplete temporary audio output.')
        await consume(file.slice(prefix.length), portion(job, 0.91, 1))
        job.signal?.throwIfAborted()
        return { report, bytes }
      } finally {
        if (stream) await stream.abort().catch(() => {})
        await dir.removeEntry(name)
      }
    })
  } catch (error) {
    job.signal?.throwIfAborted()
    if (!attempted) return
    throw error
  }
}

/** Explicit cleanup can reclaim a completed temporary member left by a tab
 * crash. Only a recognized name, matching header and exclusive lock qualify. */
export async function cleanupMembers() {
  const result = { files: 0, bytes: 0, kept: 0 }
  if (!globalThis.navigator?.locks || !navigator.storage?.getDirectory) return result
  const dir = await directory(false).catch(() => undefined)
  if (!dir) return result
  for await (const [name, handle] of dir.entries()) {
    const id = pattern.exec(name)?.[1]
    if (!id || handle.kind !== 'file') continue
    await navigator.locks
      .request(namespace + id, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          result.kept++
          return
        }
        const file = await handle.getFile()
        const tag = marker(id)
        const actual = new Uint8Array(await file.slice(0, tag.length).arrayBuffer())
        if (!tag.every((b, i) => actual[i] === b)) {
          result.kept++
          return
        }
        await dir.removeEntry(name)
        result.files++
        result.bytes += file.size
      })
      .catch(() => {
        result.kept++
      })
  }
  return result
}
