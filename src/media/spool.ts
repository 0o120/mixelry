import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { Job, PCM } from '../model'
import { hashBlob } from '../storage/hash'
import {
  CACHE_LIMIT,
  FALLBACK_LIMIT,
  FOOTER_BYTES,
  FOOTER_VERSION,
  cacheDirectory,
  fileName,
  footer,
  lockName,
  type Footer,
} from './cache'
import { allocate, BLOCK_FRAMES, READ_SIZE, RESIDENT_BYTES, validateLayout } from './common'
import type { PcmLayout } from './pcm'
import { Preview } from './preview'
import { streamSource } from './stream'
import { portion } from './types'

type Layout = { rate: number; channels: number; estimate: number; decoder?: string }
type Fill = (plane: Float32Array<ArrayBuffer>, channel: number, sourceStart: number) => void
type Backing = {
  write: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>
  finish: (frames: number, firstTimestamp?: string) => Promise<Blob>
  abort: () => Promise<void>
}
class CacheUnavailable extends Error {}

function rawLayout(rate: number, channels: number, frames: number): PcmLayout {
  return {
    codec: 'Decoded float',
    offset: 0,
    stride: channels * 4,
    bits: 32,
    rate,
    channels,
    frames,
    float: true,
    little: true,
    unsigned: false,
    metadata: {},
  }
}
function memoryBacking(): Backing {
  let size = 0
  const parts: Blob[] = []
  return {
    async write(bytes) {
      size += bytes.length
      if (size > FALLBACK_LIMIT)
        throw new Error(
          'Decoded audio exceeds the browser fallback budget. Try WAV or FLAC, or split the source.',
        )
      parts.push(new Blob([bytes]))
    },
    async finish() {
      const source = new Blob(parts)
      parts.length = 0
      try {
        // A browser may accept a Blob reference but refuse to back its bytes
        // under heavy memory pressure. Fail before publishing a broken asset.
        const front = await source.slice(0, 4).arrayBuffer()
        const back = await source.slice(-4).arrayBuffer()
        if (source.size !== size || front.byteLength !== 4 || back.byteLength !== 4)
          throw new Error('Incomplete decoded packet data.')
      } catch (error) {
        throw new Error(
          'Browser temporary storage is full. Close other projects or import a WAV or FLAC source.',
          { cause: error },
        )
      }
      return source
    },
    async abort() {
      parts.length = 0
    },
  }
}

async function diskBacking(
  file: FileSystemFileHandle,
  id: string,
  layout: Layout,
  maximum: number,
): Promise<Backing> {
  const out = await file.createWritable()
  const checksum = sha256.create()
  let size = 0
  return {
    async write(bytes) {
      size += bytes.length
      if (size + FOOTER_BYTES > maximum) throw new CacheUnavailable('Decoded cache budget exceeded.')
      checksum.update(bytes)
      try {
        await out.write(bytes)
      } catch (error) {
        throw new CacheUnavailable('Decoded cache write failed.', { cause: error })
      }
    },
    async finish(frames, firstTimestamp) {
      const tag: Footer = {
        version: FOOTER_VERSION,
        id,
        frames,
        rate: layout.rate,
        channels: layout.channels,
        digest: bytesToHex(checksum.digest()),
        firstTimestamp,
        decoder: layout.decoder,
      }
      const block = new Uint8Array(FOOTER_BYTES)
      block.set(new TextEncoder().encode(JSON.stringify(tag)))
      try {
        await out.write(block)
        await out.close()
        const saved = await file.getFile()
        if (saved.size !== size + FOOTER_BYTES || (await footer(saved, id))?.digest !== tag.digest)
          throw new Error('Short decoded cache write.')
        return saved.slice(0, size)
      } catch (error) {
        throw new CacheUnavailable('Cannot finish decoded cache.', { cause: error })
      }
    },
    async abort() {
      await out.abort().catch(() => {})
    },
  }
}

/** Maintain small resident buffers for short sources. Larger decodes are
 * interleaved into 1 MiB pages and served by the same reader as native WAV. */
