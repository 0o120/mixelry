import { clamp } from '../../domain'
import { restoreEnvelope } from './formants'

/** Pitch-synchronous overlap-add for voiced material. Both channels share
 * analysis and synthesis marks, sub-sample offsets and window normalization. */
export type Period = { frame: number; period: number; semitones: number }

function at(points: Period[], frame: number) {
  let lo = 0,
    hi = points.length - 1
  while (hi - lo > 1) {
    const k = (lo + hi) >>> 1
    if (points[k].frame <= frame) lo = k
    else hi = k
  }
  const a = points[lo],
    b = points[hi]
  const r = clamp((frame - a.frame) / (b.frame - a.frame || 1), 0, 1)
  const period = a.period + r * (b.period - a.period)
  const shift = a.semitones + r * (b.semitones - a.semitones)
  const ratio = 2 ** (shift / 12)
  return { period, output: period / ratio, ratio }
}

function similarity(input: Float32Array, time: number, lag: number, span: number, step: number) {
  let a = 0,
    b = 0,
    ab = 0
  for (let i = time - span; i <= time + span; i += step) {
    const x = input[i],
      y = input[i + lag]
    a += x * x
    b += y * y
    ab += x * y
  }
  return a * b > 1e-20 ? ab / Math.sqrt(a * b) : 0
}

function periodAt(input: Float32Array, center: number, expected: number, start: number, end: number) {
  const a = Math.round(center),
    r = Math.round(expected * 0.45)
  if (a - r < start || a + r + expected * 1.16 + 2 >= end) return expected
  const step = Math.max(1, Math.floor(expected / 56))
  const spacing = Math.max(1, Math.round(expected / 70))
  let best = -Infinity,
    pos = Math.round(expected)
  const from = Math.max(3, Math.round(expected * 0.9)),
    to = Math.round(expected * 1.1)
  for (let lag = from; lag <= to; lag += spacing) {
    const strength = similarity(input, a, lag, r, step)
    if (strength > best) {
      best = strength
      pos = lag
    }
  }
  if (best < 0.7) return expected
  const left = Math.max(from, pos - spacing),
    right = Math.min(to, pos + spacing)
  for (let lag = left; lag <= right; lag++) {
    const strength = similarity(input, a, lag, r, step)
    if (strength > best) {
      best = strength
      pos = lag
    }
  }
  const before = similarity(input, a, pos - 1, r, step)
  const after = similarity(input, a, pos + 1, r, step)
  const curvature = before - 2 * best + after
  const bias = curvature < 0 ? clamp((0.5 * (before - after)) / curvature, -0.5, 0.5) : 0
  const refined = pos + bias
  // At sub-cent error, trust the longer YIN window. Repeatedly accumulating
  // the tiny parabolic bias of a short correlation lobe can detune a hold.
  return Math.abs(refined - expected) < expected * 0.0005 ? expected : refined
}

const width = 48,
  phases = 2048
const interpolation = new Map<number, Float32Array>()
function filters(speed: number) {
  const limit = 1 / (Math.ceil(Math.max(1, speed) * 32) / 32)
  const cached = interpolation.get(limit)
  if (cached) return cached
  const result = new Float32Array((phases + 1) * width)
  const cutoff = limit < 1 ? Math.max(0.125, limit - 0.047) : 1
  for (let i = 0; i <= phases; i++) {
    let sum = 0
    const offset = i * width
    for (let j = 0; j < width; j++) {
      const x = Math.PI * (j + 1 - width / 2 - i / phases)
      const sinc = x === 0 ? cutoff : Math.sin(x * cutoff) / x
      const window = 0.42 + 0.5 * Math.cos((2 * x) / width) + 0.08 * Math.cos((4 * x) / width)
      result[offset + j] = sinc * window
      sum += result[offset + j]
    }
    for (let j = 0; j < width; j++) result[offset + j] /= sum
  }
  if (interpolation.size >= 8) interpolation.delete(interpolation.keys().next().value!)
  interpolation.set(limit, result)
  return result
}

export function overlapAdd(
  sources: Float32Array[],
  channel: number,
  start: number,
  end: number,
  points: Period[],
  rate: number,
  formants: boolean,
  formantShift = 0,
) {
  const reference = sources[channel] ?? sources[0]
  if (formantShift && points.every((p) => p.semitones === 0)) {
    const output = sources.map((c) => c.slice(start, end))
    const longest = points.reduce((n, p) => Math.max(n, p.period), 0)
    restoreEnvelope(
      output,
      reference,
      start,
      rate,
      longest,
      (frame) => at(points, frame + start),
      formantShift,
    )
    return output
  }
  const marks: number[] = []
  const initial = at(points, start)
  const radius = Math.round(initial.period)
  let anchor = start
  for (let i = start + 1; i < Math.min(end, start + radius); i++)
    if (Math.abs(reference[i]) > Math.abs(reference[anchor])) anchor = i
  marks.push(anchor - initial.period)
  for (let center = anchor; center < end + 2 * at(points, end).period;) {
    marks.push(center)
    const estimate = at(points, center).period
    const refined = periodAt(reference, center, estimate, start, end)
    if (!(refined >= 3 && refined <= 100000)) throw new Error('Pitch period is outside the useful range.')
    center += refined
  }
  const size = end - start
  const sum = new Float32Array(size)
  const wet = sources.map(() => new Float32Array(size))
  let maximum = 1,
    longest = 0
  for (const point of points) {
    maximum = Math.max(maximum, 2 ** (point.semitones / 12))
    longest = Math.max(longest, point.period)
  }
  const table = filters(maximum)
  let index = 0
  const final = at(points, end)
  for (let y = anchor - initial.output; y < end + 2 * final.output;) {
    const model = at(points, y)
    const step = at(points, y + model.output / 2).output
    if (!(step > 1 && step < 100000)) throw new Error('Target pitch is outside the useful range.')
    while (index + 1 < marks.length && y > (marks[index] + marks[index + 1]) / 2) index++
    const center = marks[index]
    const half = model.output * 1.25
    const lo = Math.max(start, Math.floor(y - half) + 1)
    const hi = Math.min(end, Math.ceil(y + half))
    for (let i = lo; i < hi; i++) {
      const w = 0.5 + 0.5 * Math.cos((Math.PI * (i - y)) / half)
      // Retiming inside each grain prevents cancellation between adjacent
      // cycles when shifting by several semitones. Use one band-limited
      // interpolator, source mark and phase for all channels.
      const source = center + (i - y) * model.ratio
      const base = Math.floor(source)
      const filter = Math.round((source - base) * phases) * width
      const read = base + 1 - width / 2
      const first = Math.max(0, -read)
      const last = Math.min(width, reference.length - read)
      if (last <= first) continue
      sum[i - start] += w
      for (let c = 0; c < sources.length; c++) {
        const input = sources[c]
        let value = 0
        for (let j = first; j < last; j++) value += input[read + j] * table[filter + j]
        wet[c][i - start] += value * w
      }
    }
    y += step
  }
  for (let c = 0; c < wet.length; c++) {
    const samples = wet[c]
    for (let i = 0; i < samples.length; i++)
      samples[i] = sum[i] > 1e-5 ? samples[i] / sum[i] : sources[c][i + start]
  }
  if (formants || formantShift)
    restoreEnvelope(wet, reference, start, rate, longest, (frame) => at(points, frame + start), formantShift)
  return wet
}
