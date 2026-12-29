import { clean, READ_SIZE } from './common'
import { FALLBACK_LIMIT } from './cache'
import { aiffHeader, packPcm, waveHeader, type PcmSpec } from './pcm'
import type { ExportOptions } from './types'

export type Encoding = PcmSpec & {
  format: ExportOptions['format']
  bitrate: number
  quality: number
  dither: boolean
  artwork?: Blob
}
export type Samples = Int16Array<ArrayBuffer> | Int32Array<ArrayBuffer> | Float32Array<ArrayBuffer>
export type OutputWriter = (bytes: Uint8Array<ArrayBuffer>, position: number) => Promise<void>
export type Encoder = {
  add: (data: Samples, frame: number, raw?: { left: Float32Array; right: Float32Array }) => Promise<void>
  finish: () => Promise<void>
  cancel: () => Promise<void>
}

export const mimeTypes: Record<Encoding['format'], string> = {
  wav: 'audio/wav',
  aiff: 'audio/aiff',
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg; codecs=opus',
  vorbis: 'audio/ogg; codecs=vorbis',
  webm: 'audio/webm; codecs=opus',
  m4a: 'audio/mp4',
}

/** Browser-owned Blob pages allow small header rewrites without flattening the
 * file into a growing array. A file handle can instead provide a direct writer. */
export class BlobOutput {
  private pieces = new Map<number, Blob>()
  private length = 0
  write: OutputWriter = async (bytes, position) => {
    if (position < 0 || !Number.isSafeInteger(position)) throw new Error('Invalid output offset.')
    if (position + bytes.length > FALLBACK_LIMIT)
      throw new Error(
        'The render exceeds the browser download budget. Use a direct file save or select a shorter interval.',
      )
    this.length = Math.max(this.length, position + bytes.length)
    let copied = 0
    while (copied < bytes.length) {
      const start = position + copied
      const page = Math.floor(start / READ_SIZE)
      const offset = start % READ_SIZE
      const count = Math.min(bytes.length - copied, READ_SIZE - offset)
      const old = this.pieces.get(page)
      const parts: BlobPart[] = []
      if (offset) {
        if (old) parts.push(old.slice(0, offset))
        if ((old?.size ?? 0) < offset) parts.push(new Uint8Array(offset - (old?.size ?? 0)))
      }
      parts.push(bytes.subarray(copied, copied + count))
      if (old && offset + count < old.size) parts.push(old.slice(offset + count))
      this.pieces.set(page, new Blob(parts))
      copied += count
    }
  }
  file(format: Encoding['format']) {
    return this.blob(mimeTypes[format])
  }
  blob(type: string) {
    const parts: Blob[] = []
    for (let p = 0; p < this.length; p += READ_SIZE) {
      const part = this.pieces.get(parts.length)
      if (!part || part.size !== Math.min(READ_SIZE, this.length - p))
        throw new Error('Output contains missing data.')
      parts.push(part)
    }
    if (!parts.length) throw new Error('The encoder returned an empty file.')
    return new Blob(parts, { type })
  }
}

export async function startEncoder(spec: Encoding, write: OutputWriter): Promise<Encoder> {
  if (spec.format === 'vorbis') {
    const { vorbisEncoder } = await import('./vorbis')
    return vorbisEncoder(spec, write)
  }
  if (spec.format !== 'wav' && spec.format !== 'aiff') {
    const { compressedEncoder } = await import('./compressed')
    return compressedEncoder(spec, write)
  }
  const little = spec.format === 'wav'
  const header = little ? waveHeader(spec) : aiffHeader(spec)
  await write(header, 0)
  let pos = header.length
  return {
    async add(data) {
      const bytes = packPcm(data, little)
      await write(bytes, pos)
      pos += bytes.length
    },
    async finish() {
      if (pos !== header.length + (spec.frames * spec.channels * spec.bits) / 8)
        throw new Error('PCM encoder received the wrong number of frames.')
      if (pos % 2) await write(new Uint8Array(1), pos)
    },
    async cancel() {},
  }
}

