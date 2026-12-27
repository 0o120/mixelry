import type { PCM } from '../model'

export const READ_SIZE = 1024 * 1024
export const RENDER_SIZE = 16384
export const BLOCK_FRAMES = 16384
export const RESIDENT_BYTES = 64 * 1024 * 1024
// An in-memory file occupies a second copy on the live audio thread, and a
// further copy during a bounce. Streaming sources have a separate budget.
export const MAX_PCM_BYTES = 512 * 1024 * 1024

export function validateLayout(rate: number, channels: number) {
  if (!Number.isInteger(rate) || rate < 1000 || rate > 768000)
    throw new Error('Invalid or unsupported sample rate.')
  if (!Number.isInteger(channels) || channels < 1 || channels > 32)
    throw new Error('Audio must have between 1 and 32 channels.')
}

export function checkSize(frames: number, channels: number) {
  if (!Number.isSafeInteger(frames) || frames <= 0) throw new Error('No complete audio frames found.')
  if (frames * channels * 4 > MAX_PCM_BYTES)
    throw new Error(
      'This source exceeds 512 MiB of decoded audio. Split it into shorter files before import.',
    )
}

export function allocate(rate: number, channels: number, frames: number): PCM {
  validateLayout(rate, channels)
  checkSize(frames, channels)
  return { rate, channels: Array.from({ length: channels }, () => new Float32Array(frames)) }
}

export async function readBytes(file: Blob, start: number, size: number) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(size) ||
    start < 0 ||
    size < 0 ||
    start + size > file.size
  )
    throw new Error('Truncated audio data.')
  const bytes = new Uint8Array(await file.slice(start, start + size).arrayBuffer())
  if (bytes.length !== size) throw new Error('Incomplete file read. Try reopening the file.')
  return bytes
}

export function code(data: Uint8Array, offset = 0) {
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3])
}

export function clean(text: string, max = 512) {
  return Array.from(text.slice(0, max))
    .filter((c) => c >= ' ' && c !== '\x7f')
    .join('')
    .trim()
}

export function readText(data: Uint8Array) {
  return clean(new TextDecoder().decode(data.subarray(0, 2048)).split('\x00', 1)[0])
}