export class DecodedAudio {
  private layout: Layout
  private max: number
  private resident?: PCM
  private preview?: Preview
  private page?: Float32Array<ArrayBuffer>[]
  private output?: Backing
  private buffered = 0
  private disk = false
  written = 0

  constructor(layout: Layout, output?: Backing, limit = RESIDENT_BYTES) {
    const { rate, channels, estimate } = layout
    validateLayout(rate, channels)
    if (!Number.isSafeInteger(estimate) || estimate < 1 || estimate * channels * 4 > CACHE_LIMIT)
      throw new Error('Invalid or overly long compressed source. Use native WAV or FLAC for larger files.')
    this.layout = layout
    this.max = Math.floor(limit / channels / 4)
    this.output = output
    this.disk = !!output
    if (estimate <= this.max) this.resident = allocate(rate, channels, estimate)
    else this.beginPages()
  }

  private beginPages() {
    const { channels, estimate } = this.layout
    this.preview = new Preview(channels, estimate)
    this.output ??= memoryBacking()
    this.page = Array.from({ length: channels }, () => new Float32Array(Math.floor(READ_SIZE / channels / 4)))
  }

  private async flush() {
    if (!this.buffered || !this.page || !this.output || !this.preview) return
    this.preview.add(this.page, this.buffered)
    const bytes = new Uint8Array(this.buffered * this.page.length * 4)
    const raw = new DataView(bytes.buffer)
    let offset = 0
    for (let i = 0; i < this.buffered; i++) {
      for (let c = 0; c < this.page.length; c++) {
        raw.setFloat32(offset, this.page[c][i], true)
        offset += 4
      }
    }
    this.buffered = 0
    await this.output.write(bytes)
  }

  async add(count: number, fill: Fill) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid decoded packet size.')
    if (!count) return
    const { rate, channels } = this.layout
    const next = this.written + count
    if (next * channels * 4 > (this.disk ? CACHE_LIMIT : FALLBACK_LIMIT))
      throw new Error(
        'Decoded source exceeds available cache. Split it into sections or use native WAV or FLAC.',
      )
    if (this.resident && next > this.max) {
      const previous = this.resident
      this.resident = undefined
      this.beginPages()
      const accumulated = this.written
      this.written = 0
      await this.add(accumulated, (plane, c, start) =>
        plane.set(previous.channels[c].subarray(start, start + plane.length)),
      )
    }
    if (this.resident && next > this.resident.channels[0].length) {
      const expanded = allocate(rate, channels, Math.min(this.max, Math.max(next, this.written * 2)))
      for (let c = 0; c < channels; c++) expanded.channels[c].set(this.resident.channels[c])
      this.resident = expanded
    }
    const planes = this.resident?.channels ?? this.page!
    for (let start = 0; start < count;) {
      const offset = this.resident ? this.written : this.buffered
      const length = Math.min(count - start, planes[0].length - offset)
      for (let c = 0; c < channels; c++) {
        const plane = planes[c].subarray(offset, offset + length) as Float32Array<ArrayBuffer>
        fill(plane, c, start)
        for (let i = 0; i < length; i++) {
          if (!Number.isFinite(plane[i])) throw new Error('Non-finite audio in a decoded packet.')
        }
      }
      start += length
      this.written += length
      if (!this.resident) {
        this.buffered += length
        if (this.buffered === planes[0].length) await this.flush()
      }
    }
  }

  async finish(firstTimestamp?: string): Promise<PCM> {
    if (!this.written) throw new Error('The audio stream contains no complete frames.')
    const frames = this.written
    if (this.resident) {
      this.resident.channels = this.resident.channels.map((plane) => plane.subarray(0, frames))
      return this.resident
    }
    await this.flush()
    const { rate, channels } = this.layout
    const blob = await this.output!.finish(frames, firstTimestamp)
    return {
      rate,
      channels: this.preview!.finish(),
      stream: {
        id: '',
        blob,
        frames,
        channels,
        layout: rawLayout(rate, channels, frames),
        blockSize: BLOCK_FRAMES,
        previewStride: this.preview!.stride,
        backing: this.disk ? 'opfs' : 'blob',
      },
    }
  }
}

