/** Periodic probes share a small set of additive waveform tables. Only
 * partials strictly below the output Nyquist limit enter a lookup. */
const TABLE = 2048
const MASK = TABLE - 1
const TAU = 2 * Math.PI
const levels = [
  1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 160, 192, 256, 320, 384, 512,
]
const maximum = levels[levels.length - 1]
const selection = new Uint8Array(maximum + 1)
const shapes: Float32Array[][] = [[], [], [], []]

function preparePeriodic() {
  if (shapes[1].length) return
  const sin = Float64Array.from({ length: TABLE }, (_, i) => Math.sin((TAU * i) / TABLE))
  const saw = new Float64Array(TABLE),
    square = new Float64Array(TABLE),
    triangle = new Float64Array(TABLE)
  let level = 0
  for (let n = 1; n <= maximum; n++) {
    const ramp = -2 / (Math.PI * n)
    const pulse = -2 * ramp
    const corner = -2 * ramp * ramp
    for (let i = 0; i < TABLE; i++) {
      const k = (i * n) & MASK
      saw[i] += ramp * sin[k]
      if (n & 1) {
        square[i] += pulse * sin[k]
        triangle[i] += corner * sin[(k + TABLE / 4) & MASK]
      }
    }
    if (n === levels[level]) {
      shapes[1].push(new Float32Array(saw))
      shapes[2].push(new Float32Array(square))
      shapes[3].push(new Float32Array(triangle))
      level++
    }
    selection[n] = level - 1
  }
}

function sample(table: Float32Array, i: number, x: number) {
  const a = table[(i - 1) & MASK],
    b = table[i],
    c = table[(i + 1) & MASK],
    d = table[(i + 2) & MASK]
  return b + 0.5 * x * (c - a + x * (2 * a - 5 * b + 4 * c - d + x * (3 * (b - c) + d - a)))
}

function fade(x: number) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
}

/** A voice normally keeps the same pitch for the whole callback.
 * Cache the two adjacent tables until a bend or pitch slide moves it. */
export class Periodic {
  private readonly tables: Float32Array[]
  private first!: Float32Array
  private second?: Float32Array
  private width = -1
  private mix = 0
  constructor(wave: number) {
    this.tables = shapes[wave]
  }
  private select(width: number) {
    if (!this.tables.length) preparePeriodic()
    this.width = width
    const room = 0.49 / width
    const high = selection[Math.min(maximum, Math.floor(room))]
    this.first = this.tables[Math.max(0, high - 1)]
    this.second = high ? this.tables[high] : undefined
    this.mix = high
      ? fade((room - levels[high]) / ((levels[high + 1] ?? 640) - levels[high]))
      : fade((0.5 - width) * 50)
  }
  at(phase: number, width: number) {
    if (!(width > 0 && width < 0.5)) return 0
    if (this.width !== width) this.select(width)
    const position = phase * TABLE
    const whole = Math.floor(position),
      i = whole & MASK,
      x = position - whole
    const a = sample(this.first, i, x)
    return this.second ? a + this.mix * (sample(this.second, i, x) - a) : a * this.mix
  }
}
const cursors = [new Periodic(1), new Periodic(2), new Periodic(3)]
export function periodic(wave: number, phase: number, width: number) {
  return cursors[wave - 1].at(phase, width)
}

const DENSITY = 128
const ORDERS = 24
const bessel = new Float32Array((8 * DENSITY + 2) * ORDERS)
const halfCycleMean = new Float64Array(DENSITY + 2)
let prepared = false
function prepareFm() {
  if (prepared) return
  for (let row = 0; row < 8 * DENSITY + 2; row++) {
    const half = row / (2 * DENSITY),
      x = -half * half
    let power = 1
    for (let k = 0; k < ORDERS; k++) {
      let term = power,
        sum = term
      for (let n = 1; n <= 40 && Math.abs(term) > 1e-17; n++) {
        term *= x / (n * (n + k))
        sum += term
      }
      bessel[row * ORDERS + k] = sum
      power *= half / (k + 1)
    }
    if (row < halfCycleMean.length) {
      // Integrate sin(a + c sin(2a)) over [0,pi]. Unequal positive
      // and negative half-cycle lengths otherwise introduce DC.
      let mean = bessel[row * ORDERS]
      for (let k = 1; k < ORDERS; k++) {
        mean += bessel[row * ORDERS + k] * (1 / (2 * k + 1) + (k & 1 ? -1 : 1) / (1 - 2 * k))
      }
      halfCycleMean[row] = (2 * mean) / Math.PI
    }
  }
  prepared = true
}

export function prepareOscillators() {
  preparePeriodic()
  prepareFm()
}

/** Resolve each FM sideband individually when the naive phase-modulated
 * sinusoid would fold it across Nyquist. The low-pitch path stays analytic.
 * Bessel coefficients are tabulated in modulation index, never in pitch. */
