import { scalar, simd } from './fir-built'
import type { Kernel } from './sample'

export type FirMode = 'simd' | 'wasm' | 'js'
type Abi = {
  memory: WebAssembly.Memory
  coefficients(): number
  a(): number
  b(): number
  l(): number
  r(): number
  process(size: number, first: number, step: number, phases: number, taps: number): void
}

// Compile when this module loads, outside all render callbacks. A host
// without Wasm compilation permission keeps the JS reference path.
function choose() {
  try {
    if (typeof WebAssembly !== 'object') return
    const vector = WebAssembly.validate(simd)
    const module = new WebAssembly.Module(vector ? simd : scalar)
    const mode: FirMode = vector ? 'simd' : 'wasm'
    return { module, mode }
  } catch {
    return
  }
}
const selected = choose()
const cache = new WeakMap<Kernel, PhaseFir>()

/** One scratch area per coefficient bank per rendering thread. It is safe
 * to share because each synchronous strip consumes its output before the
 * next strip can call the same kernel. All accumulator math is Float64. */
export class PhaseFir {
  readonly mode: FirMode
  readonly left: Float64Array
  readonly right: Float64Array
  private readonly a: Float32Array
  private readonly b: Float32Array
  private readonly api: Abi
  private readonly taps: number
  private readonly phases: number
  constructor(kernel: Kernel, module: WebAssembly.Module, mode: FirMode) {
    const api = (this.api = new WebAssembly.Instance(module).exports as unknown as Abi)
    const bytes = api.coefficients() + kernel.values.byteLength
    const extra = Math.ceil((bytes - api.memory.buffer.byteLength) / 65536)
    if (extra > 0) api.memory.grow(extra)
    const buffer = api.memory.buffer
    this.mode = mode
    this.a = new Float32Array(buffer, api.a(), 4864)
    this.b = new Float32Array(buffer, api.b(), 4864)
    this.left = new Float64Array(buffer, api.l(), 1024)
    this.right = new Float64Array(buffer, api.r(), 1024)
    this.taps = kernel.taps
    this.phases = kernel.phases
    new Float32Array(buffer, api.coefficients(), kernel.values.length).set(kernel.values)
    api.process(128, 0, 1, this.phases, this.taps)
  }
  run(left: Float32Array, right: Float32Array, first: number, step: number, size: number): boolean {
    if (size < 8 || size > 1024 || !(step > 0 && step <= 4) || !Number.isFinite(first)) return false
    const integer = Math.floor(first),
      fraction = first - integer
    const phase = fraction * this.phases
    if (Math.abs(phase - Math.round(phase)) >= 1e-4) return false
    const start = integer + 1 - this.taps / 2
    const span = Math.floor(fraction + (size - 1) * step) + this.taps
    if (span > this.a.length) return false
    const a = this.a,
      b = this.b
    if (start >= 0 && start + span <= left.length) {
      for (let i = 0; i < span; i++) {
        a[i] = left[start + i]
        b[i] = right[start + i]
      }
    } else {
      for (let i = 0; i < span; i++) {
        a[i] = left[start + i] ?? 0
        b[i] = right[start + i] ?? 0
      }
    }
    this.api.process(size, fraction, step, this.phases, this.taps)
    return true
  }
}

export function phaseFir(kernel: Kernel, step: number) {
  if (!selected || kernel.taps > 768 || kernel.taps < 2 || kernel.taps & 1 || !(step > 0 && step <= 4)) return
  const grid = step * kernel.phases
  if (Math.abs(Math.round(grid) - grid) > 1e-10) return
  const existing = cache.get(kernel)
  if (existing) return existing
  try {
    const prepared = new PhaseFir(kernel, selected.module, selected.mode)
    cache.set(kernel, prepared)
    return prepared
  } catch {
    return
  }
}
