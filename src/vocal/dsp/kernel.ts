import { vocalBytes } from './kernel-built'

type Plane = Float32Array | Float64Array
type Api = {
  memory: WebAssembly.Memory
  init(rate: number): void
  left(): number
  right(): number
  hz(): number
  cents(): number
  confidence(): number
  state(): number
  stateSize(): number
  process(
    n: number,
    mask: number,
    amount: number,
    speed: number,
    vibrato: number,
    formant: number,
    protect: number,
    low: number,
    high: number,
    wet: number,
  ): void
}
function prepare() {
  try {
    return new WebAssembly.Module(vocalBytes)
  } catch {
    return undefined
  }
}
// Compile once per realm before any process call. The worklet performs
// only synchronous calls into its preallocated private state.
const module = prepare()
export const vocalReady = !!module
export function vocalLatency(rate: number) {
  return Number.isInteger(rate) && rate >= 32000 && rate <= 96000 ? Math.ceil((rate * 16) / 1000) : 0
}
export class VocalKernel {
  readonly latency: number
  private readonly api?: Api
  private readonly a: Float64Array
  private readonly b: Float64Array
  private readonly state?: Uint8Array
  private cursor = 0
  constructor(private readonly rate: number) {
    this.latency = vocalLatency(rate)
    if (module && this.latency) {
      const api = new WebAssembly.Instance(module).exports as unknown as Api
      const memory = api.memory.buffer
      this.api = api
      this.a = new Float64Array(memory, api.left(), 1024)
      this.b = new Float64Array(memory, api.right(), 1024)
      this.state = new Uint8Array(memory, api.state(), api.stateSize())
      api.init(rate)
    } else {
      this.a = new Float64Array(this.latency)
      this.b = new Float64Array(this.latency)
    }
  }
  get hz() {
    return this.api?.hz() ?? 0
  }
  get cents() {
    return this.api?.cents() ?? 0
  }
  get confidence() {
    return this.api?.confidence() ?? 0
  }
  get available() {
    return !!this.api
  }
  reset() {
    if (this.api) this.api.init(this.rate)
    else {
      this.a.fill(0)
      this.b.fill(0)
      this.cursor = 0
    }
  }
  inherit(previous: VocalKernel) {
    if (previous === this) return
    if (previous.rate !== this.rate || !!this.api !== !!previous.api) return this.reset()
    if (this.state && previous.state) this.state.set(previous.state)
    else {
      this.a.set(previous.a)
      this.b.set(previous.b)
      this.cursor = previous.cursor
    }
  }
  process(
    left: Plane,
    right: Plane,
    count: number,
    mask: number,
    amount: number,
    speed: number,
    vibrato: number,
    formant: number,
    protect: number,
    low: number,
    high: number,
    wet: number,
  ): void {
    const length = Math.min(count | 0, left.length, right.length)
    const a = this.a,
      b = this.b,
      api = this.api
    if (!api) {
      // Match the host's compensated bypass even when a realm disallows
      // WASM. Unsupported sample rates instead have zero advertised delay.
      let pos = this.cursor
      for (let i = 0; i < length; i++) {
        const x = Math.abs(left[i]) <= 3.4028234663852886e38 ? left[i] : 0,
          y = Math.abs(right[i]) <= 3.4028234663852886e38 ? right[i] : 0
        if (this.latency) {
          left[i] = a[pos]
          right[i] = b[pos]
          a[pos] = x
          b[pos] = y
          if (++pos === this.latency) pos = 0
        } else {
          left[i] = x
          right[i] = y
        }
      }
      this.cursor = pos
      return
    }
    for (let at = 0; at < length; at += 1024) {
      const n = Math.min(1024, length - at)
      for (let i = 0; i < n; i++) {
        a[i] = left[at + i]
        b[i] = right[at + i]
      }
      api.process(n, mask, amount, speed, vibrato, formant, protect, low, high, wet)
      for (let i = 0; i < n; i++) {
        left[at + i] = a[i]
        right[at + i] = b[i]
      }
    }
  }
}