export function bandFm(angle: number, width: number, ratio: number, index: number) {
  if (!(index > 0)) return Math.sin(angle)
  if (width * (1 + ratio * (index + 14)) < 0.45) return Math.sin(angle + index * Math.sin(ratio * angle))
  if (!prepared) prepareFm()
  const where = Math.min(8, index) * DENSITY
  const row = Math.floor(where),
    x = where - row
  const base = row * ORDERS
  const a = Math.sin(angle),
    b = Math.cos(angle)
  let total = a * (bessel[base] + x * (bessel[base + ORDERS] - bessel[base]))
  const steps = Math.min(ORDERS - 1, Math.ceil(index + 14), Math.floor((0.495 / width + 1) / ratio))
  const stepSin = Math.sin(ratio * angle),
    stepCos = Math.cos(ratio * angle)
  let sin = stepSin,
    cos = stepCos
  for (let k = 1; k <= steps; k++) {
    const upper = (1 + k * ratio) * width,
      lower = Math.abs(1 - k * ratio) * width
    const u = (a * cos + b * sin) * fade((0.495 - upper) / 0.045)
    const l = (a * cos - b * sin) * fade((0.495 - lower) / 0.045)
    const weight = bessel[base + k] + x * (bessel[base + k + ORDERS] - bessel[base + k])
    total += weight * (k & 1 ? u - l : u + l)
    const next = cos * stepCos - sin * stepSin
    sin = sin * stepCos + cos * stepSin
    cos = next
  }
  return total
}

function corner(distance: number, width: number) {
  if (distance >= width) return 0
  const x = 1 - distance / width
  return x * x * x
}

function lowPhase(p: number, width: number, split: number, color: number) {
  const pos = color * DENSITY,
    i = Math.floor(pos),
    x = pos - i
  const mean = halfCycleMean[i] + x * (halfCycleMean[i + 1] - halfCycleMean[i])
  const slope = Math.PI * (1 + color * 2) * (1 / split - 1 / (1 - split))
  const residual = corner(Math.min(p, 1 - p), width) + corner(Math.abs(p - split), width) - width
  const angle = Math.PI * (p < split ? p / split : 1 + (p - split) / (1 - split))
  return (
    Math.sin(angle + color * Math.sin(2 * angle)) - (2 * split - 1) * mean + (slope * width * residual) / 6
  )
}

const PARTIALS = 128,
  COLORS = 64
export const BANDLIMIT_BYTES =
  levels.length * 3 * TABLE * 4 + selection.byteLength + bessel.byteLength + halfCycleMean.byteLength
export const PHASE_BANK_BYTES = 2 * PARTIALS * (COLORS + 1) * Float32Array.BYTES_PER_ELEMENT
const phaseBanks = new Map<number, PhaseBank>()
/** The skewed shape is symmetric about phase split/2. Project each odd
 * sine of the phase-modulated half cycles onto a cosine series centered
 * there. The removable singularities occur at exact half-cycle matches. */
function projection(n: number, split: number, m: number) {
  const a = 2 * n * split,
    b = 2 * n * (1 - split)
  const nearA = Math.abs(m - a) < 1e-8,
    nearB = Math.abs(m - b) < 1e-8
  const angle = Math.PI * n * split
  if (nearA || nearB) return Math.sin(angle) * ((nearA ? split : 0) + (nearB ? 1 - split : 0))
  return ((4 * Math.cos(angle) * m) / Math.PI) * (split / (m * m - a * a) - (1 - split) / (m * m - b * b))
}

class PhaseBank {
  private readonly coefficients = new Float32Array(2 * PARTIALS * (COLORS + 1))
  private readonly split: number
  constructor(skew: number) {
    this.split = skew
    if (!prepared) prepareFm()
    for (let k = 0; k < 9; k++) {
      for (let n = 1; n <= PARTIALS; n++) {
        const basis = projection(n, skew, 2 * k + 1)
        for (let c = 0; c <= COLORS; c++) {
          const i = c * (DENSITY / COLORS) * ORDERS + k
          const weight = bessel[i] + (k & 1 ? -bessel[i + 1] : bessel[i + 1])
          this.coefficients[2 * (c * PARTIALS + n - 1)] += basis * weight
        }
      }
    }
    const table = this.coefficients
    for (let i = 0; i < table.length - 2 * PARTIALS; i += 2) table[i + 1] = table[i + 2 * PARTIALS] - table[i]
  }
  value(phase: number, width: number, color: number) {
    const p = phase - Math.floor(phase)
    if (width <= 0.49 / PARTIALS) return lowPhase(p, width, this.split, color)
    const values = this.coefficients
    const position = color * COLORS,
      row = Math.floor(position),
      blend = position - row
    const base = row * PARTIALS * 2
    const count = Math.max(1, Math.floor(0.49 / width))
    const flat = Math.max(1, Math.floor(0.44 / width))
    const cos = Math.cos(TAU * (p - 0.5 * this.split)),
      twice = 2 * cos
    // Clenshaw summation. Only the top octave's transition band needs
    // weighting. Pair the remaining stages to keep the recurrence short.
    let a = 0,
      b = 0
    for (let i = count; i > flat; i--) {
      const k = base + 2 * (i - 1)
      const amount = values[k] + blend * values[k + 1]
      const next = amount * fade((0.49 - i * width) * 20) + twice * a - b
      b = a
      a = next
    }
    let k = base + 2 * flat
    if (flat & 1) {
      k -= 2
      const next = values[k] + blend * values[k + 1] + twice * a - b
      b = a
      a = next
    }
    while (k > base) {
      k -= 4
      b = values[k + 2] + blend * values[k + 3] + twice * a - b
      a = values[k] + blend * values[k + 1] + twice * b - a
    }
    const sum = cos * a - b
    if (width < 0.98 / PARTIALS) {
      const low = lowPhase(p, width, this.split, color)
      return low + (sum - low) * fade((width * PARTIALS) / 0.49 - 1)
    }
    return sum
  }
}

export function preparePhase(skew: number) {
  let bank = phaseBanks.get(skew)
  if (!bank) {
    if (phaseBanks.size >= 16) phaseBanks.delete(phaseBanks.keys().next().value!)
    bank = new PhaseBank(skew)
    phaseBanks.set(skew, bank)
  }
  return bank
}
