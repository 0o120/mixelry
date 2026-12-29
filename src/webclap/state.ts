import type { Controls } from './device'
import { RATE } from '../model'
export const maxFrames = RATE * 120
export const maxEvents = 131072

/** A print contains numeric plug-in settings and provenance only. Loading a
 * project can never instantiate the guest or restore a native state blob. */
export type WebClapPrint = {
  version: 1
  plugin: string
  name: string
  digest: string
  source: string
  params: Controls
  ramp: Controls
  tail: number
}
const allowed = ['version', 'plugin', 'name', 'digest', 'source', 'params', 'ramp', 'tail']
const string = (s: unknown, limit: number) => typeof s === 'string' && s.length > 0 && s.length <= limit
function controls(map: unknown) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false
  const entries = Object.entries(map)
  return (
    entries.length <= 256 &&
    entries.every(
      ([key, v]) =>
        /^(0|[1-9]\d{0,9})$/.test(key) &&
        +key < 0xffffffff &&
        typeof v === 'number' &&
        Number.isFinite(v) &&
        Math.abs(v) <= 1e12,
    )
  )
}
export function validateWebClap(value: WebClapPrint) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.version !== 1 ||
    !string(value.name, 256) ||
    !string(value.plugin, 256) ||
    !string(value.source, 256) ||
    typeof value.digest !== 'string' ||
    !/[a-f0-9]{64}/.test(value.digest) ||
    value.digest.length !== 64 ||
    !Number.isFinite(value.tail) ||
    value.tail < 0 ||
    value.tail > 10 ||
    !controls(value.params) ||
    !controls(value.ramp) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  ) {
    throw Error('Invalid WebCLAP print settings.')
  }
}