async function available(directory: FileSystemDirectoryHandle, originalSize: number) {
  let space = CACHE_LIMIT
  let headroom = CACHE_LIMIT
  const quota = await navigator.storage.estimate().catch(() => ({}) as StorageEstimate)
  if (quota.quota !== undefined) {
    // Leave at least two thirds of the origin for originals and other data.
    // Count existing cache pages only once when estimating free headroom.
    headroom = quota.quota - (quota.usage ?? 0) - originalSize - Math.max(128 * READ_SIZE, quota.quota * 0.1)
    space = Math.min(space, Math.floor(quota.quota / 3))
  }
  for await (const [name, handle] of directory.entries()) {
    if (!/^[a-f0-9]{64}\.f32$/.test(name) || handle.kind !== 'file') continue
    space -= (await handle.getFile()).size
  }
  return Math.min(space, headroom)
}

async function readCached(
  file: Blob,
  id: string,
  layout: Layout,
  metadata: Record<string, string>,
  job: Job,
): Promise<PCM | undefined> {
  const info = await footer(file, id)
  if (
    !info ||
    info.rate !== layout.rate ||
    info.channels !== layout.channels ||
    info.decoder !== layout.decoder
  )
    return
  const source = file.slice(0, file.size - FOOTER_BYTES)
  const digest = await hashBlob(source, portion(job, 0, 0.55))
  if (digest !== info.digest) return
  const pcm = await streamSource(
    id,
    source,
    rawLayout(info.rate, info.channels, info.frames),
    portion(job, 0.55, 1),
  )
  pcm.stream!.backing = 'opfs'
  if (info.firstTimestamp !== undefined) metadata.firstTimestamp = info.firstTimestamp
  return pcm
}

export async function decodedStream(
  id: string | undefined,
  layout: Layout,
  originalSize: number,
  metadata: Record<string, string>,
  job: Job,
  consume: (collector: DecodedAudio) => Promise<void>,
): Promise<PCM> {
  const required = layout.estimate * layout.channels * 4
  layout = { ...layout, decoder: metadata.decoder }
  async function run(output?: Backing) {
    if (!output && required > FALLBACK_LIMIT)
      throw new Error('This source needs more local cache space. Free storage or use native WAV or FLAC.')
    try {
      const collector = new DecodedAudio(layout, output)
      await consume(collector)
      job.signal?.throwIfAborted()
      return await collector.finish(metadata.firstTimestamp)
    } catch (error) {
      await output?.abort()
      throw error
    }
  }
  if (!id || required <= RESIDENT_BYTES || !globalThis.navigator?.locks || !navigator.storage?.getDirectory)
    return run()
  const directory = await cacheDirectory(true).catch(() => undefined)
  if (!directory) return run()
  const locks = navigator.locks
  let decoding = false
  try {
    return await locks.request(lockName(id), { mode: 'shared' }, async () => {
      const name = fileName(id)
      const existing = await directory
        .getFileHandle(name)
        .then((handle) => handle.getFile())
        .catch(() => undefined)
      if (existing?.size) {
        const cached = await readCached(existing, id, layout, metadata, job).catch(() => undefined)
        job.signal?.throwIfAborted()
        if (cached) return cached
        // A damaged cache never replaces the original or another tab's file.
        decoding = true
        return run()
      }
      return locks.request(lockName('write'), { ifAvailable: true }, async (lock) => {
        let writer: Backing | undefined
        if (lock) {
          const maximum = await available(directory, originalSize)
          if (maximum > required + FOOTER_BYTES) {
            const handle = await directory.getFileHandle(name, { create: true })
            if (!(await handle.getFile()).size) writer = await diskBacking(handle, id, layout, maximum)
          }
        }
        decoding = true
        return run(writer)
      })
    })
  } catch (error) {
    job.signal?.throwIfAborted()
    if (decoding && !(error instanceof CacheUnavailable)) throw error
    // Permission denial or quota pressure can still use temporary Blob pages.
    return run()
  }
}
