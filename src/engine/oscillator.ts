import { bound, saturate } from './math'
import { bandFm, periodic, Periodic } from './bandlimit'
import { phaseSynth, type VoiceProcessor } from './plugins'

const TAU = 2 * Math.PI
const NOISE = new Float32Array(65536)
let seed = 5479
for (let i = 0; i < NOISE.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  NOISE[i] = seed / 2147483648 - 1
}

export function oscillator(wave: number, phase: number, width: number): number {
  return wave === 1 || wave === 2 || wave === 3
    ? periodic(wave, phase, width)
    : Math.sin(TAU * (phase - Math.floor(phase)))
}

const TABLE = 2048
function harmonics(weights: number[]) {
  const bank: Float32Array[] = []
  const magnitude = weights.reduce((sum, x) => sum + Math.abs(x), 0)
  for (let h = 0; h < weights.length; h++) {
    const samples = new Float32Array(TABLE + 1)
    for (let i = 0; i < TABLE; i++) {
      samples[i] = (bank[h - 1]?.[i] ?? 0) + (weights[h] * Math.sin((TAU * (h + 1) * i) / TABLE)) / magnitude
    }
    bank.push(samples)
  }
  return bank
}
const warm = harmonics([1, 0.22, 0.11, 0.05, 0.01, 0.005])
const bright = harmonics([1, 0.41, -0.5, -0.13, 0.32, 0.25, -0.3, 0.12, 0.17, 0.08, 0.15, -0.04])
export const OSCILLATOR_BYTES = NOISE.byteLength + (warm.length + bright.length) * (TABLE + 1) * 4
function table(bank: Float32Array[], phase: number, partials: number) {
  const samples = bank[Math.max(0, Math.min(partials, bank.length) - 1)]
  const x = (phase - Math.floor(phase)) * TABLE
  const i = Math.floor(x)
  return samples[i] + (x - i) * (samples[i + 1] - samples[i])
}

export class Tone {
  private readonly plugin?: VoiceProcessor
  private readonly main?: Periodic
  private readonly detuned?: Periodic
  readonly type: string
  readonly wave: number
  readonly brightness: number
  readonly ratio: number
  readonly index: number
  readonly spread: number
  readonly rate: number
  readonly vibrato: number
  readonly sub: number
  readonly second: number
  readonly third: number
  readonly cutoff: number
  readonly sampleRate: number
  constructor(type: string, params: Record<string, number>, rate: number) {
    this.type = type
    if (type === phaseSynth.id) this.plugin = phaseSynth.prepare({ sampleRate: rate, params })
    this.sampleRate = rate
    this.wave = Math.round(bound(params.wave ?? (type === 'analog' ? 1 : 0), 0, 3))
    if (this.wave && (type === 'analog' || type === 'synth')) {
      this.main = new Periodic(this.wave)
      if (type === 'analog') this.detuned = new Periodic(this.wave)
    }
    this.brightness = bound(params.brightness ?? 0.56, 0, 1)
    this.ratio = bound(params.ratio ?? 2, 0.25, 8)
    this.index = bound(params.index ?? 1.5, 0, 8)
    this.spread = 2 ** (bound(params.detune ?? 8, 0, 50) / 1200)
    this.rate = bound(params.rate ?? 5.4, 0.1, 15)
    this.vibrato = bound(params.vibrato ?? 0, 0, 100)
    this.sub = bound(params.sub ?? (type === 'analog' ? 0.2 : 0.28), 0, 1)
    this.second = bound(params.second ?? 0.55, 0, 1)
    this.third = bound(params.third ?? 0.3, 0, 1)
    this.cutoff = bound(params.cutoff ?? (type === 'analog' ? 1250 : 20000), 30, 20000)
  }
  value(phase: number, width: number, time: number, vibrato: number, color: number) {
    if (width >= 0.5 || width <= 0) return 0
    const depth = this.vibrato + vibrato * 50
    if (depth) {
      const depthHz = (Math.LN2 / 1200) * depth * width * this.sampleRate
      phase += ((1 - Math.cos(TAU * this.rate * time)) * depthHz) / (TAU * this.rate)
    }
    if (this.main) {
      const a = this.main.at(phase, width)
      if (!this.detuned) return a
      const b = this.detuned.at(phase * this.spread, width * this.spread)
      return ((a + b) * 0.5 + this.sub * Math.sin(Math.PI * phase)) / (1 + this.sub)
    }
    const x = phase * TAU
    if (this.plugin) return this.plugin.process(phase, width, time, color)
    const brightness = bound(this.brightness + color, 0, 1)
    const harmonics = Math.floor(0.48 / width)
    switch (this.type) {
      case 'fm': {
        const amount = Math.min(this.index, Math.max(0, (0.48 / width - 1) / this.ratio - 1))
        return bandFm(x, width, this.ratio, amount * (0.34 + 0.66 * Math.exp(-time * 4)))
      }
      case 'wavetable': {
        const blend = brightness * (0.79 + 0.21 * Math.sin(TAU * time * 0.31))
        return (
          table(warm, phase / this.spread, harmonics) * (1 - blend) +
          table(bright, phase * this.spread, harmonics) * blend
        )
      }
      case 'organ': {
        const high = harmonics >= 4 ? brightness * Math.sin(4 * x) * 0.26 : 0
        const second = harmonics >= 2 ? this.second * Math.sin(2 * x) : 0
        const third = harmonics >= 3 ? this.third * Math.sin(3 * x) : 0
        return (
          (this.sub * Math.sin(0.5 * x) + Math.sin(x) + second + third + high) /
          (1 + this.sub + this.second + this.third)
        )
      }
      case 'keys': {
        const strike = harmonics >= 3 ? Math.sin(x * 2.009) * Math.exp(-time * 3.8) * brightness : 0
        const bell = harmonics >= 6 ? 0.33 * Math.sin(x * 5.42) * Math.exp(-time * 5) * brightness : 0
        return (Math.sin(x + strike) + bell) * Math.exp(-time * 0.92)
      }
      case 'bass': {
        const amount = brightness * (0.16 + Math.exp(-time * 10) * 0.48)
        return Math.sin(x) * (1 - amount) - oscillator(1, phase, width) * amount
      }
      case 'pluck': {
        const body = table(warm, phase, harmonics)
        const initial = table(bright, phase, harmonics)
        return (body + (initial - body) * brightness * Math.exp(-time * 6)) * Math.exp(-time * 2.7)
      }
      case 'strings': {
        const saw =
          oscillator(1, phase * this.spread, width) + oscillator(1, phase / this.spread + 0.22, width)
        return saw * (0.1 + 0.4 * brightness) - Math.sin(x) * 0.4 * (1 - brightness)
      }
      case 'reed': {
        const wind = NOISE[Math.floor(time * 48000) & 65535] * 0.015 * brightness
        return wind + Math.sin(x) * 0.72 + (harmonics >= 3 ? Math.sin(3 * x) * 0.28 * brightness : 0)
      }
      case 'brass': {
        const amount = brightness * (0.38 + 0.45 * Math.exp(-time * 9))
        return Math.sin(x) * (1 - amount) - oscillator(1, phase, width) * amount
      }
      case 'synth':
        return oscillator(this.wave, phase, width)
      case 'analog': {
        const main =
          oscillator(this.wave, phase, width) +
          oscillator(this.wave, phase * this.spread, width * this.spread)
        return (main * 0.5 + this.sub * Math.sin(Math.PI * phase)) / (1 + this.sub)
      }
      default:
        return 0
    }
  }
}

