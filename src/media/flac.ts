import type { Job, PCM } from '../model'
import {
  allocate,
  BLOCK_FRAMES,
  code,
  readBytes,
  readText,
  READ_SIZE,
  RESIDENT_BYTES,
  validateLayout,
} from './common'
import { Preview } from './preview'
import type { DecodeResult } from './types'

// Native FLAC stream decoder following RFC 9639 §§8–9. This path keeps
// integer PCM exact to 24 bits without relying on WebCodecs or a device rate.
const ended = new Error('Truncated FLAC frame.')
const fixed = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]]
const rates = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000]
const widths = [0, 8, 12, -1, 16, 20, 24, 32]

function crcTable(width: 8 | 16, poly: number) {
  const table = new Uint16Array(256)
  for (let i = 0; i < table.length; i++) {
    let crc = i << (width - 8)
    for (let j = 0; j < 8; j++) {
      crc = (crc << 1) ^ ((crc >>> (width - 1)) & 1 ? poly : 0)
    }
    table[i] = crc & ((1 << width) - 1)
  }
  return table
}
const crc8 = crcTable(8, 0x07)
const crc16 = crcTable(16, 0x8005)

class BitStream {
  private register = 0
  available = 0
  pos: number
  bytes: Uint8Array

  constructor(bytes: Uint8Array, pos: number) {
    this.bytes = bytes
    this.pos = pos
  }

  read(count: number): number {
    if (count > 24) return this.read(count - 16) * 65536 + this.read(16)
    while (this.available < count) {
      if (this.pos >= this.bytes.length) throw ended
      this.register = (this.register << 8) | this.bytes[this.pos++]
      this.available += 8
    }
    this.available -= count
    return (this.register >>> this.available) & ((1 << count) - 1)
  }

  signed(count: number) {
    if (count === 0) return 0
    const raw = this.read(count)
    if (count <= 32) return (raw << (32 - count)) >> (32 - count)
    return raw >= 2 ** (count - 1) ? raw - 2 ** count : raw
  }

  unary() {
    let zeros = 0
    for (;;) {
      if (this.available === 0) {
        if (this.pos === this.bytes.length) throw ended
        this.register = this.bytes[this.pos++]
        this.available = 8
      }
      const remaining = this.register & ((1 << this.available) - 1)
      if (remaining) {
        const bits = 32 - Math.clz32(remaining)
        zeros += this.available - bits
        this.available = bits - 1
        return zeros
      }
      zeros += this.available
      this.available = 0
    }
  }

  codedNumber() {
    const first = this.read(8)
    if (first < 128) return first
    const count = Math.clz32((~first & 255) << 24)
    if (count < 2 || count > 7) throw new Error('Invalid FLAC frame number.')
    let value = first & (127 >> count)
    for (let i = 1; i < count; i++) {
      const byte = this.read(8)
      if ((byte & 192) !== 128) throw new Error('Broken FLAC frame number.')
      value = value * 64 + (byte & 63)
    }
    return value
  }
}

