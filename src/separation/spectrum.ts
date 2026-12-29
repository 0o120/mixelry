import { BINS, ELEMENTS, FFT_SIZE, HOP, WINDOWS, type Predictions, type FourPredictions } from './model'

/** Fixed 4096-point complex FFT. Tables and work buffers live only in the
 * estimator's worker, independent of the real-time engine. */
export class Transform {
  readonly real = new Float64Array(FFT_SIZE)
  readonly imag = new Float64Array(FFT_SIZE)
  private readonly reversed = new Uint16Array(FFT_SIZE)
  private readonly cos = new Float64Array(FFT_SIZE / 2)
  private readonly sin = new Float64Array(FFT_SIZE / 2)

  constructor() {
    for (let i = 0; i < FFT_SIZE; i++)
      this.reversed[i] = (this.reversed[i >> 1] >> 1) | (((i & 1) * FFT_SIZE) / 2)
    for (let i = 0; i < this.cos.length; i++) {
      const phase = (i * 2 * Math.PI) / FFT_SIZE
      this.cos[i] = Math.cos(phase)
      this.sin[i] = Math.sin(phase)
    }
  }

  run(inverse: boolean) {
    const { real, imag, reversed, sin, cos } = this
    for (let i = 0; i < FFT_SIZE; i++) {
      const j = reversed[i]
      if (i < j) {
        const r = real[i],
          q = imag[i]
        real[i] = real[j]
        real[j] = r
        imag[i] = imag[j]
        imag[j] = q
      }
    }
    for (let half = 1; half < FFT_SIZE; half *= 2) {
      const size = half * 2,
        step = FFT_SIZE / size
      for (let base = 0; base < FFT_SIZE; base += size) {
        for (let j = 0; j < half; j++) {
          const a = base + j,
            b = a + half
          const c = cos[j * step],
            s = inverse ? sin[j * step] : -sin[j * step]
          const r = c * real[b] - s * imag[b],
            q = c * imag[b] + s * real[b]
          real[b] = real[a] - r
          imag[b] = imag[a] - q
          real[a] += r
          imag[a] += q
        }
      }
    }
    if (inverse)
      for (let i = 0; i < FFT_SIZE; i++) {
        real[i] /= FFT_SIZE
        imag[i] /= FFT_SIZE
      }
  }
}

function index(channel: number, frame: number) {
  return (WINDOWS * channel + frame) * BINS
}

/** Spleeter's pair predicts magnitudes for bins 0..1023 only. Retain phase
 * from both original channels. Higher bins remain in the residual track. */
export class SpectralBlock {
  private readonly fft = new Transform()
  private readonly window = Float64Array.from(
    { length: FFT_SIZE },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE),
  )
  private readonly width: number
  private readonly real: Float32Array
  private readonly imag: Float32Array
  private readonly magnitude = new Float32Array(ELEMENTS)

  constructor(fullBand = false) {
    this.width = fullBand ? FFT_SIZE / 2 + 1 : BINS
    this.real = new Float32Array(this.width * WINDOWS * 2)
    this.imag = new Float32Array(this.real.length)
  }

  analyze(input: Float32Array[], count: number) {
    const { real, imag } = this.fft
    this.magnitude.fill(0)
    for (let channel = 0; channel < 2; channel++) {
      const plane = input[channel] ?? input[0]
      for (let frame = 0; frame < count; frame++) {
        const start = frame * HOP,
          dest = index(channel, frame)
        imag.fill(0)
        for (let n = 0; n < FFT_SIZE; n++) real[n] = plane[start + n] * this.window[n]
        this.fft.run(false)
        const storage = (WINDOWS * channel + frame) * this.width
        for (let bin = 0; bin < this.width; bin++) {
          const r = real[bin],
            q = imag[bin]
          this.real[storage + bin] = r
          this.imag[storage + bin] = q
          if (bin < BINS) this.magnitude[dest + bin] = Math.sqrt(r * r + q * q)
        }
      }
    }
    for (let i = 0; i < this.magnitude.length; i++) {
      if (!Number.isFinite(this.magnitude[i])) throw new Error('The source contains invalid levels.')
    }
    return this.magnitude
  }

  synthesize({ vocals, accompaniment }: Predictions, count: number) {
    if (this.width !== BINS || vocals.length !== ELEMENTS || accompaniment.length !== ELEMENTS)
      throw new Error('Unexpected model output length.')
    const { real, imag } = this.fft
    const length = (count - 1) * HOP + FFT_SIZE
    const out = [new Float32Array(length), new Float32Array(length)]
    for (let channel = 0; channel < 2; channel++) {
      const plane = out[channel]
      for (let frame = 0; frame < count; frame++) {
        const source = index(channel, frame)
        real.fill(0)
        imag.fill(0)
        for (let bin = 0; bin < BINS; bin++) {
          const i = source + bin
          const a = vocals[i] * vocals[i],
            b = accompaniment[i] * accompaniment[i]
          const mask = (a + 5e-11) / (a + b + 1e-10)
          if (!Number.isFinite(mask)) throw new Error('Invalid model prediction.')
          real[bin] = this.real[i] * mask
          imag[bin] = this.imag[i] * mask
          if (bin > 0) {
            real[FFT_SIZE - bin] = real[bin]
            imag[FFT_SIZE - bin] = -imag[bin]
          }
        }
        this.fft.run(true)
        // Four periodic Hann windows, 75% overlap. Their squared sum is 1.5.
        for (let n = 0; n < FFT_SIZE; n++) plane[frame * HOP + n] += (real[n] * this.window[n]) / 1.5
      }
    }
    return out
  }

  /** Four graph magnitudes share a denominator. Above the learned bins
   * extend each mask by its mean for this channel and frame. The fourth
   * output is the native-rate residual after overlap and resampling. */
  synthesizeFour(prediction: FourPredictions, count: number) {
    const graphs = [prediction.vocals, prediction.drums, prediction.bass, prediction.other]
    if (this.width !== FFT_SIZE / 2 + 1 || graphs.some((v) => v.length !== ELEMENTS))
      throw Error('Unexpected four-part model output length.')
    const length = (count - 1) * HOP + FFT_SIZE
    const output = Array.from({ length: 3 }, () => [new Float32Array(length), new Float32Array(length)])
    const denominator = new Float64Array(BINS)
    const { real, imag } = this.fft
    for (let channel = 0; channel < 2; channel++) {
      for (let frame = 0; frame < count; frame++) {
        const offset = index(channel, frame)
        const storage = (WINDOWS * channel + frame) * this.width
        denominator.fill(1e-10)
        for (const graph of graphs) {
          for (let k = 0; k < BINS; k++) {
            const value = graph[offset + k]
            if (!Number.isFinite(value)) throw Error('Invalid four-part model prediction.')
            denominator[k] += value * value
          }
        }
        for (let role = 0; role < output.length; role++) {
          const graph = graphs[role]
          let sum = 0
          for (let k = 0; k < this.width; k++) {
            const mask = k < BINS ? (graph[offset + k] ** 2 + 2.5e-11) / denominator[k] : sum / BINS
            if (k < BINS) sum += mask
            real[k] = this.real[storage + k] * mask
            imag[k] = this.imag[storage + k] * mask
            if (k > 0 && k < FFT_SIZE / 2) {
              real[FFT_SIZE - k] = real[k]
              imag[FFT_SIZE - k] = -imag[k]
            }
          }
          this.fft.run(true)
          const plane = output[role][channel]
          for (let i = 0; i < FFT_SIZE; i++) plane[frame * HOP + i] += (real[i] * this.window[i]) / 1.5
        }
      }
    }
    return output
  }
}
