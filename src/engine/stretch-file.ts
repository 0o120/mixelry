import type { Job, PCM } from '../model'
import type { StreamSource } from '../media/types'
import { waveHeader } from '../media/pcm'
import {
  ChannelRelations,
  checkStretchShape,
  stretchBlocks,
  unchangedStretch,
  type StretchOptions,
} from './stretch-core'
import { stretchTakeLayout } from './stretch-plan'

export const STRETCH_PAGE_BYTES = 1024 * 1024
export type FileInput = {
  rate: number
  channels: number
  start: number
  frames: number
  stream?: StreamSource
  options: StretchOptions
}
export type PageReader = (start: number, end: number, reuse?: Float32Array[]) => Promise<Float32Array[]>
/** Return an owned, reusable page only after the bytes have been consumed. */
export type PageWriter = (page: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>
export type FileCommand =
  | { op: 'file'; sources: FileInput[] }
  | { op: 'samples'; channels: Float32Array[] }
  | { op: 'reuse'; buffer: ArrayBuffer }
export type FileReport =
  | { op: 'read'; take: number; start: number; end: number; reuse?: Float32Array[] }
  | { op: 'page'; take: number; bytes: Uint8Array<ArrayBuffer> }
  | { op: 'progress'; fraction: number }
  | { op: 'complete'; sizes: number[] }
  | { op: 'failed'; message: string }

export function fileInput(pcm: PCM, start: number, end: number, options: StretchOptions): FileInput {
  const layout = stretchTakeLayout({ pcm, startNative: start, endNative: end })
  checkStretchShape(layout.frames, layout.rate, layout.channels, options)
  return { ...layout, options }
}

/** Copy a bounded resident window. Never transfer a project plane's
 * underlying buffer, including when the plane itself is a subarray. */
export function copyStretchWindow(pcm: PCM, start: number, end: number, reuse?: Float32Array[]) {
  const count = end - start
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    count <= 0 ||
    count * pcm.channels.length * 4 > STRETCH_PAGE_BYTES ||
    end > pcm.channels[0].length
  ) {
    throw new Error('Invalid stretch window.')
  }
  return pcm.channels.map((plane, c) => {
    const candidate = reuse?.[c]
    const out =
      candidate && candidate.length >= count ? candidate.subarray(0, count) : new Float32Array(count)
    out.set(plane.subarray(start, end))
    return out
  })
}

class InputPage {
  readonly size: number
  private first = -1
  private data?: Float32Array[]
  constructor(
    private layout: FileInput,
    private read: PageReader,
  ) {
    this.size = Math.floor(STRETCH_PAGE_BYTES / (layout.channels * 4))
  }
  async get(position: number) {
    const request = this.size * Math.floor(position / this.size)
    if (this.data && request === this.first) return this.data
    const { start, frames, channels } = this.layout
    const n = Math.min(frames - request, this.size)
    const data = await this.read(start + request, start + request + n, this.data)
    if (data.length !== channels || data.some((plane) => plane.length !== n))
      throw new Error('Short stretch input read.')
    for (const plane of data)
      for (let i = 0; i < plane.length; i++) {
        if (!Number.isFinite(plane[i])) throw new Error('Stretch input contains a non-finite sample.')
      }
    this.first = request
    this.data = data
    return data
  }
  async copy(position: number, count: number, target: Float32Array[], keep: number[]) {
    let done = 0
    while (done < count) {
      const data = await this.get(position + done)
      const from = position + done - this.first
      const take = Math.min(count - done, data[0].length - from)
      for (let c = 0; c < target.length; c++) target[c].set(data[keep[c]].subarray(from, from + take), done)
      done += take
    }
  }
}

class WavePages {
  private data: Uint8Array<ArrayBuffer>
  private view: DataView<ArrayBuffer>
  private used = 0
  private written = 0
  private readonly stride: number
  private readonly expected: number
  frames = 0
  constructor(
    private layout: FileInput,
    private write: PageWriter,
    private capacity: number,
    private indices: number[],
    private signs: number[],
  ) {
    this.data = new Uint8Array(capacity)
    this.view = new DataView(this.data.buffer)
    const original = layout.stream?.layout
    const mask = original && 'metadata' in original ? original.metadata.channelMask : undefined
    const channelMask = mask === undefined ? undefined : Number(mask)
    const header = waveHeader({
      rate: layout.rate,
      channels: layout.channels,
      frames: layout.options.length,
      bits: 32,
      channelMask,
    })
    this.stride = layout.channels * 4
    this.expected = header.byteLength + this.stride * layout.options.length
    this.data.set(header)
    this.used = header.byteLength
  }
  private async flush() {
    if (!this.used) return
    const buffer = await this.write(this.data.subarray(0, this.used))
    if (buffer.byteLength !== this.capacity) throw new Error('Incomplete stretch output buffer.')
    this.data = new Uint8Array(buffer)
    this.view = new DataView(buffer)
    this.written += this.used
    this.used = 0
  }
  async append(planes: Float32Array[]) {
    const count = planes[0].length
    for (let i = 0; i < count;) {
      if (this.used + this.stride > this.data.length) await this.flush()
      const end = Math.min(count, i + Math.floor((this.data.length - this.used) / this.stride))
      const view = this.view
      let offset = this.used
      for (; i < end; i++) {
        for (let c = 0; c < this.indices.length; c++) {
          const value = planes[this.indices[c]][i] * this.signs[c]
          if (!Number.isFinite(value)) throw new Error('Stretch produced a non-finite sample.')
          view.setFloat32(offset, value, true)
          offset += 4
        }
      }
      this.used = offset
    }
    this.frames += count
  }
  async finish() {
    if (this.frames !== this.layout.options.length) throw new Error('Mismatched stretch duration.')
    await this.flush()
    if (this.written !== this.expected) throw new Error('Mismatched stretch file size.')
    return this.written
  }
}