export function encoding(options: ExportOptions, rate: number, frames: number, start: number): Encoding {
  const { format, title, artist } = options
  if (!Object.hasOwn(mimeTypes, format)) throw new Error('Unknown export format.')
  const channels = options.channels ?? 2
  if (channels !== 1 && channels !== 2) throw new Error('Choose mono or stereo output.')
  const integer = format === 'wav' || format === 'aiff' || format === 'flac'
  const bits = integer ? (options.bits ?? 24) : format === 'mp3' ? 16 : 32
  if (integer && !(bits === 16 || bits === 24 || (bits === 32 && format === 'wav')))
    throw new Error('Choose 16-bit or 24-bit PCM, or 32-bit float WAV.')
  const bitrate = options.bitrate ?? (format === 'mp3' ? 320 : 192)
  const quality = options.quality ?? 6
  if (format === 'vorbis' && (!Number.isFinite(quality) || quality < -1 || quality > 10))
    throw new Error('Choose a Vorbis VBR quality between −1 and 10.')
  if (format === 'mp3') {
    if (rate !== 44100 && rate !== 48000) throw new Error('Choose 44.1 or 48 kHz for MP3.')
    if (![96, 112, 128, 160, 192, 224, 256, 320].includes(bitrate))
      throw new Error('Unsupported MP3 bitrate. Choose 128, 192, 256 or 320 kbps.')
  }
  if ((format === 'webm' || format === 'ogg') && rate !== 48000) throw new Error('Choose 48 kHz for Opus.')
  if (format === 'm4a' && rate > 48000) throw new Error('Choose 44.1 or 48 kHz for AAC.')
  if (format === 'm4a' && ![128, 160, 192].includes(bitrate))
    throw new Error('Choose 128, 160 or 192 kbps for the local AAC encoder.')
  if (options.bwf && format !== 'wav') throw new Error('Choose WAV for Broadcast Wave timing.')
  if (options.artwork && !['mp3', 'flac', 'm4a'].includes(format))
    throw new Error('Choose MP3, FLAC or M4A to embed cover art.')
  if (
    options.trackNumber !== undefined &&
    (!Number.isSafeInteger(options.trackNumber) || options.trackNumber < 1 || options.trackNumber > 65535)
  )
    throw new Error('Choose a track number from 1 to 65,535.')
  return {
    format,
    rate,
    bits,
    frames,
    channels,
    bitrate,
    quality,
    dither: !!options.dither && integer && bits < 32,
    title: title ? clean(title) : undefined,
    artist: artist ? clean(artist) : undefined,
    album: options.album ? clean(options.album) : undefined,
    trackNumber: options.trackNumber,
    sampleLoop: options.sampleLoop,
    artwork: options.artwork,
    timeReference: options.bwf ? start : undefined,
    broadcast: options.bwf ? options.broadcast : undefined,
  }
}

/** Only one final quantizer handles PCM formats. TPDF uses a reproducible
 * pair of uniforms, measured in output least significant bits. */
export class Quantizer {
  private state = 0x35da74b1
  private scale: number
  private dither: boolean
  private channels: number
  private bits: number
  constructor(spec: Encoding) {
    this.channels = spec.channels
    this.bits = spec.bits
    this.scale = 2 ** (this.bits - 1)
    this.dither = spec.dither
  }
  private uniform() {
    let s = this.state
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    this.state = s
    return (s >>> 0) / 4294967296
  }
  skip(frames: number) {
    if (!this.dither) return
    for (let i = 0; i < frames * this.channels * 2; i++) this.uniform()
  }
  private value(sample: number) {
    const x = sample * this.scale + (this.dither ? this.uniform() - this.uniform() : 0)
    const signed = Math.min(this.scale - 1, Math.max(-this.scale, Math.round(x)))
    return this.bits === 24 ? signed << 8 : signed
  }
  pack(left: Float32Array, right: Float32Array, count: number): Samples {
    const size = count * this.channels
    const out =
      this.bits === 32
        ? new Float32Array(size)
        : this.bits === 24
          ? new Int32Array(size)
          : new Int16Array(size)
    let p = 0
    for (let i = 0; i < count; i++) {
      out[p++] = this.bits === 32 ? left[i] : this.value(left[i])
      if (this.channels === 2) out[p++] = this.bits === 32 ? right[i] : this.value(right[i])
    }
    return out
  }
}
