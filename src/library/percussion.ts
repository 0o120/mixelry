import { RATE, type PCM } from '../model'
import type { KitKey } from './drum-map'

/** Independent, single percussion strikes. Each family has its own membrane
 * response, beater spectrum, wire and plate balance, damping and room.
 * The coefficients are frozen per version. A new recipe needs a new ID. */
export type Family = Exclude<KitKey, 'studio'>
type Voice = {
  seed: number
  kick: [number, number, number, number] // final Hz, starting deviation, sweep time, T60
  snare: [number, number, number] // head resonance, loss time, wire level
  tom: [number, number, number] // lowest head resonance, loss time, pitch fall
  metal: [number, number, number] // spectral center, resonant share, sustain
  color: number // noise filter frequency multiplier
  drive: number
  wood: number
  room: [number, number, number] // T60, reflected level, stereo width
}

const profiles: Record<Family, Voice> = {
  close: {
    seed: 661,
    kick: [64, 119, 0.011, 0.44],
    snare: [194, 0.36, 0.9],
    tom: [99, 0.51, 0.28],
    metal: [6050, 0.37, 0.83],
    color: 1,
    drive: 0.54,
    wood: 0.17,
    room: [0.14, 0.14, 0],
  },
  sub: {
    seed: 4179,
    kick: [43, 186, 0.016, 1.08],
    snare: [154, 0.45, 0.43],
    tom: [75, 0.69, 0.53],
    metal: [7300, 0.23, 0.67],
    color: 0.87,
    drive: 1.26,
    wood: 0,
    room: [0, 0, 0],
  },
  circuit: {
    seed: 2027,
    kick: [77, 396, 0.0058, 0.34],
    snare: [237, 0.19, 0.64],
    tom: [124, 0.34, 1.18],
    metal: [8170, 0.87, 0.52],
    color: 1.3,
    drive: 1.72,
    wood: 0,
    room: [0, 0, 0],
  },
  brush: {
    seed: 7341,
    kick: [59, 62, 0.009, 0.35],
    snare: [179, 0.55, 1.64],
    tom: [91, 0.34, 0.15],
    metal: [5020, 0.17, 0.81],
    color: 0.63,
    drive: 0.31,
    wood: 0.07,
    room: [0.28, 0.19, 0],
  },
  wood: {
    seed: 3511,
    kick: [93, 81, 0.006, 0.27],
    snare: [315, 0.24, 0.34],
    tom: [148, 0.29, 0.12],
    metal: [4490, 0.48, 0.49],
    color: 0.74,
    drive: 0.63,
    wood: 1,
    room: [0.07, 0.1, 0],
  },
  metal: {
    seed: 8579,
    kick: [53, 224, 0.022, 0.56],
    snare: [267, 0.49, 0.62],
    tom: [122, 0.67, 0.47],
    metal: [5470, 0.94, 1.12],
    color: 1.16,
    drive: 1.48,
    wood: 0.12,
    room: [0.26, 0.23, 0.41],
  },
  arena: {
    seed: 1187,
    kick: [51, 108, 0.025, 0.79],
    snare: [169, 0.52, 0.9],
    tom: [84, 0.88, 0.41],
    metal: [6530, 0.54, 1.29],
    color: 0.92,
    drive: 0.71,
    wood: 0.14,
    room: [0.63, 0.49, 0.84],
  },
}

const rate = RATE * 2
const tau = 2 * Math.PI
const stable = (x: number) => Math.round(x * 1e12) / 1e12
const decay = (seconds: number) => stable(Math.exp(-Math.log(1000) / (seconds * rate)))
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
const toms = [41, 45, 47, 50]

/** A deterministic excitation model at twice the output rate. Inharmonic
 * modes use a damped two-pole recursion. Friction is a difference of
 * low-pass noise bands. All temporal values refer to one struck object. */
