import { clamp } from '../../domain'
import type { Range } from '../../model'
import { defaults, hzAt, modes, spectralY, type SpectralSettings } from '../spectrum'
import type { Repair } from './dsp'

export type Band = { lo: number; hi: number }
export type Options = {
  display: SpectralSettings
  floor: number
  mode: Repair['mode']
  strength: number
  band: Band
  transitionHz: number
  edgeMs: number
  sensitivity: number
  protect: number
  seconds: number
}
export const sizes = [256, 512, 1024, 2048, 4096, 8192, 16384]
export const channels = ['power', 'left', 'right', 'mid', 'side'] as const
export const initial: Options = {
  display: defaults,
  floor: -90,
  mode: 'cut',
  strength: 0.8,
  band: { lo: 500, hi: 3000 },
  transitionHz: 12,
  edgeMs: 3,
  sensitivity: 0.5,
  protect: 0.85,
  seconds: 3,
}
const number = (raw: unknown, fallback: number, min: number, max: number) =>
  typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, min, max) : fallback

/** Preferences contain no filenames, identities, source data or selection. */
export function restored(value: unknown): Options {
  if (value === null || typeof value !== 'object') return initial
  const options = value as Partial<Options>
  const display = options.display ?? defaults
  const minHz = number(display.minHz, defaults.minHz, 1, 23999)
  const maxHz = number(display.maxHz, defaults.maxHz, minHz + 1, 24000)
  const lo = number(options.band?.lo, initial.band.lo, 0, 23999)
  const hi = number(options.band?.hi, initial.band.hi, lo + 1, 24000)
  return {
    display: {
      fft: sizes.includes(display.fft) ? display.fft : defaults.fft,
      channel: channels.includes(display.channel) ? display.channel : defaults.channel,
      window: modes.includes(display.window) ? display.window : defaults.window,
      log: typeof display.log === 'boolean' ? display.log : defaults.log,
      minHz,
      maxHz: Math.max(minHz + 1, maxHz),
    },
    band: { lo, hi: Math.max(lo + 1, hi) },
    floor: number(options.floor, initial.floor, -160, -20),
    mode:
      options.mode && ['cut', 'keep', 'denoise', 'click'].includes(options.mode)
        ? options.mode
        : initial.mode,
    strength: number(options.strength, initial.strength, 0, 1),
    sensitivity: number(options.sensitivity, initial.sensitivity, 0, 1),
    protect: number(options.protect, initial.protect, 0, 1),
    transitionHz: number(options.transitionHz, initial.transitionHz, 0, 24000),
    edgeMs: number(options.edgeMs, initial.edgeMs, 0, 200),
    seconds: [1, 3, 6, 12].includes(options.seconds ?? 0) ? options.seconds! : initial.seconds,
  }
}

export function frequencyZoom(settings: SpectralSettings, y: number, factor: number): SpectralSettings {
  const convert = settings.log ? Math.log : (v: number) => v
  const inverse = settings.log ? Math.exp : (v: number) => v
  const bound = convert(24000),
    floor = convert(1)
  const center = convert(hzAt(settings, y))
  const span = clamp(
    (convert(settings.maxHz) - convert(settings.minHz)) / factor,
    settings.log ? 0.001 : 2,
    bound - floor,
  )
  const high = clamp(center + y * span, floor + span, bound)
  const minHz = clamp(Math.round(inverse(high - span)), 1, 23999)
  return { ...settings, minHz, maxHz: clamp(Math.round(inverse(high)), minHz + 1, 24000) }
}

export function localSelection(clip: Range, range?: Range): Range {
  const length = clip.end - clip.start
  return range
    ? { start: clamp(range.start - clip.start, 0, length), end: clamp(range.end - clip.start, 0, length) }
    : { start: 0, end: length }
}

export function rectangle(display: SpectralSettings, start: number, end: number, range: Range, band: Band) {
  const duration = end - start
  const lo = clamp((range.start - start) / duration, 0, 1),
    hi = clamp((range.end - start) / duration, 0, 1)
  const top = clamp(spectralY(display, band.hi), 0, 1),
    bottom = clamp(spectralY(display, band.lo), 0, 1)
  if (duration <= 0 || hi <= lo || bottom <= top) return
  return {
    left: lo * 100 + '%',
    width: (hi - lo) * 100 + '%',
    top: top * 100 + '%',
    height: (bottom - top) * 100 + '%',
  }
}