/** One sequential reader and one backpressured output page. Processing
 * never allocates PCM proportional to the length of the source or result. */
export async function printStretch(
  raw: string,
  input: FileInput,
  read: PageReader,
  write: PageWriter,
  job: Job = {},
) {
  const result = await printTogether(raw, [input], [read], [write], job)
  return result[0]
}

export async function printTogether(
  raw: string,
  inputs: FileInput[],
  readers: PageReader[],
  writers: PageWriter[],
  job: Job = {},
) {
  job.signal?.throwIfAborted()
  const { frames, rate, options } = inputs[0]
  const channels = inputs.reduce((sum, item) => sum + item.channels, 0)
  const points = checkStretchShape(frames, rate, channels, options)
  if (inputs.some((s) => s.rate !== rate || s.frames !== frames || s.options.length !== options.length)) {
    throw new Error('Inconsistent linked stretch layout.')
  }
  const source = new InputPage({ rate, start: 0, frames, channels, options }, async (start, end, reuse) => {
    const group: Float32Array[] = []
    for (let i = 0; i < inputs.length; i++) {
      job.signal?.throwIfAborted()
      const item = inputs[i]
      const planes = await readers[i](
        item.start + start,
        item.start + end,
        reuse?.slice(group.length, group.length + item.channels),
      )
      if (planes.length !== item.channels) throw new Error('Short stretch input read.')
      group.push(...planes)
    }
    return group
  })
  const identity = unchangedStretch(options, points)
  let processed = 0,
    scanned = 0
  const shared = new ChannelRelations(channels)
  if (!identity) {
    for (let i = 0; i < frames && shared.pending; i += source.size) {
      job.signal?.throwIfAborted()
      const planes = await source.get(i)
      shared.inspect(planes)
      scanned = (0.1 * (i + planes[0].length)) / frames
      job.progress?.(scanned)
    }
  }
  const { keep, indices, signs } = shared.mapping(identity)
  let first = 0
  const outputs = inputs.map((item, i) => {
    const last = first + item.channels
    const output = new WavePages(
      item,
      writers[i],
      Math.floor((STRETCH_PAGE_BYTES * item.channels) / channels),
      indices.slice(first, last),
      signs.slice(first, last),
    )
    first = last
    return output
  })
  if (identity) {
    for (let i = 0; i < frames; i += source.size) {
      job.signal?.throwIfAborted()
      const data = await source.get(i)
      for (const out of outputs) {
        job.signal?.throwIfAborted()
        await out.append(data)
      }
      job.progress?.((0.99 * outputs[0].frames) / frames)
    }
  } else {
    const controls: Job = {
      signal: job.signal,
      progress: (f) => job.progress?.(scanned + (0.99 - scanned) * f),
    }
    for (const block of stretchBlocks(raw, rate, keep.length, options, points, controls)) {
      job.signal?.throwIfAborted()
      if (block.input) {
        if (block.position !== processed) throw new Error('Discontinuous stretch input.')
        await source.copy(block.position, block.frames, block.planes, keep)
        processed += block.frames
      } else {
        for (const output of outputs) {
          job.signal?.throwIfAborted()
          if (block.position !== output.frames) throw new Error('Discontinuous stretch output.')
          await output.append(block.planes)
        }
      }
    }
    if (processed !== frames) throw new Error('Incomplete stretch input.')
  }
  job.signal?.throwIfAborted()
  const bytes: number[] = []
  for (const output of outputs) {
    job.signal?.throwIfAborted()
    bytes.push(await output.finish())
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return bytes
}

/** A balanced Blob tree retains only logarithmically many JS handles.
 * The immutable WAV bytes themselves use the browser's Blob backing. */
export class StretchBlob {
  private readonly levels: (Blob | undefined)[] = []
  private size = 0
  append(bytes: Uint8Array<ArrayBuffer>) {
    if (!bytes.length || bytes.length > STRETCH_PAGE_BYTES) throw new Error('Invalid stretch output page.')
    let blob = new Blob([bytes])
    let level = 0
    while (this.levels[level]) {
      blob = new Blob([this.levels[level]!, blob])
      this.levels[level] = undefined
      level++
    }
    this.levels[level] = blob
    this.size += bytes.length
  }
  async finish(expected: number): Promise<Blob> {
    const parts: Blob[] = []
    for (let i = this.levels.length - 1; i >= 0; i--) if (this.levels[i]) parts.push(this.levels[i]!)
    const file = new Blob(parts, { type: 'audio/wav' })
    const front = await file.slice(0, 12).arrayBuffer()
    const back = await file.slice(-4).arrayBuffer()
    if (
      this.size !== expected ||
      file.size !== expected ||
      front.byteLength !== 12 ||
      back.byteLength !== 4
    ) {
      throw new Error('The browser could not retain the entire stretch file. Check available local storage.')
    }
    return file
  }
}