class Strike {
  readonly data: Float64Array
  private seed: number
  constructor(length: number, seed: number) {
    this.data = new Float64Array(Math.ceil(length * RATE) * 2)
    this.seed = seed
  }
  random() {
    let x = this.seed
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.seed = x
    return (x >>> 0) / 4294967296
  }
  body(hz: number, level: number, t60: number, start = 0) {
    const omega = (tau * Math.min(hz, 18200)) / rate
    const r = decay(t60)
    const a = stable(2 * r * Math.cos(omega)),
      b = stable(-r * r)
    const first = Math.round(start * rate)
    const end = Math.min(this.data.length, first + Math.ceil(t60 * rate * 1.4))
    let p = 0,
      q = (-level * stable(Math.sin(omega))) / r
    for (let i = first; i < end; i++) {
      const y = a * p + b * q
      this.data[i] += y
      q = p
      p = y
    }
  }
  bend(hz: number, fall: number, seconds: number, level: number, t60: number) {
    const d = decay(t60),
      s = stable(Math.exp(-1 / (seconds * rate)))
    let angle = 0
    const base = (tau * hz) / rate
    let slope = (tau * fall) / rate
    for (let i = 0; i < this.data.length; i++) {
      this.data[i] += stable(Math.sin(angle)) * level
      angle += base + slope
      if (angle > tau) angle -= tau
      slope *= s
      level *= d
    }
  }
  band(low: number, high: number, level: number, t60: number, attack: number, start = 0) {
    const a = stable(1 - Math.exp((-tau * low) / rate)),
      b = stable(1 - Math.exp((-tau * Math.min(19500, high)) / rate))
    const d = decay(t60),
      rise = attack > 0 ? stable(Math.exp(-1 / (attack * rate))) : 0
    let slow = 0,
      fast = 0,
      opening = 1
    const first = Math.round(start * rate)
    const end = Math.min(this.data.length, first + Math.ceil(t60 * rate * 1.45))
    for (let i = first; i < end; i++) {
      const x = this.random() * 2 - 1
      slow += (x - slow) * a
      fast += (x - fast) * b
      opening *= rise
      this.data[i] += (fast - slow) * (1 - opening) * level
      level *= d
    }
  }
  /** A short cluster of independent bead or wire contacts. */
  scatter(center: number, level: number, lifetime: number, span: number, count: number) {
    for (let i = 0; i < count; i++) {
      const t = this.random() ** 1.5
      const hz = center * (0.55 + this.random())
      this.body(
        hz,
        level * (0.2 + 0.8 * this.random()) * (1 - 0.63 * t),
        lifetime * (0.5 + this.random()),
        t * span,
      )
    }
  }
  /** Dispersive high-frequency plate with faster losses at the top. */
  plate(center: number, level: number, t60: number, count: number) {
    const strength = level / Math.sqrt(count)
    for (let k = 0; k < count; k++) {
      const d = (k + this.random()) / count
      const ratio = 0.43 + 1.91 * d * d
      const amplitude = strength * (0.65 + this.random() * 0.7) * (this.random() > 0.5 ? 1 : -1)
      this.body(center * ratio, amplitude, t60 * (1.26 - 0.65 * d), this.random() * 0.0018)
    }
  }
}

