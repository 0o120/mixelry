import { clamp } from '../domain'
import { RATE, type Job } from '../model'
import { view, type Region } from './read'
import { Spectrum, type WindowType } from './fft'
import { stereoClip } from '../channels'

export type SpectralSettings = {
  fft: number
  window: WindowType
  minHz: number
  maxHz: number
  log: boolean
  channel: 'power' | 'left' | 'right' | 'mid' | 'side'
}
export type Tile = SpectralSettings & {
  columns: number
  rows: number
  from: number
  to: number
  stride: number
  values: Float32Array
}
export const modes: WindowType[] = ['Hann', 'Blackman', 'Hamming', 'Rectangular']
export const defaults: SpectralSettings = {
  fft: 2048,
  window: 'Hann',
  minHz: 20,
  maxHz: 20000,
  log: true,
  channel: 'power',
}
export function hzAt(settings: SpectralSettings, y: number) {
  const { minHz, maxHz, log } = settings
  return log ? Math.max(1, minHz) * (maxHz / Math.max(1, minHz)) ** (1 - y) : maxHz - (maxHz - minHz) * y
}
export function spectralY(settings: SpectralSettings, hz: number) {
  const { minHz, maxHz, log } = settings
  return log
    ? 1 - Math.log(hz / Math.max(1, minHz)) / Math.log(maxHz / Math.max(1, minHz))
    : (maxHz - hz) / (maxHz - minHz)
}
export type TileRequest = SpectralSettings & { from: number; to: number; columns: number; rows: number }
export async function spectrum(region: Region, request: TileRequest, job: Job = {}): Promise<Tile> {
  const { from, to, rows, columns, fft: n, window, channel } = request
  if (
    rows < 1 ||
    columns < 1 ||
    rows * columns > 2 ** 21 ||
    n < 64 ||
    n > 32768 ||
    to <= from ||
    request.maxHz <= request.minHz
  )
    throw Error('Choose a valid analysis window and frequency range.')
  const sp = new Spectrum(n, window),
    bins = new Float64Array(n / 2 + 1)
  const out = new Float32Array(rows * columns)
  const stride = (to - from) / columns
  const bands = Array.from({ length: rows }, (_, y) => {
    const low = clamp(Math.round((hzAt(request, (y + 1) / rows) * n) / RATE), 0, n / 2)
    const high = clamp(Math.round((hzAt(request, y / rows) * n) / RATE), low + 1, n / 2 + 1)
    return { low, high }
  })
  const count = region.pcm.stream?.channels ?? region.pcm.channels.length
  const both = channel !== 'left' && channel !== 'right' && stereoClip(region.clip, count)
  const size = Math.max(1, Math.min(96, Math.floor(262144 / stride)))
  for (let start = 0; start < columns; start += size) {
    job.signal?.throwIfAborted()
    const width = Math.min(size, columns - start)
    const base = Math.round(from + (start + 0.5) * stride - n / 2)
    const length = Math.ceil((width - 1) * stride) + n + 2
    const left = await view(region, base, length, RATE, channel === 'right' ? 1 : 0)
    const right = both ? await view(region, base, length, RATE, 1) : left
    if (channel === 'mid' || channel === 'side') {
      const sign = channel === 'mid' ? 1 : -1
      for (let i = 0; i < length; i++) left[i] = 0.5 * (left[i] + sign * right[i])
    }
    for (let j = 0; j < width; j++) {
      const column = start + j,
        offset = Math.round(from + (column + 0.5) * stride - n / 2) - base
      bins.fill(0)
      sp.transform(left, offset)
      if (both && channel === 'power') {
        sp.addPower(bins, 0.5)
        sp.transform(right, offset)
        sp.addPower(bins, 0.5)
      } else sp.addPower(bins)
      for (let row = 0; row < rows; row++) {
        const { low, high } = bands[row]
        let peak = 0
        for (let k = low; k < high; k++) peak = Math.max(peak, bins[k])
        out[row * columns + column] = 10 * Math.log10(Math.max(1e-20, peak))
      }
    }
    job.progress?.((start + width) / columns)
  }
  return { ...request, values: out, stride }
}

export { repairPlane, type Repair } from './spectral/dsp'
export { repair } from './spectral/engine'
