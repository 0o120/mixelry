import type { Job, PCM } from '../model'
import { allocate, clean, code, readBytes, readText, READ_SIZE, validateLayout } from './common'
import type { DecodeResult } from './types'
import { CUE_BUDGET, CueReader, waveCueData, type WaveCue } from './cues'
import { validateBroadcast, type BroadcastFields } from './broadcast'

export type PcmLayout = {
  codec: string
  offset: number
  rate: number
  channels: number
  frames: number
  stride: number
  bits: number
  float: boolean
  little: boolean
  unsigned: boolean
  metadata: Record<string, string>
}

function parseList(data: Uint8Array, metadata: Record<string, string>) {
  if (code(data) !== 'INFO') return
  const names: Record<string, string> = {
    INAM: 'title',
    IART: 'artist',
    IPRD: 'album',
    ICMT: 'comment',
    ICRD: 'date',
    IGNR: 'genre',
    ICOP: 'copyright',
    ITRK: 'track',
    ISFT: 'encoder',
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let i = 4; i + 8 <= data.length;) {
    const key = names[code(data, i)]
    const size = view.getUint32(i + 4, true)
    if (i + 8 + size > data.length) break
    if (key) metadata[key] = readText(data.subarray(i + 8, i + 8 + size))
    i += 8 + size + (size & 1)
  }
}

function parseRate80(view: DataView, pos: number) {
  const exponent = view.getUint16(pos)
  if (exponent === 0 || exponent >= 0x7fff) return NaN
  return Number(view.getBigUint64(pos + 2)) * 2 ** (exponent - 16383 - 63)
}

function validateSize(value: bigint) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('File size exceeds safe address range.')
  return Number(value)
}

type PcmInput = Blob | Uint8Array
// Small files in a directory pass have already been read for hashing.
// Reuse those exact bytes instead of crossing a browser boundary per chunk.
function section(file: PcmInput, start: number, length: number) {
  if (!(file instanceof Uint8Array)) return readBytes(file, start, length)
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(length) ||
    start < 0 ||
    length < 0 ||
    start + length > file.length
  )
    throw new Error('Truncated audio data.')
  return new Uint8Array(file.buffer, file.byteOffset + start, length).slice()
}