function synthesize(family: Family, key: number, firm: boolean) {
  const p = profiles[family],
    tom = toms.indexOf(key)
  const metal = family === 'metal',
    brush = family === 'brush',
    circuit = family === 'circuit',
    sub = family === 'sub'
  const effort = firm ? 1 : 0.57
  const color = p.color * (firm ? 1 : 0.79)
  const hardness = brush ? 0.34 : firm ? 1 : 0.52
  const room = p.room[0]
  const [center, ring, hang] = p.metal
  const attack = brush ? 0.0027 : 0.00033
  const scale = firm ? 1 : 0.89
  let body: number, peak: number
  switch (key) {
    case 36:
      body = p.kick[3]
      peak = -5.2
      break
    case 38:
      body = p.snare[1]
      peak = -6.1
      break
    case 37:
      body = 0.165 * (metal ? 1.7 : p.wood ? 1 : 0.86)
      peak = -9.6
      break
    case 39:
      body = 0.27 * hang + 0.103
      peak = -8
      break
    case 42:
      body = 0.13 * hang + 0.033
      peak = -11.8
      break
    case 44:
      body = 0.069 * hang + 0.038
      peak = -12.5
      break
    case 46:
      body = 0.525 * hang + 0.045
      peak = -10.9
      break
    case 49:
      body = hang * 1.17 + 0.21
      peak = -10.2
      break
    case 51:
      body = hang + 0.13
      peak = -11.2
      break
    case 54:
      body = hang * 0.36 + 0.038
      peak = -11.4
      break
    case 56:
      body = hang * 0.54 + 0.055
      peak = -10.8
      break
    case 70:
      body = hang * 0.22 + 0.049
      peak = -12.5
      break
    default:
      if (tom < 0) throw new Error('This percussion pad is unavailable.')
      body = p.tom[1] * (1 - 0.097 * tom)
      peak = -7.1 - tom * 0.35
  }
  body *= scale
  const seed = ((p.seed * 0x1f123bb5) ^ (key * 0x15a4e35) ^ (firm ? 0x719bc321 : 0x3c5d1011)) >>> 0
  const s = new Strike(body * 1.14 + 0.014, seed)
  const tuning = firm ? 1.008 : 0.982
  if (key === 36) {
    const [hz, drop, fall] = p.kick
    s.bend(hz * tuning, drop * effort, fall, 1, body)
    s.body(hz * 1.56, 0.12 + 0.3 * p.wood, body * 0.63)
    s.body(hz * 2.41, 0.055 + hardness * 0.077, body * 0.42)
    s.band(520, 5900 * color, 0.66 * hardness, 0.018, 0.00013)
    if (sub) s.body(hz * 2, 0.16 * effort, 0.32)
    if (circuit) s.bend(245, 1750, 0.0013, 0.24 * hardness, 0.03)
    if (metal) s.plate(1820, 0.4 * effort, body * 0.41, 11)
    if (p.wood) s.body(hz * 4.93, p.wood * 0.29, 0.085)
  } else if (key === 38) {
    const hz = p.snare[0] * tuning
    const head = brush ? 0.28 : sub ? 0.92 : 0.73
    s.bend(hz, hz * (circuit ? 1.48 : 0.22) * effort, circuit ? 0.003 : 0.009, head, body * 0.64)
    s.body(hz * 1.596, head * 0.39, body * 0.46)
    s.body(hz * 2.142, head * 0.23 * effort, body * 0.37)
    s.body(hz * 3.52, (0.21 + p.wood * 0.2) * hardness, body * 0.24)
    s.band(420, 12800 * color, p.snare[2] * (0.76 + effort * 0.69), body, attack)
    s.band(2100, 17300 * color, p.snare[2] * hardness, 0.09, attack / 3)
    if (brush || metal) s.scatter(2200, p.snare[2] * 0.071, body * 0.25, brush ? 0.08 : 0.022, 37)
    if (metal) s.plate(3150, 0.59 * effort, body, 21)
    if (p.wood) s.body(hz * 1.17, 0.41 * p.wood, body * 0.45)
  } else if (key === 37) {
    const f = 487 * tuning * (center / 6200) ** 0.51 * (1 + 0.28 * p.wood)
    s.body(f, 0.64, body * 0.84)
    s.body(f * 2.76, 0.54 * effort, body * 0.4)
    s.body(f * 4.12, 0.22 * hardness, body * 0.6)
    s.band(1200, 15400 * color, 0.96 * effort, 0.044, attack * 0.53)
    if (metal || circuit) s.plate(3100, 0.35, body, 9)
  } else if (key === 39) {
    const count = brush ? 17 : 6
    const span = brush ? 0.032 : 0.018
    for (let i = 0; i < count; i++) {
      const lo = 515 + s.random() * 645
      const energy = (0.5 + s.random() * 0.7) * effort
      s.band(
        lo,
        (5350 + 6100 * s.random()) * color,
        energy,
        body * (0.065 + 0.05 * s.random()),
        attack,
        i ? span * s.random() : 0,
      )
    }
    s.band(350, 4500 * color, 0.91, body, attack * 2, 0.004)
    s.body(p.snare[0] * 2.47, 0.15 + p.wood * 0.23, 0.073)
    if (metal || circuit) s.plate(2750, 0.24, body * 0.52, 8)
  } else if (tom >= 0) {
    const hz = p.tom[0] * [1, 1.242, 1.528, 1.953][tom] * tuning
    s.bend(hz, hz * p.tom[2] * effort, circuit ? 0.009 : 0.021, 0.9, body)
    s.body(hz * 1.592, 0.22 + p.wood * 0.23, body * 0.63)
    s.body(hz * 2.21, 0.12 + 0.09 * hardness, body * 0.54)
    s.body(hz * 3.07, 0.19 * hardness, body * 0.29)
    s.band(410, 7300 * color, 0.57 * hardness, 0.049, attack * 0.5)
    s.band(70, 410 * color, 0.33, body * 0.46, attack * 2)
    if (metal) s.plate(hz * 8.24, 0.36, body * 0.49, 13)
    if (brush) s.scatter(1430, 0.12, 0.052, 0.033, 11)
  } else if (key === 56) {
    const hz = 529 * tuning * (center / 6200) ** 0.5
    s.body(hz, 0.7, body)
    s.body(hz * (1.48 + 0.08 * ring), 0.66, body * 0.81)
    s.body(hz * 2.34, 0.42 * hardness, body * 0.39)
    s.body(hz * 3.72, 0.19 * hardness, 0.088)
    s.band(2000, 9500 * color, 0.39, 0.029, attack)
    if (metal || circuit) s.plate(2670, 0.43, body * 0.68, 8)
  } else if (key === 70 || key === 54) {
    const bead = key === 70
    s.band(bead ? 2910 : 1940, 17200 * color, 0.86, body, bead ? 0.009 : 0.0012)
    s.scatter(
      center * (bead ? 1.23 : 1),
      bead ? 0.149 : 0.177,
      body * (bead ? 0.18 : 0.47),
      bead ? 0.043 : 0.019,
      bead ? 71 : 37,
    )
    if (!bead) s.plate(center * 0.94, ring * 0.52, body, 18)
  } else {
    const crash = key === 49,
      ride = key === 51,
      foot = key === 44
    const band = crash || ride ? center * 0.8 : foot ? center * 0.99 : center * 1.12
    const tint = band * tuning * (firm ? 1 : 0.91)
    s.plate(tint, ring * (crash ? 0.95 : ride ? 0.86 : 0.68), body, crash ? 31 : ride ? 23 : 13)
    s.band(tint * 0.42, 19500 * color, (1.3 - 0.58 * ring) * effort, body * 0.94, attack)
    s.band(tint * 0.16, tint * 0.9, 0.52, body * (crash ? 0.83 : 0.5), attack * 1.6)
    if (ride) {
      s.body(tint * 0.39, 0.38, body * 0.86)
      s.body(tint * 0.766, 0.23 * effort, body * 0.64)
      s.body(tint * 0.17, 0.18, 0.058)
    }
    if (foot) s.body(tint * 0.128, 0.19, 0.065)
    if (brush || crash) s.scatter(tint, 0.063, 0.11, 0.029, 28)
    if (p.wood) s.body(tint * 0.23, p.wood * 0.17, body * 0.53)
  }
  return {
    s,
    p,
    peak: peak - (firm ? 0 : 1.7),
    room: room * (key === 42 || key === 44 ? 0.41 : key === 70 ? 0.65 : 1),
  }
}