function subframe(stream: BitStream, data: Float64Array, count: number, width: number) {
  if (stream.read(1)) throw new Error('Invalid FLAC subframe.')
  const type = stream.read(6)
  const wasted = stream.read(1) ? stream.unary() + 1 : 0
  const bits = width - wasted
  if (bits < 1) throw new Error('Invalid FLAC sample width.')
  if (type === 0) {
    data.fill(stream.signed(bits), 0, count)
  } else if (type === 1) {
    for (let i = 0; i < count; i++) data[i] = stream.signed(bits)
  } else {
    const order = type < 32 ? type - 8 : type - 31
    if (order < 0 || (type < 32 && order > 4) || order >= count)
      throw new Error('Invalid FLAC prediction order.')
    for (let i = 0; i < order; i++) data[i] = stream.signed(bits)
    let coefficients = fixed[order]
    let divisor = 1
    if (type >= 32) {
      const precision = stream.read(4) + 1
      const shift = stream.signed(5)
      if (precision > 15 || shift < 0) throw new Error('Invalid FLAC prediction coefficients.')
      divisor = 1 << shift
      coefficients = Array.from({ length: order }, () => stream.signed(precision))
    }
    const paramBits = 4 + stream.read(2)
    const partitions = 1 << stream.read(4)
    const stride = count / partitions
    if (paramBits > 5 || !Number.isInteger(stride) || stride <= order)
      throw new Error('Invalid FLAC residual partition.')
    let i = order
    for (let part = 1; part <= partitions; part++) {
      const k = stream.read(paramBits)
      const raw = k === (1 << paramBits) - 1
      const precision = raw ? stream.read(5) : 0
      const multiplier = 1 << k
      for (; i < part * stride; i++) {
        let residual
        if (raw) residual = stream.signed(precision)
        else {
          const folded = stream.unary() * multiplier + stream.read(k)
          if (folded > 0xfffffffe) throw new Error('Out-of-range FLAC residual.')
          residual = (folded >>> 1) ^ -(folded & 1)
        }
        let prediction = 0
        for (let j = 0; j < order; j++) prediction += coefficients[j] * data[i - j - 1]
        data[i] = residual + Math.floor(prediction / divisor)
      }
    }
  }
  if (wasted) {
    const factor = 2 ** wasted
    for (let i = 0; i < count; i++) data[i] *= factor
  }
}

type Layout = { bits: number; channels: number; rate: number; frames: number; block: number; offset: number }
export type IndexedFlac = Layout & { index: Float64Array }

function frame(
  bytes: Uint8Array,
  start: number,
  info: Layout,
  planes: Float64Array[],
  number: number,
  position: number,
) {
  const stream = new BitStream(bytes, start)
  if (stream.read(15) !== 0x7ffc) throw new Error('Missing FLAC sync header.')
  const variable = stream.read(1)
  const sizeCode = stream.read(4)
  const rateCode = stream.read(4)
  const mode = stream.read(4)
  const bitCode = stream.read(3)
  if (stream.read(1) || mode > 10 || !sizeCode || rateCode === 15)
    throw new Error('Reserved FLAC header value.')
  if (stream.codedNumber() !== (variable ? position : number)) throw new Error('Gap in FLAC frame sequence.')
  const count =
    sizeCode === 1
      ? 192
      : sizeCode < 6
        ? 576 << (sizeCode - 2)
        : sizeCode === 6
          ? stream.read(8) + 1
          : sizeCode === 7
            ? stream.read(16) + 1
            : 256 << (sizeCode - 8)
  const rate =
    rateCode === 12
      ? stream.read(8) * 1000
      : rateCode === 13
        ? stream.read(16)
        : rateCode === 14
          ? stream.read(16) * 10
          : rates[rateCode] || info.rate
  if (
    count > info.block ||
    rate !== info.rate ||
    (widths[bitCode] || info.bits) !== info.bits ||
    (mode < 8 ? 1 + mode : 2) !== info.channels
  )
    throw new Error('Changing or inconsistent FLAC layout.')
  let crc = 0
  for (let i = start; i < stream.pos; i++) crc = crc8[crc ^ bytes[i]]
  if (stream.read(8) !== crc) throw new Error('FLAC header checksum failed.')
  for (let c = 0; c < planes.length; c++) {
    const side = mode >= 8 && (mode === 9 ? c === 0 : c === 1)
    subframe(stream, planes[c], count, info.bits + Number(side))
  }
  if (stream.read(stream.available)) throw new Error('Invalid FLAC frame padding.')
  crc = 0
  for (let i = start; i < stream.pos; i++) crc = ((crc << 8) & 65535) ^ crc16[(crc >>> 8) ^ bytes[i]]
  if (stream.read(16) !== crc) throw new Error('FLAC frame checksum failed.')
  if (mode >= 8) {
    const [left, right] = planes
    for (let i = 0; i < count; i++) {
      if (mode === 8) right[i] = left[i] - right[i]
      else if (mode === 9) left[i] += right[i]
      else {
        const half = Math.floor(right[i] * 0.5)
        const l = left[i] + right[i] - half
        right[i] = left[i] - half
        left[i] = l
      }
    }
  }
  return { count, end: stream.pos }
}

