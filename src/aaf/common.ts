import type { Job } from '../model'

export const MiB = 1024 ** 2
export const LIMIT = {
  file: 2 * 1024 ** 3 - 1,
  total: 2 * 1024 ** 3 - 1,
  directory: 16 * MiB,
  mini: 64 * MiB,
  properties: 32 * MiB,
  property: 4 * MiB,
  fragments: 65536,
  depth: 48,
  children: 50000,
  records: 40000,
  slots: 512,
  sources: 512,
  clips: 30000,
  steps: 240000,
  issues: 4096,
  time: 1e12,
} as const
export function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message)
}
export function phase(job: Job, a: number, b: number): Job {
  return { signal: job.signal, progress: (f) => job.progress?.(a + (b - a) * Math.max(0, Math.min(1, f))) }
}
const decoder = new TextDecoder('utf-16le', { fatal: true })
export function utf16(data: Uint8Array) {
  check(!(data.byteLength % 2), 'Incomplete AAF Unicode string.')
  const value = decoder.decode(data).replace(/\0+$/, '')
  check(!value.includes('\0'), 'Invalid AAF text field.')
  return value
}
export function view(data: Uint8Array) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength)
}
export function hex(bytes: Uint8Array) {
  return Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('')
}
export function auid(bytes: Uint8Array) {
  check(bytes.length === 16, 'Invalid AAF object identifier.')
  const d = view(bytes)
  const segment = (n: number, digits: number) => n.toString(16).padStart(digits, '0')
  return [
    segment(d.getUint32(0, true), 8),
    segment(d.getUint16(4, true), 4),
    segment(d.getUint16(6, true), 4),
    hex(bytes.subarray(8, 10)),
    hex(bytes.subarray(10)),
  ].join('-')
}