/** Inspect chunk headers without loading the audio payload or large artwork. */
export async function inspectPcm(file: PcmInput): Promise<PcmLayout> {
  const fileSize = file instanceof Uint8Array ? file.length : file.size
  const header = await section(file, 0, 12)
  const container = code(header)
  const kind = code(header, 8)
  const aiff = container === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')
  const rf64 = container === 'RF64' || container === 'BW64'
  if (!aiff && (!(rf64 || container === 'RIFF' || container === 'RIFX') || kind !== 'WAVE'))
    throw new Error('Expected a WAV or AIFF container.')
  const le = !aiff && container !== 'RIFX'
  let little = le
  let end = rf64 ? fileSize : 8 + new DataView(header.buffer).getUint32(4, le)
  if (end > fileSize) throw new Error('Truncated ' + kind + ' container.')
  let offset = -1,
    payload = -1,
    channels = 0,
    rate = 0,
    bits = 0,
    stride = 0
  let frameCount: number | undefined
  let rf64Size: number | undefined
  let float = false
  const metadata: Record<string, string> = {}
  const cues = new CueReader()
  let chunks = 0
  for (let p = 12; p + 8 <= end;) {
    if (++chunks > 4096) throw new Error('Too many audio metadata chunks.')
    const chunk = await section(file, p, 8)
    const id = code(chunk)
    let size = new DataView(chunk.buffer).getUint32(4, le)
    p += 8
    if (rf64 && id === 'data' && size === 0xffffffff) {
      if (rf64Size === undefined) throw new Error('Missing RF64 data size.')
      size = rf64Size
    }
    if (p + size > end) throw new Error('Truncated ' + kind + ' chunk.')
    if ((!aiff && id === 'data') || (aiff && id === 'SSND')) {
      if (offset >= 0) throw new Error('Multiple audio data chunks are not supported.')
      offset = p
      payload = size
      if (aiff) {
        if (size < 8) throw new Error('Missing AIFF sound header.')
        const sound = await section(file, p, 8)
        const skip = 8 + new DataView(sound.buffer).getUint32(0)
        if (skip > size) throw new Error('Invalid AIFF sound offset.')
        offset += skip
        payload -= skip
      }
    } else if (['ds64', 'fmt ', 'COMM', 'bext', 'LIST', 'cue ', 'NAME', 'AUTH', 'ANNO'].includes(id)) {
      const data = await section(file, p, Math.min(size, id === 'LIST' || id === 'cue ' ? CUE_BUDGET : 4096))
      const view = new DataView(data.buffer)
      if (id === 'ds64' && rf64) {
        if (size < 28) throw new Error('Truncated RF64 size header.')
        end = 8 + validateSize(view.getBigUint64(0, true))
        if (end > fileSize || end < p + size) throw new Error('Invalid RF64 container size.')
        rf64Size = validateSize(view.getBigUint64(8, true))
        const frames = validateSize(view.getBigUint64(16, true))
        if (frames) frameCount = frames
      } else if (!aiff && id === 'fmt ') {
        if (size < 16 || stride) throw new Error('Malformed WAV format chunk.')
        let format = view.getUint16(0, le)
        channels = view.getUint16(2, le)
        rate = view.getUint32(4, le)
        stride = view.getUint16(12, le)
        bits = view.getUint16(14, le)
        if (format === 0xfffe) {
          if (size < 40 || view.getUint16(16, le) < 22 || view.getUint16(16, le) + 18 > size)
            throw new Error('Short WAVE extensible header.')
          const valid = view.getUint16(18, le)
          if (valid > bits) throw new Error('Invalid WAVE bit depth.')
          if (valid) {
            metadata.validBits = String(valid)
            if (valid < bits) metadata.containerBits = String(bits)
          }
          metadata.channelMask = '0x' + view.getUint32(20, le).toString(16)
          format = view.getUint32(24, le)
          if (format === 3 && valid && valid !== bits) throw new Error('Invalid extensible float depth.')
          const guid = [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]
          if (!guid.every((value, i) => data[28 + i] === value)) throw new Error('Unknown WAV subformat.')
        }
        if (format !== 1 && format !== 3)
          throw new Error('Compressed WAV is unsupported. Convert to PCM WAV or FLAC.')
        float = format === 3
      } else if (aiff && id === 'COMM') {
        if (size < (kind === 'AIFC' ? 22 : 18) || stride) throw new Error('Malformed AIFF format chunk.')
        channels = view.getUint16(0)
        frameCount = view.getUint32(2)
        bits = view.getUint16(6)
        rate = parseRate80(view, 8)
        stride = (channels * bits) / 8
        if (kind === 'AIFC') {
          const subtype = code(data, 18).toLowerCase()
          if (!['none', 'twos', 'sowt', 'fl32', 'fl64'].includes(subtype))
            throw new Error('Compressed AIFF is unsupported. Convert to PCM AIFF or WAV.')
          little = subtype === 'sowt'
          float = subtype.startsWith('fl')
          if (float && Number(subtype.slice(2)) !== bits) throw new Error('AIFF float bit depth mismatch.')
        }
      } else if (!aiff && id === 'bext' && size >= 348) {
        metadata.description = readText(data.subarray(0, 256))
        metadata.originator = readText(data.subarray(256, 288))
        metadata.originatorReference = readText(data.subarray(288, 320))
        metadata.originationDate = readText(data.subarray(320, 330))
        metadata.originationTime = readText(data.subarray(330, 338))
        metadata.timeReference = String(view.getBigUint64(338, le))
        metadata.bextVersion = String(view.getUint16(346, le))
        if (size >= 412 && data.subarray(348, 412).some((byte) => byte !== 0))
          metadata.umid = Array.from(data.subarray(348, 412), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join('')
        if (size > 602) metadata.codingHistory = readText(data.subarray(602))
      } else if (!aiff && id === 'cue ') cues.cues(data, le)
      else if (!aiff && id === 'LIST' && code(data) === 'adtl') cues.labels(data, le)
      else if (!aiff && id === 'LIST') parseList(data, metadata)
      else if (aiff && id === 'NAME') metadata.title = readText(data)
      else if (aiff && id === 'AUTH') metadata.artist = readText(data)
      else if (aiff && id === 'ANNO') metadata.comment = readText(data)
    }
    p += size + (size & 1)
  }
  validateLayout(rate, channels)
  if (!(float ? [32, 64] : [8, 16, 24, 32]).includes(bits) || stride !== (channels * bits) / 8)
    throw new Error('Unsupported or inconsistent PCM bit depth and channel layout.')
  if (offset < 0 || payload <= 0 || payload % stride) throw new Error('Missing or incomplete audio data.')
  const frames = payload / stride
  cues.metadata(metadata, frames)
  if (frameCount !== undefined && frameCount !== frames)
    throw new Error('Declared frame count does not match audio data.')
  const label = aiff ? kind : rf64 ? container : 'WAV'
  return {
    codec: label + (float ? ' float' : ' PCM'),
    offset,
    channels,
    rate,
    frames,
    bits,
    stride,
    little,
    float,
    unsigned: !aiff,
    metadata,
  }
}

function readInt24(view: DataView, pos: number, little: boolean) {
  return little
    ? view.getInt8(pos + 2) * 65536 + view.getUint16(pos, true)
    : view.getInt8(pos) * 65536 + view.getUint16(pos + 1)
}

export function readPcmFrames(layout: PcmLayout, view: DataView, planes: Float32Array[], start: number) {
  const { bits, float, little, unsigned, channels, stride } = layout
  const bytes = bits / 8
  const valid = Number(layout.metadata.validBits) || bits
  const shift = bits - valid
  const scale = 2 ** (1 - valid)
  for (let c = 0; c < channels; c++) {
    const plane = planes[c]
    let sample = start
    for (let i = c * bytes; i < view.byteLength; i += stride) {
      if (float) {
        const value = bits === 32 ? view.getFloat32(i, little) : view.getFloat64(i, little)
        if (!Number.isFinite(Math.fround(value))) throw new Error('Audio contains non-finite float samples.')
        plane[sample++] = value
      } else {
        const value =
          bits === 8
            ? unsigned
              ? view.getUint8(i) - 128
              : view.getInt8(i)
            : bits === 16
              ? view.getInt16(i, little)
              : bits === 24
                ? readInt24(view, i, little)
                : view.getInt32(i, little)
        plane[sample++] = (shift ? value >> shift : value) * scale
      }
    }
  }
}

export async function decodePcm(file: PcmInput, job: Job = {}, header?: PcmLayout): Promise<DecodeResult> {
  const layout = header ?? (await inspectPcm(file))
  const { codec, frames, bits, stride, offset, rate, channels, metadata } = layout
  const pcm = allocate(rate, channels, frames)
  const block = Math.floor(READ_SIZE / stride)
  for (let frame = 0; frame < frames; frame += block) {
    job.signal?.throwIfAborted()
    const count = Math.min(block, frames - frame)
    const bytes = await section(file, offset + frame * stride, count * stride)
    readPcmFrames(layout, new DataView(bytes.buffer), pcm.channels, frame)
    job.progress?.((frame + count) / frames)
  }
  return { pcm, codec, bits, metadata }
}

function putAscii(bytes: Uint8Array, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    const value = text.charCodeAt(i)
    bytes[offset + i] = value < 128 ? value : 63
  }
}

