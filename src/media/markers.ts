import { BlobReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Job, Song, Sources } from '../model'
import type { Plan, Print, Receipt } from './delivery'
import { reportBlob } from './receipt'
import { BlobOutput, encoding, startEncoder, type Encoder, type OutputWriter } from './encode'
import { ProgramMeter } from './meter'
import { broadcastSample } from './broadcast'
import { printedCues } from './cues'
import { renderTo } from './render'
import { portion } from './types'

export type MarkerRequest = {
  op: 'markers'
  plan: Plan
  receipt: Receipt
  song: Song
  sources: Sources
  port?: MessagePort
}
export type MarkerResult = { receipt: Receipt; blob?: Blob }

type Member = {
  encoder: Encoder
  meter: ProgramMeter
  finish: () => Promise<number>
  cancel: (reason: unknown) => Promise<void>
}

async function member(
  song: Song,
  file: Print,
  job: Job,
  add: (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => Promise<void>,
): Promise<Member> {
  const { options, start, end, frames } = file
  const rate = options.rate ?? song.rate
  const spec = encoding(
    options,
    rate,
    frames,
    broadcastSample(start, options.bwfOrigin ?? 0, rate, song.rate),
  )
  if (spec.format === 'wav' && options.embedMarkers !== false) spec.cues = printedCues(song, start, end, rate)
  const meter = new ProgramMeter(rate, spec.channels)
  let controller!: TransformStreamDefaultController<Uint8Array<ArrayBuffer>>
  const stream = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    start(c) {
      controller = c
    },
  })
  const writer = stream.writable.getWriter()
  let failed: unknown,
    bytes = 0
  const pending = add(stream.readable).catch((error) => {
    failed = error
    controller.error(error)
  })
  const close = async (reason: unknown) => {
    controller.error(reason)
    await pending
    writer.releaseLock()
  }
  try {
    const encoder = await startEncoder(spec, async (data, position) => {
      job.signal?.throwIfAborted()
      if (failed) throw failed
      if (position !== bytes) throw new Error('This section encoder requires a seekable destination.')
      if (data.length) await writer.write(data)
      bytes += data.length
    })
    return {
      encoder,
      meter,
      async finish() {
        await encoder.finish()
        await writer.close()
        await pending
        if (failed) throw failed
        writer.releaseLock()
        return bytes
      },
      async cancel(reason) {
        await encoder.cancel().catch(() => {})
        await close(reason)
      },
    }
  } catch (error) {
    await close(error)
    throw failed ?? error
  }
}

/** One renderer, a single absolute release time and one quantizer. Keep
 * filter memories, delay tails, lookahead and dither continuous at cuts. */
export async function renderMarkers(
  request: MarkerRequest,
  job: Job = {},
  external?: OutputWriter,
): Promise<MarkerResult> {
  const { song, sources, plan } = request
  const receipt = { ...request.receipt, files: [] as Receipt['files'] }
  const at = performance.now()
  const first = plan.files[0],
    last = plan.files.at(-1)
  if (!first || !last || plan.mode !== 'markers' || !['wav', 'aiff'].includes(first.options.format))
    throw new Error('Choose PCM WAV or AIFF for continuous section delivery.')
  const channels = first.options.channels ?? 2
  const options = {
    ...first.options,
    range: { start: first.start, end: last.end },
    tail: last.options.tail,
    embedMarkers: false,
  }
  let expected = first.start
  for (const file of plan.files) {
    if (
      !file.frames ||
      file.start !== expected ||
      file.options.format !== options.format ||
      file.options.rate !== options.rate ||
      file.options.bits !== options.bits ||
      file.options.channels !== options.channels ||
      file.options.dither !== options.dither ||
      file.options.normalizeDb !== undefined ||
      file.options.loudnessLufs !== undefined ||
      file.options.ceilingDb !== undefined
    )
      throw new Error('Section delivery needs contiguous, uniformly encoded files at their original levels.')
    expected = file.end
  }
  const output = external ? undefined : new BlobOutput()
  const write = external ?? output!.write
  let offset = 0
  const destination = new WritableStream<Uint8Array<ArrayBuffer>>({
    async write(bytes) {
      job.signal?.throwIfAborted()
      await write(bytes, offset)
      offset += bytes.length
    },
  })
  const zip = new ZipWriter(destination, { level: 0, bufferedWrite: false, useWebWorkers: false })
  let index = 0,
    processed = 0,
    consumed = 0
  let open: Member | undefined
  const encoder: Encoder = {
    async add(data, frame, raw) {
      if (!raw || frame !== processed || data.length % channels)
        throw new Error('Discontinuous section input.')
      let local = 0
      const count = data.length / channels
      while (local < count) {
        job.signal?.throwIfAborted()
        const file = plan.files[index]
        if (!file) throw new Error('Section delivery exceeds its planned duration.')
        if (!open)
          open = await member(song, file, job, async (stream) => {
            await zip.add(file.name, stream, { signal: job.signal, uncompressedSize: file.estimate })
          })
        const n = Math.min(count - local, file.frames - consumed)
        open.meter.add(raw.left.subarray(local, local + n), raw.right.subarray(local, local + n), n)
        await open.encoder.add(data.subarray(local * channels, (local + n) * channels), consumed)
        consumed += n
        local += n
        processed += n
        if (consumed === file.frames) {
          const bytes = await open.finish()
          const report = open.meter.finish(0)
          receipt.files.push({ name: file.name, start: file.start, end: file.end, bytes, report })
          open = undefined
          index++
          consumed = 0
        }
      }
    },
    async finish() {
      if (open || index !== plan.files.length) throw new Error('Incomplete section sequence.')
      receipt.elapsedMs = Math.round(performance.now() - at)
      await zip.add('Render report.json', new BlobReader(reportBlob(receipt)), { signal: job.signal })
      await zip.close()
    },
    async cancel() {
      await open?.cancel(job.signal?.reason ?? new Error('Section render cancelled.'))
      open = undefined
    },
  }
  await renderTo(song, sources, options, undefined, portion(job, 0, 0.99), encoder)
  job.signal?.throwIfAborted()
  receipt.elapsedMs = Math.round(performance.now() - at)
  job.progress?.(1)
  return { receipt, ...(output ? { blob: output.blob('application/zip') } : {}) }
}
