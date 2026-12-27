import { RATE, type AudioClip } from '../src/model'
import type { Region } from '../src/analysis/read'
import { defaults, type TileRequest } from '../src/analysis/spectrum'

export type Signal = 'noise' | 'sine' | 'antiphase' | 'silence' | 'impulses' | 'edges' | 'quiet'
export type Fixture = {
  fft: number
  columns: number
  rows?: number
  stride?: number
  signal?: Signal
  rate?: number
  reverse?: boolean
  speed?: number
  mono?: boolean
  mapping?: number
  mappingRight?: number
  aligned?: boolean
  window?: TileRequest['window']
  channel?: TileRequest['channel']
  log?: boolean
  minHz?: number
  maxHz?: number
  from?: number
}

/** Generated, nonmusical channel probes. Phase is defined at the source's
 * native sample rate. No browser media, user recordings or remote files. */
export function fixture(spec: Fixture): { region: Region; request: TileRequest } {
  const {
    fft: n,
    columns,
    rows = 256,
    signal = 'noise',
    rate = RATE,
    speed = 1,
    reverse = false,
    mono = false,
  } = spec
  const stride = spec.stride ?? Math.min(256, n / 4)
  const from = spec.from ?? 0,
    to = from + columns * stride
  const request: TileRequest = {
    ...defaults,
    fft: n,
    columns,
    rows,
    from,
    to,
    channel: spec.channel ?? 'power',
    window: spec.window ?? 'Hann',
    log: spec.log ?? true,
    minHz: spec.minHz ?? 20,
    maxHz: spec.maxHz ?? 20000,
  }
  const length = Math.max(1, Math.ceil(to))
  const nativeFrames = Math.ceil((length * speed * rate) / RATE) + 37
  if (nativeFrames > 2 ** 24) throw new Error('Choose a shorter benchmark source.')
  const clip: AudioClip = {
    kind: 'audio',
    id: 'test',
    name: 'Generated',
    assetId: 'test',
    start: 0,
    length,
    offset: spec.aligned ? 13 : 13.25,
    speed,
    reverse,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    channel: spec.mapping,
    channelRight: spec.mappingRight,
  }
  let seed = 1701
  const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1
  const left = new Float32Array(nativeFrames),
    right = new Float32Array(nativeFrames)
  for (let i = 0; i < nativeFrames; i++) {
    switch (signal) {
      case 'noise':
        left[i] = 0.21 * noise() + 0.36 * Math.sin(i * (0.017 + (0.5 * i) / nativeFrames))
        right[i] = 0.16 * noise() + 0.24 * Math.sin(i * (0.091 + (0.28 * i) / nativeFrames))
        break
      case 'quiet':
        left[i] = noise() * 2e-6
        right[i] = noise() * 1e-6
        break
      case 'antiphase':
        left[i] = noise() * 0.7
        right[i] = -left[i]
        break
      case 'sine':
        left[i] = 0.67 * Math.sin((2 * Math.PI * i * 13) / n)
        right[i] = 0.31 * Math.cos((2 * Math.PI * i * 29) / n)
        break
      case 'silence':
        break
      case 'edges':
        left[i] = 0.41 + (i % 2 ? -0.19 : 0.19)
        right[i] = -0.15 + (i % 2 ? 0.65 : -0.65)
        break
      case 'impulses':
        if (i % 1237 === 0) left[i] = 0.71
        if (i % 2179 === 401) right[i] = -0.63
        break
    }
  }
  return { region: { clip, pcm: { rate, channels: mono ? [left] : [left, right] } }, request }
}

export type Difference = {
  cells: number
  amplitude: number
  power: number
  rawDb: number
  display90: number
  display100: number
  display120: number
  display160: number
  silentPeakDb: number
  changed90: number
  peakRgb90: number
  changedPixels90: number
}