/** Four trapezoidal integrators with algebraically solved resonance
 * feedback. Two substeps per host sample, with soft drive before filtering.
 * No delay is inserted in the resonance loop. */
export class Ladder {
  private a = 0
  private b = 0
  private c = 0
  private d = 0
  private last = 0
  reset() {
    this.a = this.b = this.c = this.d = this.last = 0
  }
  private stage(input: number, g: number, resonance: number, drive: number) {
    const g2 = g * g
    const integrators = (1 - g) * (this.d + g * (this.c + g * (this.b + g * this.a)))
    const feedback = resonance * 3.76
    const u = (saturate(input * drive) - feedback * integrators) / (1 + feedback * g2 * g2)
    const a = g * (u - this.a) + this.a
    const b = g * (a - this.b) + this.b
    const c = g * (b - this.c) + this.c
    const d = g * (c - this.d) + this.d
    this.a = 2 * a - this.a
    this.b = 2 * b - this.b
    this.c = 2 * c - this.c
    this.d = 2 * d - this.d
    return d * (1 + 0.45 * feedback)
  }
  sample(a: number, b: number, cutoff: number, resonance: number, drive: number, rate: number) {
    const w = Math.tan(Math.PI * Math.min(0.45, cutoff / rate) * 0.5)
    const g = w / (1 + w)
    const first = this.stage(a, g, resonance, drive)
    const second = this.stage(b, g, resonance, drive)
    const output = (this.last + 2 * first + second) * 0.25
    this.last = second
    return output
  }
}

export function drum(key: number, time: number, decay: number, variant: number) {
  const age = time * 48000 + variant * 1973
  const noise = NOISE[Math.floor(age) & 65535]
  const high = (noise - NOISE[(Math.floor(age) - 1) & 65535]) * 0.48
  const d = time / decay
  if (key === 35 || key === 36 || key === 60) {
    return (
      Math.sin(TAU * (time * 49 + 3.2 * (1 - Math.exp(-time * 54)))) * Math.exp(-d * 9) +
      noise * 0.25 * Math.exp(-d * 450)
    )
  }
  if (key === 38 || key === 40 || key === 62) {
    return noise * Math.exp(-d * 19) * 0.8 + Math.sin(TAU * 184 * time) * Math.exp(-d * 32) * 0.65
  }
  if (key === 42 || key === 44 || key === 46 || key === 64) {
    return high * Math.exp(-d * (key === 46 ? 10 : key === 44 ? 74 : 43))
  }
  if (key === 37) return (Math.sin(TAU * 427 * time) * 0.55 + noise * 0.37) * Math.exp(-d * 73)
  if (key === 39) {
    const reflection = time < 0.034 ? time % 0.011 : 0.008
    return noise * Math.exp(-reflection * 133) * Math.exp(-d * 12)
  }
  if (key === 49 || key === 51 || key === 54) {
    const bell = Math.sin(TAU * 2357 * time + Math.sin(TAU * 3896 * time) * 2.3)
    return (high * 0.6 + bell * (key === 51 ? 0.34 : 0.14)) * Math.exp(-d * (key === 54 ? 23 : 7))
  }
  if (key === 56) return (Math.sin(TAU * 536 * time) + Math.sin(TAU * 813 * time)) * 0.45 * Math.exp(-d * 16)
  if (key === 70) return high * (1 - Math.exp(-time * 120)) * Math.exp(-d * 29)
  return (
    (0.9 * Math.sin(TAU * (time * (78 + ((key - 41 + 32) % 16) * 8) + (1 - Math.exp(-time * 60)))) +
      0.1 * noise) *
    Math.exp(-d * 12)
  )
}