function comments(bytes: Uint8Array, metadata: Record<string, string>) {
  if (bytes.length < 8) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const fields = [
    'title',
    'artist',
    'album',
    'tracknumber',
    'date',
    'genre',
    'comment',
    'copyright',
    'waveformatextensible_channel_mask',
  ]
  let pos = 4 + view.getUint32(0, true)
  if (pos + 4 > bytes.length) return
  metadata.encoder = readText(bytes.subarray(4, pos))
  const count = view.getUint32(pos, true)
  pos += 4
  for (let i = 0; i < count && pos + 4 <= bytes.length; i++) {
    const length = view.getUint32(pos, true)
    pos += 4
    if (pos + length > bytes.length) break
    const text = readText(bytes.subarray(pos, pos + length))
    const divider = text.indexOf('=')
    const field = text.slice(0, divider).toLowerCase()
    if (divider > 0 && fields.includes(field)) metadata[field] = text.slice(divider + 1)
    pos += length
  }
}

async function inspect(file: Blob, metadata: Record<string, string>): Promise<Layout> {
  const bytes = await readBytes(file, 0, 42)
  if (code(bytes) !== 'fLaC' || (bytes[4] & 127) !== 0 || bytes[5] || bytes[6] || bytes[7] !== 34)
    throw new Error('Invalid FLAC stream information.')
  const view = new DataView(bytes.buffer)
  const rate = view.getUint32(18) >>> 12
  const channels = ((bytes[20] >>> 1) & 7) + 1
  const bits = ((view.getUint16(20) >>> 4) & 31) + 1
  const frames = (bytes[21] & 15) * 2 ** 32 + view.getUint32(22)
  const block = view.getUint16(10)
  validateLayout(rate, channels)
  if (bits < 4 || view.getUint16(8) < 16 || block < view.getUint16(8))
    throw new Error('Invalid FLAC block or bit depth.')
  let offset = 42
  let final = bytes[4] & 128
  for (let n = 0; !final; n++) {
    if (n > 4096) throw new Error('Too many FLAC metadata blocks.')
    const header = await readBytes(file, offset, 4)
    const type = header[0] & 127
    final = header[0] & 128
    const length = new DataView(header.buffer).getUint32(0) & 0xffffff
    offset += 4
    if (type === 127 || type === 0 || offset + length > file.size)
      throw new Error('Invalid FLAC metadata block.')
    if (type === 4) comments(await readBytes(file, offset, Math.min(length, READ_SIZE)), metadata)
    offset += length
  }
  return { bits, channels, rate, frames, block, offset }
}

type Cursor = { number: number; position: number; offset: number }
type Visitor = (data: Float32Array[], count: number, position: number, number: number, offset: number) => void

async function scan(file: Blob, info: Layout, cursor: Cursor, stop: number, visit: Visitor, job: Job = {}) {
  const { channels, frames, bits, block } = info
  const planes = Array.from({ length: channels }, () => new Float64Array(block))
  const decodedPlanes = Array.from({ length: channels }, () => new Float32Array(block))
  const scale = 2 ** (1 - bits)
  let { number, position, offset } = cursor
  let size = Math.min(READ_SIZE, Math.ceil(((stop - position + block) * channels * bits) / 8) + 4096)
  while (offset < file.size && position < stop) {
    job.signal?.throwIfAborted()
    const bytes = await readBytes(file, offset, Math.min(size, file.size - offset))
    let start = 0
    while (start < bytes.length && position < stop) {
      // Some files have zero fill after the audio. Only accept it once
      // the declared sample count has been reached through verified frames.
      // Keep checking subsequent chunks so padding cannot hide extra data.
      if (frames && position === frames) {
        for (; start < bytes.length; start++)
          if (bytes[start] !== 0) throw new Error('Unexpected data after the final FLAC frame.')
        break
      }
      let decoded
      try {
        decoded = frame(bytes, start, info, planes, number, position)
      } catch (error) {
        if (error !== ended || offset + bytes.length === file.size) throw error
        if (!start) {
          if (size >= 16 * READ_SIZE) throw new Error('Oversize FLAC frame.', { cause: error })
          size *= 2
        }
        break
      }
      const { end, count } = decoded
      const next = position + count
      if (frames && next > frames) throw new Error('FLAC contains excess frames.')
      for (let c = 0; c < channels; c++) {
        const plane = planes[c],
          output = decodedPlanes[c]
        for (let i = 0; i < count; i++) {
          const sample = plane[i] * scale
          if (!(sample >= -1 && sample < 1)) throw new Error('Invalid FLAC sample.')
          output[i] = sample
        }
      }
      visit(decodedPlanes, count, position, number, offset + start)
      number++
      position = next
      start = end
    }
    offset += start
    job.progress?.(offset / file.size)
  }
  return position
}