function textChunk(id: string, value: string | undefined, little: boolean) {
  if (!value) return new Uint8Array()
  const text = new TextEncoder().encode(clean(value) + (little ? '\x00' : ''))
  const data = new Uint8Array(8 + text.length + (text.length & 1))
  putAscii(data, 0, id)
  new DataView(data.buffer).setUint32(4, text.length, little)
  data.set(text, 8)
  return data
}

export type PcmSpec = {
  rate: number
  channels: number
  frames: number
  bits: 16 | 24 | 32
  /** Ascending WAVE speaker bits. Zero denotes an unspecified layout. */
  channelMask?: number
  title?: string
  artist?: string
  album?: string
  trackNumber?: number
  cues?: WaveCue[]
  sampleLoop?: { start: number; end: number }
  /** Sample count from midnight at output rate. Presence enables BWF. */
  timeReference?: number
  broadcast?: BroadcastFields
}

/** Predict all lengths up front for forward-only writes and RF64 promotion. */
export function waveHeader(spec: PcmSpec) {
  const { rate, channels, frames, bits, timeReference, title, artist } = spec
  validateLayout(rate, channels)
  const stride = (channels * bits) / 8
  const size = stride * frames
  if (size < 1 || !Number.isSafeInteger(size)) throw new Error('Invalid WAV duration.')
  const fields = [
    textChunk('INAM', title, true),
    textChunk('IART', artist, true),
    textChunk('IPRD', spec.album, true),
    textChunk('ITRK', spec.trackNumber?.toString(), true),
  ]
  const infoBytes = fields.reduce((sum, field) => sum + field.length, 0)
  const broadcast = timeReference !== undefined
  const points = waveCueData(spec.cues)
  const loop = spec.sampleLoop
  if (
    loop &&
    (!Number.isSafeInteger(loop.start) ||
      loop.start < 0 ||
      !Number.isSafeInteger(loop.end) ||
      loop.end <= loop.start ||
      loop.end > frames ||
      loop.end > 2 ** 32)
  )
    throw Error('Invalid WAVE loop bounds.')
  const extensible = channels > 2 || spec.channelMask !== undefined
  const mask = spec.channelMask ?? 0
  if (
    !Number.isSafeInteger(mask) ||
    mask < 0 ||
    mask > 0xffffffff ||
    (mask !== 0 && mask.toString(2).replaceAll('0', '').length !== channels)
  )
    throw new Error('The speaker mask must identify one speaker per channel or remain unspecified.')
  const base =
    44 +
    points.length +
    (loop ? 68 : 0) +
    (extensible ? 24 : 0) +
    (broadcast ? 610 : 0) +
    (infoBytes ? 12 + infoBytes : 0) +
    (bits === 32 ? 12 : 0)
  const rf64 = base - 8 + size + (size & 1) > 0xffffffff
  const data = new Uint8Array(base + (rf64 ? 36 : 0))
  const view = new DataView(data.buffer)
  const riffSize = data.length - 8 + size + (size & 1)
  putAscii(data, 0, rf64 ? 'RF64' : 'RIFF')
  view.setUint32(4, rf64 ? 0xffffffff : riffSize, true)
  putAscii(data, 8, 'WAVE')
  let p = 12
  if (rf64) {
    putAscii(data, p, 'ds64')
    view.setUint32(p + 4, 28, true)
    view.setBigUint64(p + 8, BigInt(riffSize), true)
    view.setBigUint64(p + 16, BigInt(size), true)
    view.setBigUint64(p + 24, BigInt(frames), true)
    p += 36
  }
  putAscii(data, p, 'fmt ')
  view.setUint32(p + 4, extensible ? 40 : 16, true)
  view.setUint16(p + 8, extensible ? 0xfffe : bits === 32 ? 3 : 1, true)
  view.setUint16(p + 10, channels, true)
  view.setUint32(p + 12, rate, true)
  view.setUint32(p + 16, stride * rate, true)
  view.setUint16(p + 20, stride, true)
  view.setUint16(p + 22, bits, true)
  if (extensible) {
    view.setUint16(p + 24, 22, true)
    view.setUint16(p + 26, bits, true)
    view.setUint32(p + 28, mask, true)
    view.setUint32(p + 32, bits === 32 ? 3 : 1, true)
    data.set([0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], p + 36)
  }
  p += extensible ? 48 : 24
  if (bits === 32) {
    putAscii(data, p, 'fact')
    view.setUint32(p + 4, 4, true)
    view.setUint32(p + 8, Math.min(frames, 0xffffffff), true)
    p += 12
  }
  if (broadcast) {
    if (!Number.isSafeInteger(timeReference) || timeReference < 0)
      throw new Error('Invalid BWF time reference.')
    putAscii(data, p, 'bext')
    view.setUint32(p + 4, 602, true)
    const fields = spec.broadcast
    validateBroadcast(fields)
    putAscii(data, p + 8, clean(fields?.description || title || 'mixelry', 256))
    putAscii(data, p + 8 + 256, clean(fields?.originator || artist || 'mixelry', 32))
    putAscii(data, p + 8 + 288, clean(fields?.originatorReference ?? '', 32))
    putAscii(data, p + 8 + 320, fields?.originationDate ?? '')
    putAscii(data, p + 8 + 330, fields?.originationTime ?? '')
    view.setBigUint64(p + 8 + 338, BigInt(timeReference), true)
    view.setUint16(p + 8 + 346, 1, true)
    p += 610
  }
  if (infoBytes) {
    putAscii(data, p, 'LIST')
    view.setUint32(p + 4, 4 + infoBytes, true)
    putAscii(data, p + 8, 'INFO')
    p += 12
    for (const field of fields) {
      data.set(field, p)
      p += field.length
    }
  }
  data.set(points, p)
  p += points.length
  if (loop) {
    // One forward, infinite RIFF sample loop. In contrast to our half-open
    // timeline, smpl stores the index of the last sample actually played.
    putAscii(data, p, 'smpl')
    view.setUint32(p + 4, 60, true)
    view.setUint32(p + 16, Math.round(1e9 / rate), true)
    view.setUint32(p + 20, 60, true)
    view.setUint32(p + 36, 1, true)
    view.setUint32(p + 44, 1, true)
    view.setUint32(p + 52, loop.start, true)
    view.setUint32(p + 56, loop.end - 1, true)
    p += 68
  }
  putAscii(data, p, 'data')
  view.setUint32(p + 4, rf64 ? 0xffffffff : size, true)
  return data
}

