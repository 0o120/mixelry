import { code, readBytes } from './common'

/** LAME writes encoder delay and trailing padding as two packed 12-bit
 * fields. MP3's 529 additional decoder priming samples transfer from the end
 * to the beginning at playback and cancel when computing the total length. */
export function gaplessInfo(data: Uint8Array) {
  if (data.length < 64 || data[0] !== 255 || (data[1] & 0xe6) !== 0xe2) return
  const mpeg1 = (data[1] & 24) === 24
  const mono = (data[3] & 192) === 192
  const xing = 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17)
  const id = code(data, xing)
  if (id !== 'Info' && id !== 'Xing') return
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const flags = view.getUint32(xing + 4)
  if (!(flags & 1)) return
  const frames = view.getUint32(xing + 8)
  const tag = xing + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0)
  if (tag + 36 > data.length || !['LAME', 'Lavf', 'Lavc'].includes(code(data, tag))) return
  const delay = (data[tag + 21] << 4) | (data[tag + 22] >>> 4)
  const padding = ((data[tag + 22] & 15) << 8) | data[tag + 23]
  const samples = frames * (mpeg1 ? 1152 : 576)
  return { tag, delay, padding, samples, audible: samples - delay - padding, vbr: id === 'Xing' }
}

export async function readGapless(file: Blob) {
  let offset = 0
  for (let i = 0; i < 32 && offset + 10 < file.size; i++) {
    const data = await readBytes(file, offset, Math.min(file.size - offset, 512))
    if (data[0] !== 73 || data[1] !== 68 || data[2] !== 51) return gaplessInfo(data)
    let length = 0
    for (let j = 6; j < 10; j++) {
      if (data[j] > 127) throw new Error('Invalid MP3 ID3 tag size.')
      length = length * 128 + data[j]
    }
    offset += 10 + length + (data[3] === 4 && data[5] & 16 ? 10 : 0)
  }
}

/** The muxer knows the start delay but cannot infer the final partial input
 * block. Fill the end-padding field using the actual submitted sample count. */
export function finishXing(bytes: Uint8Array, frames: number) {
  const data = bytes.slice()
  const info = gaplessInfo(data)
  if (!info) throw new Error('MP3 encoder returned an invalid gapless header.')
  const { tag, delay, samples } = info
  const padding = samples - frames - delay
  if (padding < 529 || padding > 4095) throw new Error('MP3 padding is outside the LAME range.')
  data[tag + 22] = ((delay & 15) << 4) | (padding >>> 8)
  data[tag + 23] = padding & 255
  let crc = 0
  for (let i = 0; i < tag + 34; i++) {
    crc ^= data[i]
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0)
  }
  new DataView(data.buffer).setUint16(tag + 34, crc)
  return data
}
