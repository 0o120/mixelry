import { bound } from './math'

export type Coefficients = { a1: number; a2: number; b0: number; b1: number; b2: number }
export function filterCoefficients(
  type: string,
  rate: number,
  freq: number,
  q: number,
  db = 0,
  out: Coefficients = { a1: 0, a2: 0, b0: 0, b1: 0, b2: 0 },
) {
  const w = (Math.PI * 2 * bound(freq, 1, 0.49 * rate)) / rate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * bound(q, 0.1, 20))
  const shelf = type === 'lowShelf' || type === 'highShelf'
  const a = type === 'eq' || shelf ? 10 ** (bound(db, -24, 24) / 40) : 1
  if (shelf) {
    const sign = type === 'lowShelf' ? 1 : -1
    const beta = 2 * Math.sqrt(a) * alpha
    const plus = a + 1,
      minus = a - 1
    const pole = plus + sign * minus * cos
    const zero = plus - sign * minus * cos
    const scale = 1 / (pole + beta)
    out.b0 = a * (zero + beta) * scale
    out.b1 = 2 * a * (sign * minus - plus * cos) * scale
    out.b2 = a * (zero - beta) * scale
    out.a1 = -2 * (sign * minus + plus * cos) * scale
    out.a2 = (pole - beta) * scale
    return out
  }
  const norm = 1 / (1 + alpha / a)
  out.a1 = -2 * cos * norm
  out.a2 = (1 - alpha / a) * norm
  if (type === 'eq') {
    out.b0 = (1 + alpha * a) * norm
    out.b1 = out.a1
    out.b2 = (1 - alpha * a) * norm
  } else if (type === 'notch') {
    out.b0 = out.b2 = norm
    out.b1 = out.a1
  } else {
    const sign = type === 'lowpass' ? 1 : -1
    out.b0 = out.b2 = (1 - sign * cos) * norm * 0.5
    out.b1 = 2 * sign * out.b0
  }
  return out
}