export function aiffHeader({ rate, channels, frames, bits, title, artist }: PcmSpec) {
  validateLayout(rate, channels)
  if (bits === 32) throw new Error('Choose 16 or 24 bits for AIFF PCM, or WAV for 32-bit float.')
  const size = (frames * channels * bits) / 8
  const name = textChunk('NAME', title, false)
  const author = textChunk('AUTH', artist, false)
  const data = new Uint8Array(54 + name.length + author.length)
  const view = new DataView(data.buffer)
  const formSize = data.length - 8 + size + (size & 1)
  if (formSize > 0xffffffff) throw new Error('AIFF exceeds 4 GiB. Select a shorter range or export WAV/RF64.')
  putAscii(data, 0, 'FORM')
  view.setUint32(4, formSize)
  putAscii(data, 8, 'AIFFCOMM')
  view.setUint32(16, 18)
  view.setUint16(20, channels)
  view.setUint32(22, frames)
  view.setUint16(26, bits)
  const exponent = Math.floor(Math.log2(rate))
  view.setUint16(28, exponent + 16383)
  view.setBigUint64(30, BigInt(rate) << BigInt(63 - exponent))
  data.set(name, 38)
  data.set(author, 38 + name.length)
  putAscii(data, data.length - 16, 'SSND')
  view.setUint32(data.length - 12, 8 + size)
  return data
}

