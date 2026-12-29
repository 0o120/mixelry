import { clamp } from '../../domain'
import { Spectrum } from '../fft'

/** Smooth an energy envelope over several neighboring harmonics. Two
 * reflected box passes suppress the individual line spacing. */
function box(input: Float64Array, output: Float64Array, radius: number) {
  const end = input.length - 1
  let sum = input[0]
  for (let i = 1; i <= radius; i++) sum += 2 * input[i]
  const scale = 1 / (2 * radius + 1)
  for (let i = 0; i <= end; i++) {
    output[i] = Math.max(0, sum * scale)
    const ahead = i + radius + 1
    sum += input[ahead > end ? 2 * end - ahead : ahead] - input[Math.abs(i - radius)]
  }
}
function sample(data: Float64Array, bin: number) {
  const a = Math.floor(bin)
  if (a >= data.length - 1) return data[data.length - 1]
  return data[a] + (bin - a) * (data[a + 1] - data[a])
}

/** A spectral envelope adjustment for voiced material. Estimate the input
 * envelope independently of the pitch marks. Apply a bounded correction for
 * the difference between the unshifted and shifted envelopes. A common gain
 * across channels and real, even FFT weights retain stereo phase. */
export function restoreEnvelope(
  planes: Float32Array[],
  reference: Float32Array,
  offset: number,
  rate: number,
  period: number,
  model: (frame: number) => { period: number; ratio: number },
  semitones = 0,
) {
  const envelopeRatio = 2 ** (semitones / 12)
  const length = planes[0].length
  const n = 2 ** Math.ceil(Math.log2(clamp(Math.max(period * 5, rate * 0.025), 512, 16384)))
  const half = n / 2,
    hop = n / 4
  const spec = new Spectrum(n)
  const lookup = reference.subarray(offset, offset + length)
  const energy = new Float64Array(half + 1)
  const smoothed = new Float64Array(half + 1)
  const intermediate = new Float64Array(half + 1)
  const gain = new Float64Array(half + 1)
  const output = planes.map(() => new Float32Array(n))
  for (let position = hop - n; position < length; position += hop) {
    const center = clamp(position + half, 0, length - 1)
    const { period, ratio } = model(center)
    let alter = false
    if (Math.abs(envelopeRatio - ratio) > 0.0003) {
      spec.transform(lookup, position)
      energy.fill(0)
      spec.addPower(energy)
      let peak = 0,
        total = 0
      for (let k = 0; k <= half; k++) {
        total += energy[k]
        if (energy[k] > energy[peak]) peak = k
      }
      let main = 0
      for (let k = Math.max(0, peak - 3); k <= Math.min(half, peak + 3); k++) main += energy[k]
      // A single resolved tone has no independently measurable formant.
      if (total > 1e-12 && main < total * 0.92) {
        const radius = Math.round(clamp(Math.max((0.87 * n) / period, (100 * n) / rate), 3, half / 3))
        box(energy, intermediate, radius)
        box(intermediate, smoothed, radius)
        const floor = (total * 1e-5) / radius
        for (let k = 0; k <= half; k++) {
          gain[k] = clamp(
            Math.sqrt((sample(smoothed, k / envelopeRatio) + floor) / (sample(smoothed, k / ratio) + floor)),
            0.25,
            4,
          )
        }
        let projected = 0
        for (let k = 0; k <= half; k++) projected += energy[k] * sample(gain, k * ratio) ** 2
        const normal = clamp(Math.sqrt(total / Math.max(projected, 1e-20)), 0.55, 1.85)
        for (let k = 0; k <= half; k++) gain[k] = clamp(gain[k] * normal, 0.25, 4)
        alter = true
      }
    }
    for (let c = 0; c < planes.length; c++) {
      const result = output[c],
        source = planes[c]
      if (alter) {
        spec.transform(source, position)
        for (let k = 0; k < n; k++) {
          const factor = gain[k <= half ? k : n - k]
          spec.re[k] *= factor
          spec.im[k] *= factor
        }
        spec.plan.run(spec.re, spec.im, true)
      }
      const from = Math.max(0, -position),
        to = Math.min(n, length - position)
      for (let k = from; k < to; k++) {
        const value = alter ? spec.re[k] : source[position + k] * spec.window[k]
        result[k] += (value * spec.window[k]) / 1.5
      }
      // Retire exactly the oldest hop. The next analysis window starts at
      // position + hop so no new read can see an already filtered sample.
      if (position >= 0) source.set(result.subarray(0, Math.min(hop, length - position)), position)
      result.copyWithin(0, hop)
      result.fill(0, n - hop)
    }
  }
}
