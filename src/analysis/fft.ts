/** Reusable radix-2 plan for real spectra, linear cross correlation and
 * weighted overlap/add repair. Every transform runs in a worker or test. */
export class Transform {
  private readonly reorder: Uint32Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  constructor(readonly size: number) {
    if (!Number.isSafeInteger(size) || size < 2 || size > 2 ** 21 || size & (size - 1))
      throw Error('FFT size must be a supported power of two.')
    this.reorder = new Uint32Array(size)
    this.cos = new Float64Array(size / 2)
    this.sin = new Float64Array(size / 2)
    for (let i = 1; i < size; i++) this.reorder[i] = (this.reorder[i >> 1] >>> 1) | (i & 1 ? size / 2 : 0)
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / size)
      this.sin[i] = Math.sin((-2 * Math.PI * i) / size)
    }
  }
  run(r: Float64Array, q: Float64Array, inverse = false) {
    const n = this.size
    for (let i = 0; i < n; i++) {
      const j = this.reorder[i]
      if (j <= i) continue
      const x = r[i],
        y = q[i]
      r[i] = r[j]
      q[i] = q[j]
      r[j] = x
      q[j] = y
    }
    for (let w = 2; w <= n; w *= 2) {
      const m = w / 2,
        step = n / w
      for (let base = 0; base < n; base += w)
        for (let i = base, k = 0; i < base + m; i++, k += step) {
          const j = i + m,
            c = this.cos[k],
            s = inverse ? -this.sin[k] : this.sin[k]
          const re = c * r[j] - s * q[j],
            im = s * r[j] + c * q[j]
          r[j] = r[i] - re
          q[j] = q[i] - im
          r[i] += re
          q[i] += im
        }
    }
    if (inverse)
      for (let i = 0; i < n; i++) {
        r[i] /= n
        q[i] /= n
      }
  }
}
export type WindowType = 'Hann' | 'Blackman' | 'Hamming' | 'Rectangular'
export function weights(n: number, window: WindowType) {
  return Float64Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n
    return window === 'Hann'
      ? 0.5 - 0.5 * Math.cos(a)
      : window === 'Blackman'
        ? 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(a * 2)
        : window === 'Hamming'
          ? 0.54 - 0.46 * Math.cos(a)
          : 1
  })
}
export class Spectrum {
  readonly plan: Transform
  readonly re: Float64Array
  readonly im: Float64Array
  readonly window: Float64Array
  readonly correction: number
  constructor(
    readonly size: number,
    window: WindowType = 'Hann',
  ) {
    this.plan = new Transform(size)
    this.re = new Float64Array(size)
    this.im = new Float64Array(size)
    this.window = weights(size, window)
    this.correction = 1 / this.window.reduce((s, x) => s + x, 0)
  }
  transform(samples: Float32Array, start: number) {
    for (let j = 0; j < this.size; j++) this.re[j] = (samples[start + j] ?? 0) * this.window[j]
    this.im.fill(0)
    this.plan.run(this.re, this.im)
  }
  addPower(power: Float64Array, weight = 1) {
    for (let j = 0; j <= this.size / 2; j++) {
      const k = j === 0 || j === this.size / 2 ? this.correction : 2 * this.correction
      power[j] += (this.re[j] ** 2 + this.im[j] ** 2) * k * k * weight
    }
  }
}
export function normalizedCorrelations(a: Float32Array, b: Float32Array) {
  const n = a.length,
    m = b.length
  if (n > m || !n) throw Error('Invalid correlation window.')
  const size = 2 ** Math.ceil(Math.log2(n + m))
  const fft = new Transform(size)
  const r = new Float64Array(size),
    i = new Float64Array(size)
  const s = new Float64Array(size),
    t = new Float64Array(size)
  let sum = 0
  for (const v of a) sum += v
  const avg = sum / n
  let energy = 0
  for (let k = 0; k < n; k++) {
    r[k] = a[k] - avg
    energy += r[k] ** 2
  }
  const scores = new Float32Array(m - n + 1)
  if (energy < 1e-12 * n) return scores
  s.set(b)
  fft.run(r, i)
  fft.run(s, t)
  for (let k = 0; k < size; k++) {
    const re = r[k] * s[k] + i[k] * t[k]
    i[k] = r[k] * t[k] - i[k] * s[k]
    r[k] = re
  }
  fft.run(r, i, true)
  let total = 0,
    squared = 0
  for (let k = 0; k < n; k++) {
    total += b[k]
    squared += b[k] ** 2
  }
  for (let k = 0; k <= m - n; k++) {
    const power = squared - total ** 2 / n
    if (power > 1e-12 * n) scores[k] = Math.max(-1, Math.min(1, r[k] / Math.sqrt(power * energy)))
    if (k + n < m) {
      total += b[k + n] - b[k]
      squared += b[k + n] ** 2 - b[k] ** 2
    }
  }
  return scores
}