/** Sparse positions are [sample, frame number, byte offset] triples. Each FLAC
 * frame is independently decodable, so the original file is the backing store. */
export async function readFlacWindow(
  file: Blob,
  info: IndexedFlac,
  start: number,
  end: number,
  destination: Float32Array[],
) {
  const table = info.index
  let left = 0,
    right = table.length / 3
  while (right - left > 1) {
    const mid = Math.floor((left + right) / 2)
    if (table[mid * 3] <= start) left = mid
    else right = mid
  }
  const cursor = { position: table[3 * left], number: table[3 * left + 1], offset: table[3 * left + 2] }
  const position = await scan(file, info, cursor, end, (data, count, frame) => {
    const from = Math.max(start - frame, 0)
    const to = Math.min(end - frame, count)
    if (to <= from) return
    for (let c = 0; c < info.channels; c++)
      destination[c].set(data[c].subarray(from, to), frame + from - start)
  })
  if (position < end) throw new Error('Missing FLAC frames in requested window.')
}

export async function decodeFlac(
  file: Blob,
  job: Job = {},
  residentBytes = RESIDENT_BYTES,
): Promise<DecodeResult> {
  const metadata: Record<string, string> = {}
  const info = await inspect(file, metadata)
  const { rate, channels, frames, bits, block } = info
  const maximum = Math.floor(residentBytes / channels / 4)
  let preview = frames > maximum ? new Preview(channels, frames) : undefined
  let pcm: PCM = preview ? { channels: [], rate } : allocate(rate, channels, frames || block)
  let index: number[] = []
  let spacing = BLOCK_FRAMES / 2
  const start = { number: 0, position: 0, offset: info.offset }
  const length = await scan(
    file,
    info,
    start,
    Infinity,
    (data, count, position, number, offset) => {
      const next = position + count
      if (!frames || preview) {
        if (!index.length || position >= index[index.length - 3] + spacing)
          index.push(position, number, offset)
        if (index.length >= 3 * 65536) {
          index = index.filter((_, i) => i % 6 < 3)
          spacing *= 2
        }
      }
      if (!preview && next > maximum) {
        preview = new Preview(channels)
        preview.add(pcm.channels, position)
        pcm.channels = []
      }
      if (preview) {
        preview.add(data, count)
      } else {
        if (next > pcm.channels[0].length) {
          const expanded = allocate(rate, channels, Math.min(maximum, Math.max(next, 2 * position)))
          for (let c = 0; c < channels; c++) expanded.channels[c].set(pcm.channels[c])
          pcm = expanded
        }
        for (let c = 0; c < channels; c++) pcm.channels[c].set(data[c].subarray(0, count), position)
      }
    },
    job,
  )
  if (!length || (frames && length !== frames)) throw new Error('Missing FLAC frames.')
  if (preview) {
    pcm.channels = preview.finish()
    pcm.stream = {
      id: '',
      frames: length,
      channels,
      blockSize: BLOCK_FRAMES,
      blob: file,
      previewStride: preview.stride,
      layout: { ...info, frames: length, index: Float64Array.from(index) },
    }
  } else if (!frames) pcm.channels = pcm.channels.map((plane) => plane.subarray(0, length))
  return { pcm, codec: 'FLAC', bits, metadata }
}