const taps = 63
const middle = (taps - 1) / 2
const kernel = Float64Array.from({ length: taps }, (_, i) => {
  const x = i - middle
  const low = x === 0 ? 0.431 : Math.sin(Math.PI * 0.431 * x) / (Math.PI * x)
  return stable(
    low * (0.42 - 0.5 * Math.cos((tau * i) / (taps - 1)) + 0.08 * Math.cos((2 * tau * i) / (taps - 1))),
  )
})
/** A 2× drive stage followed by a symmetric low-pass and compensated
 * decimation. A sample at the original strike time remains at frame zero. */
function finish(data: Float64Array, drive: number, tail: number) {
  for (let i = 0; i < data.length; i++) {
    const v = clamp(data[i] * drive, -3, 3)
    data[i] = (v * (27 + v * v)) / (27 + 9 * v * v)
  }
  const result = new Float64Array(data.length / 2 + Math.ceil(tail * RATE))
  for (let i = 0; i < data.length; i += 2) {
    let x = data[i] * kernel[middle]
    for (let j = 1; j <= middle; j++) x += ((data[i - j] ?? 0) + (data[i + j] ?? 0)) * kernel[middle - j]
    result[i / 2] = x
  }
  return result
}

/** Short diffuse acoustic response. A normalized Hadamard feedback network
 * decorrelates the late field. The dry strike stays centered in both planes. */