// The current spectrogram UI interpolates this RGB ramp and writes a
// Uint8ClampedArray. Compare visible color codes as well as numerical power.
const palette = [
  [10, 12, 20],
  [31, 26, 57],
  [55, 40, 109],
  [106, 59, 150],
  [173, 64, 122],
  [238, 100, 70],
  [255, 180, 92],
  [255, 250, 196],
]
function color(db: number, result: Uint8ClampedArray) {
  const pos = Math.min(1, Math.max(0, (db + 90) / 90)) * (palette.length - 1)
  const low = Math.min(palette.length - 2, Math.floor(pos))
  for (let i = 0; i < 3; i++) {
    const a = palette[low][i],
      b = palette[low + 1][i]
    result[i] = a + (b - a) * (pos - low)
  }
}

export function compare(cpu: Float32Array, gpu: Float32Array): Difference {
  if (cpu.length !== gpu.length || !cpu.length) throw new Error('Inconsistent comparison tile sizes.')
  const diff: Difference = {
    cells: cpu.length,
    amplitude: 0,
    power: 0,
    rawDb: 0,
    display90: 0,
    display100: 0,
    display120: 0,
    display160: 0,
    silentPeakDb: -200,
    changed90: 0,
    peakRgb90: 0,
    changedPixels90: 0,
  }
  const colorA = new Uint8ClampedArray(3),
    colorB = new Uint8ClampedArray(3)
  for (let i = 0; i < cpu.length; i++) {
    const a = cpu[i],
      b = gpu[i]
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('Nonfinite spectral amplitude.')
    const x = 10 ** (a / 20),
      y = 10 ** (b / 20)
    const visible = Math.abs(Math.max(-90, a) - Math.max(-90, b))
    diff.amplitude = Math.max(diff.amplitude, Math.abs(x - y))
    diff.power = Math.max(diff.power, Math.abs(x * x - y * y))
    diff.rawDb = Math.max(diff.rawDb, Math.abs(a - b))
    diff.display90 = Math.max(diff.display90, visible)
    diff.display100 = Math.max(diff.display100, Math.abs(Math.max(-100, a) - Math.max(-100, b)))
    diff.display120 = Math.max(diff.display120, Math.abs(Math.max(-120, a) - Math.max(-120, b)))
    diff.display160 = Math.max(diff.display160, Math.abs(Math.max(-160, a) - Math.max(-160, b)))
    if (visible > 0.05) diff.changed90++
    if (visible > 0) {
      color(a, colorA)
      color(b, colorB)
      const gap = Math.max(
        Math.abs(colorA[0] - colorB[0]),
        Math.abs(colorA[1] - colorB[1]),
        Math.abs(colorA[2] - colorB[2]),
      )
      diff.peakRgb90 = Math.max(diff.peakRgb90, gap)
      if (gap) diff.changedPixels90++
    }
    if (a <= -160) diff.silentPeakDb = Math.max(diff.silentPeakDb, b)
  }
  return diff
}

export function percentile(values: number[], fraction: number) {
  if (!values.length || fraction < 0 || fraction > 1) throw new Error('Invalid percentile sample.')
  const ordered = values.slice().sort((a, b) => a - b)
  return ordered[Math.max(0, Math.ceil(ordered.length * fraction) - 1)]
}

export type Options = {
  sizes: number[]
  widths: number[]
  rows: number
  rounds: number
  memory: number
  channel: TileRequest['channel']
  timestamp: boolean
  check: boolean
  stride: number
  includeSlow: boolean
  quick: boolean
  aligned: boolean
}

export type TimingRow = {
  fft: number
  columns: number
  rows: number
  stride: number
  channel: string
  cpuMs: number
  gpuMs: number
  cpuP90: number
  gpuP90: number
  ratio: number
  cpuCold: number
  gpuCold: number
  warmedRatio: number
  matchedMs: number
  matchedP90: number
  matchedRatio: number
  matchedPeakDb: number
  viewsMs: number
  setupMs: number
  uploadMs: number
  submitMs: number
  waitMs: number
  copyMs: number
  kernelMs: number | null
  uploadBytes: number
  readBytes: number
  deviceBytes: number
  submissions: number
  dispatches: number
  comparison: Difference
}
