import { cleanName } from '../domain'
import { code, readBytes } from '../media/common'
import { waveHeader } from '../media/pcm'
import { check, LIMIT } from './common'
import { kind, type RecordNode } from './objects'
import type { AafMedia } from './types'

/** A locator is only a basename hint. Never expose or resolve its host, path,
 * query, credentials or fragment. Recheck separators after percent decoding. */
export function leaf(value: string) {
  const last = (text: string) => text.replaceAll('\\', '/').split('/').at(-1)?.trim() ?? ''
  const path = value.split(/[?#]/, 1)[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '')
  let name = last(path)
  try {
    name = last(decodeURIComponent(name))
  } catch {
    return ''
  }
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name.includes(':') ||
    name.includes('@') ||
    /[?#]/.test(name) ||
    name.length > 255 ||
    [...name].some((c) => c.charCodeAt(0) < 32)
  )
    return ''
  return name
}
function positive(node: RecordNode, key: number, max: number) {
  if (!node.has(key)) return
  const n = node.int(key)
  check(n > 0 && n <= max, 'Invalid audio descriptor.')
  return n
}

export function pcmWave(raw: Blob, rate: number, channels: number, bits: number) {
  check([16, 24, 32].includes(bits), 'Embedded PCM must use 16, 24 or 32 bit integers.')
  const size = (channels * bits) / 8,
    frames = raw.size / size
  check(
    raw.size > 0 && raw.size <= LIMIT.file && Number.isSafeInteger(frames),
    'Incomplete interleaved AAF audio.',
  )
  const header = waveHeader({ rate, channels, bits: bits as 16 | 24 | 32, frames })
  if (bits === 32) {
    // General studio 32-bit output uses IEEE float. AAF PCM integer essence
    // instead needs PCM format 1, including the extensible subformat GUID.
    const data = new DataView(header.buffer)
    if (channels > 2) data.setUint32(44, 1, true)
    else data.setUint16(20, 1, true)
  }
  return new Blob([header, raw, ...(raw.size % 2 ? [new Uint8Array(1)] : [])], { type: 'audio/wav' })
}

export async function mediaFor(
  key: string,
  mob: RecordNode,
  descriptor: RecordNode,
  essence: RecordNode | undefined,
  fallback: string,
  warn: (text: string) => void,
): Promise<AafMedia> {
  const locators = await descriptor.many(0x2f01)
  let hint = ''
  for (const link of locators) {
    const name =
      link.type === kind.network
        ? leaf(link.text(0x4001))
        : link.type === kind.text
          ? leaf(link.text(0x4101))
          : ''
    if (name && !hint) hint = name
  }
  const label = leaf(mob.text(0x4402)).replace(/[.]phys$/i, '') || fallback
  const name = hint || cleanName(label)
  const item: AafMedia = { key, name }
  if (hint || /\.(?:wav|wave|aiff|aif|aifc|bwf)$/i.test(label)) item.hint = hint || label
  const descRate = descriptor.has(0x3001) ? descriptor.rate(0x3001) : undefined
  const samples = descriptor.has(0x3d03) ? descriptor.rate(0x3d03) : descRate
  if (samples && samples >= 1000) {
    check(Number.isInteger(samples), 'A non-integral AAF audio sampling rate is unsupported.')
    item.rate = samples
  }
  const declared = positive(descriptor, 0x3002, LIMIT.time)
  if (declared && item.rate && descRate && descRate === item.rate) item.frames = declared
  item.channels = positive(descriptor, 0x3d07, 32)
  item.bits = positive(descriptor, 0x3d01, 64)
  const stride = positive(descriptor, 0x3d0a, 256)
  if (!essence) return item
  const raw = essence.file(0x2702)
  check(raw.size > 0, 'Empty embedded AAF media.')
  if (descriptor.type === kind.pcm) {
    check(
      item.rate && item.channels && item.bits && stride && stride * 8 === item.channels * item.bits,
      'Incomplete PCM descriptor or block alignment.',
    )
    const compression = descriptor.uid(0x3d06)
    if (compression && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(compression)) {
      warn('Encoded PCM descriptor is outside the supported subset. Relink a matching uncompressed WAV.')
      return item
    }
    if (item.frames)
      check(item.frames * stride === raw.size, 'Embedded AAF PCM length does not match its descriptor.')
    item.frames = raw.size / stride
    item.embedded = pcmWave(raw, item.rate, item.channels, item.bits)
  } else {
    const bytes = await readBytes(raw, 0, 12)
    if (
      (['RIFF', 'RF64', 'BW64', 'RIFX'].includes(code(bytes)) && code(bytes, 8) === 'WAVE') ||
      (code(bytes) === 'FORM' && ['AIFF', 'AIFC'].includes(code(bytes, 8)))
    )
      item.embedded = raw
    else warn('This embedded container is unsupported. Link an equivalent untrimmed WAV or AIFF.')
  }
  return item
}