function diffuse(dry: Float64Array, t60: number, wet: number, width: number) {
  const right = width ? new Float64Array(dry.length) : undefined
  if (t60 > 0) {
    const span = clamp(t60 / 0.34, 0.59, 1.5)
    const lines = [271, 443, 613, 829].map((n) => new Float64Array(Math.floor(n * span) | 1))
    const gain = lines.map((line) => stable(Math.exp((-Math.log(1000) * line.length) / (RATE * t60))))
    const z = new Float64Array(4)
    for (let i = 0; i < dry.length; i++) {
      const x = dry[i]
      for (let j = 0; j < 4; j++) z[j] += 0.65 * (lines[j][i % lines[j].length] - z[j])
      const a = z[0] + z[1],
        b = z[0] - z[1],
        c = z[2] + z[3],
        d = z[2] - z[3]
      lines[0][i % lines[0].length] = 0.5 * (x + gain[0] * (a + c))
      lines[1][i % lines[1].length] = 0.5 * (-x + gain[1] * (b + d))
      lines[2][i % lines[2].length] = 0.5 * (x + gain[2] * (a - c))
      lines[3][i % lines[3].length] = 0.5 * (x + gain[3] * (b - d))
      const center = x + wet * (a - c) * 0.5
      const side = wet * (b + d) * width * 0.5
      dry[i] = center - side
      if (right) right[i] = center + side
    }
  }
  return right ? [dry, right] : [dry]
}

/** Remove DC and apply click-safe ends before setting the common stereo
 * peak. Hard and soft hits use different excitation and damping profiles. */
export function synthesizeHit(family: Family, pitch: number, firm: boolean): PCM {
  const { s, p, peak, room } = synthesize(family, pitch, firm)
  const arrays = diffuse(finish(s.data, p.drive * (firm ? 1 : 0.72), room), room, p.room[1], p.room[2])
  let maximum = 0
  for (const data of arrays) {
    let filtered = 0,
      sum = 0,
      weights = 0
    const n = data.length
    const fade = (i: number) => Math.min(1, i / 7, (n - i - 1) / Math.min(720, n * 0.1))
    for (let i = 0; i < n; i++) {
      const sample = data[i]
      filtered += 0.00156 * (sample - filtered)
      const w = fade(i)
      data[i] = w * (sample - filtered)
      sum += data[i]
      weights += w
    }
    const bias = sum / weights
    for (let i = 0; i < n; i++) {
      data[i] -= bias * fade(i)
      maximum = Math.max(maximum, Math.abs(data[i]))
    }
  }
  if (!(maximum > 1e-6 && Number.isFinite(maximum))) throw new Error('Invalid percussion synthesis output.')
  const scale = 10 ** (peak / 20) / maximum
  return { rate: RATE, channels: arrays.map((data) => Float32Array.from(data, (x) => x * scale)) }
}