/** Integer samples for 24-bit data are left-aligned in Int32. */
export function packPcm(values: Int16Array | Int32Array | Float32Array, little: boolean) {
  const bits = values instanceof Float32Array ? 32 : values instanceof Int16Array ? 16 : 24
  const bytes = new Uint8Array((values.length * bits) / 8)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (bits === 32) view.setFloat32(i * 4, value, little)
    else if (bits === 16) view.setInt16(i * 2, value, little)
    else if (little) {
      view.setUint16(i * 3, value >> 8, true)
      bytes[i * 3 + 2] = value >> 24
    } else {
      view.setUint16(i * 3, value >> 16)
      bytes[i * 3 + 2] = value >> 8
    }
  }
  return bytes
}

export function recordingWave({ rate, channels }: PCM, job: Job = {}) {
  const frames = channels[0]?.length ?? 0
  if (!frames || channels.some((plane) => plane.length !== frames))
    throw new Error('Incomplete recording channels.')
  const parts: BlobPart[] = [waveHeader({ rate, channels: channels.length, frames, bits: 32 })]
  const block = Math.floor(READ_SIZE / (4 * channels.length))
  for (let i = 0; i < frames; i += block) {
    job.signal?.throwIfAborted()
    const count = Math.min(block, frames - i)
    const view = new DataView(new ArrayBuffer(count * channels.length * 4))
    let p = 0
    for (let j = i; j < i + count; j++) {
      for (const plane of channels) {
        const value = plane[j]
        if (!Number.isFinite(value)) throw new Error('Invalid sample in recording.')
        view.setFloat32(p, value, true)
        p += 4
      }
    }
    parts.push(new Blob([view.buffer]))
    job.progress?.((i + count) / frames)
  }
  return new Blob(parts, { type: 'audio/wav' })
}
