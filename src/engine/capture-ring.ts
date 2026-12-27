import { CHUNK, MAX_INPUT_CHANNELS } from './protocol'

const CAPACITY = 16
const HEADER = 128
const WRITE = 0
const READ = 16

/** Single producer, single consumer. One publication per capture packet.
 * Atomics only guard counters. Audio is written before publishing a slot
 * and is copied out before returning ownership. Neither participant waits. */
export class CaptureRing {
  readonly memory: SharedArrayBuffer
  private readonly positions: Uint32Array
  private readonly slots: Float32Array[][]
  constructor(channels: number, memory?: SharedArrayBuffer) {
    if (!Number.isSafeInteger(channels) || channels < 1 || channels > MAX_INPUT_CHANNELS) {
      throw new RangeError('Invalid capture channel count.')
    }
    const length = HEADER + CAPACITY * channels * CHUNK * 4
    this.memory = memory ?? new SharedArrayBuffer(length)
    if (this.memory.byteLength !== length) throw new RangeError('Invalid capture queue.')
    this.positions = new Uint32Array(this.memory, 0, HEADER / 4)
    this.slots = Array.from({ length: CAPACITY }, (_, i) =>
      Array.from(
        { length: channels },
        (_, c) => new Float32Array(this.memory, HEADER + CHUNK * (i * channels + c) * 4, CHUNK),
      ),
    )
  }
  get free() {
    const p = this.positions
    return CAPACITY - ((Atomics.load(p, WRITE) - Atomics.load(p, READ)) >>> 0)
  }
  writable() {
    return this.free > 0 ? this.slots[Atomics.load(this.positions, WRITE) & (CAPACITY - 1)] : undefined
  }
  publish() {
    Atomics.add(this.positions, WRITE, 1)
  }
  read(index: number, length: number) {
    const expected = Atomics.load(this.positions, READ)
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      !Number.isSafeInteger(length) ||
      index >>> 0 !== expected ||
      this.free === CAPACITY ||
      length < 1 ||
      length > CHUNK
    )
      throw new Error('Discontinuous shared capture queue.')
    const copy = this.slots[expected & (CAPACITY - 1)].map((channel) => channel.slice(0, length))
    Atomics.store(this.positions, READ, expected + 1)
    return copy
  }
}

export function sharedCapture(channels: number) {
  if (
    !globalThis.crossOriginIsolated ||
    typeof SharedArrayBuffer !== 'function' ||
    typeof Atomics !== 'object' ||
    !channels
  )
    return
  try {
    if (!Atomics.isLockFree(4)) return
    return new CaptureRing(channels)
  } catch {
    return
  }
}
