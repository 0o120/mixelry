import { code, readBytes } from './common'

const table = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let value = i << 24
  for (let j = 0; j < 8; j++) value = (value << 1) ^ (value & 0x80000000 ? 0x04c11db7 : 0)
  table[i] = value
}

function crc(page: Uint8Array) {
  let value = 0
  for (let i = 0; i < page.length; i++) {
    const byte = i >= 22 && i < 26 ? 0 : page[i]
    value = (value << 8) ^ table[(value >>> 24) ^ byte]
  }
  return value >>> 0
}

/** Vorbis's first audio packet primes overlap-add and emits no PCM. If
 * all packets share one EOS page, some independent readers count that
 * priming block as audible. Give it its own granule-zero page, preserving
 * all compressed packet bytes and the original end sample position. */
export class VorbisPages {
  private packets = 0
  push(data: Uint8Array): Uint8Array<ArrayBuffer> {
    for (let i = 0; i < data.length;) {
      if (i + 27 > data.length || code(data, i) !== 'OggS') throw new Error('Incomplete Ogg encoder page.')
      const count = data[i + 26],
        start = i + 27 + count
      if (start > data.length) throw new Error('Truncated Ogg segment table.')
      let end = start,
        packetEnd = 0,
        first = 0
      const before = this.packets
      for (let j = 0; j < count; j++) {
        const length = data[i + 27 + j]
        end += length
        if (length !== 255) {
          if (!first) {
            first = j + 1
            packetEnd = end
          }
          this.packets++
        }
      }
      if (end > data.length) throw new Error('Truncated Ogg encoder payload.')
      if (before === 3 && data[i + 5] === 4 && first && first < count && end === data.length) {
        const output = new Uint8Array(data.length + 27)
        output.set(data.subarray(0, i))
        const split = i + 27 + first + packetEnd - start
        const a = output.subarray(i, split),
          b = output.subarray(split)
        a.set(data.subarray(i, i + 27 + first))
        a.set(data.subarray(start, packetEnd), 27 + first)
        a[5] = 0
        a[26] = first
        const av = new DataView(a.buffer, a.byteOffset, a.byteLength)
        av.setBigUint64(6, 0n, true)
        av.setUint32(22, crc(a), true)
        b.set(data.subarray(i, i + 27))
        b.set(data.subarray(i + 27 + first, start), 27)
        b.set(data.subarray(packetEnd), 27 + count - first)
        b[26] = count - first
        const bv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        bv.setUint32(18, av.getUint32(18, true) + 1, true)
        bv.setUint32(22, crc(b), true)
        return output
      }
      i = end
    }
    return data.slice()
  }
}

function preSkip(first: Uint8Array) {
  const p = 27 + first[26]
  if (first.length < p + 19 || code(first, p) !== 'Opus' || code(first, p + 4) !== 'Head') return
  return new DataView(first.buffer, first.byteOffset, first.length).getUint16(p + 10, true)
}

// RFC 7845 end trimming is signalled by the final granule position. The
// codec's pre-skip belongs to this field, not to the audible duration.
export class OggTiming {
  private skip?: number
  private frames: number
  final?: { bytes: Uint8Array<ArrayBuffer>; pos: number }
  constructor(frames: number) {
    this.frames = frames
  }
  page = (bytes: Uint8Array, pos: number) => {
    if (bytes[5] & 2) this.skip = preSkip(bytes)
    if (!(bytes[5] & 4)) return
    if (this.skip === undefined) throw new Error('Invalid Ogg Opus identification header.')
    const page = bytes.slice()
    const view = new DataView(page.buffer)
    const end = BigInt(this.frames + this.skip)
    if (view.getBigUint64(6, true) < end) throw new Error('Opus encoder produced too few samples.')
    view.setBigUint64(6, end, true)
    view.setUint32(22, crc(page), true)
    this.final = { bytes: page, pos }
  }
}

export async function oggFrames(file: Blob) {
  const first = await readBytes(file, 0, Math.min(file.size, 4096))
  if (code(first) !== 'OggS' || first.length < 28) return
  const offset = 27 + first[26]
  const skip = first[offset] === 1 && code(first, offset + 1) === 'vorb' ? 0 : preSkip(first)
  if (skip === undefined) return
  const serial = new DataView(first.buffer).getUint32(14, true)
  const size = Math.min(file.size, 65307)
  const tail = await readBytes(file, file.size - size, size)
  const view = new DataView(tail.buffer)
  for (let i = size - 27; i >= 0; i--) {
    if (
      tail[i] !== 79 ||
      code(tail, i) !== 'OggS' ||
      !(tail[i + 5] & 4) ||
      view.getUint32(i + 14, true) !== serial
    )
      continue
    const count = tail[i + 26]
    if (i + 27 + count > size) continue
    let end = i + 27 + count
    for (let j = 0; j < count; j++) end += tail[i + 27 + j]
    if (end !== size) continue
    if (view.getUint32(i + 22, true) !== crc(tail.subarray(i)))
      throw new Error('Invalid final Ogg page checksum.')
    const result = Number(view.getBigUint64(i + 6, true)) - skip
    if (result > 0 && Number.isSafeInteger(result)) return result
  }
}
