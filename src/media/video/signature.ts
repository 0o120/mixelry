import { code } from '../common'

export function stillType(bytes: Uint8Array) {
  if (bytes.length >= 12) {
    if (code(bytes) === '\x89PNG' && code(bytes, 4) === '\r\n\x1a\n') return 'image/png'
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
    if (code(bytes) === 'RIFF' && code(bytes, 8) === 'WEBP') return 'image/webp'
  }
}

export function pictureCandidate(bytes: Uint8Array) {
  return (
    !!stillType(bytes) ||
    code(bytes) === '\x1aE\xdf\xa3' ||
    ['ftyp', 'mdat', 'moov', 'free', 'wide'].includes(code(bytes, 4))
  )
}
