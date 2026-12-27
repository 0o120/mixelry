import type { Instrument, Zone } from '../model'
import { nativeChannel } from '../channels'
import type { Source, SourceMap } from './pages'
import { bound, gain } from './math'

const PHASES = 64,
  TAPS = 48
export const PREVIEW_PHASES = PHASES
export const PREVIEW_TAPS = TAPS
const banks = new Map<number, Float32Array>()
const pitchBanks: Float32Array[] = []
const windows = new Float64Array(TAPS * (PHASES / 2 + 1))
export const SAMPLE_TABLE_BYTES = 65 * TAPS * (PHASES + 1) * 4 + windows.byteLength
for (let p = 0; p <= PHASES / 2; p++) {
  for (let k = 0; k < TAPS; k++) {
    const x = Math.PI * (k - TAPS / 2 + 1 - p / PHASES)
    const w = 0.42 + 0.5 * Math.cos((2 * x) / TAPS) + 0.08 * Math.cos((4 * x) / TAPS)
    windows[p * TAPS + k] = x === 0 ? 0 : w / x
  }
}

/** Sampler voices use a compact interpolation filter. Playback much faster
 * than the native sample rate selects progressively narrower bands. */
export function bank(index: number) {
  const cached = banks.get(index)
  if (cached) return cached
  const table = new Float32Array(TAPS * (PHASES + 1))
  const cutoff = 0.9 / 2 ** (index / 4)
  // Opposite phases mirror in time. Rotate the sinusoid across one row,
  // sharing the Blackman window and denominator across all cutoffs.
  const step = Math.PI * cutoff,
    ds = Math.sin(step),
    dc = Math.cos(step)
  for (let p = 0; p <= PHASES / 2; p++) {
    const angle = step * (1 - TAPS / 2 - p / PHASES)
    let sin = Math.sin(angle),
      cos = Math.cos(angle)
    const base = p * TAPS
    let sum = 0
    for (let k = 0; k < TAPS; k++) {
      const v = p === 0 && k === TAPS / 2 - 1 ? cutoff : sin * windows[base + k]
      sum += v
      table[base + k] = v
      const next = sin * dc + cos * ds
      cos = cos * dc - sin * ds
      sin = next
    }
    for (let k = 0; k < TAPS; k++) {
      const i = base + k
      table[i] /= sum
      if (p !== PHASES / 2) table[table.length - 1 - i] = table[i]
    }
  }
  banks.set(index, table)
  return table
}

/** Build before playback. One cutoff for each semitone up to four
 * octaves, with coarser spacing beyond. The scrubber shares overlapping
 * kernels. An incoming pitch bend never prepares a filter in process(). */
export function prepareSampler() {
  if (pitchBanks.length) return
  for (let i = 0; i <= 48; i++) pitchBanks.push(bank(i / 3))
  for (let i = 17; i <= 32; i++) pitchBanks.push(bank(i))
}
function cutoff(ratio: number) {
  if (ratio <= 1) return pitchBanks[0]
  const octaves = Math.log2(ratio)
  const bin = ratio <= 16 ? Math.ceil(12 * octaves - 1e-9) : 32 + Math.ceil(4 * octaves - 1e-9)
  return pitchBanks[Math.min(bin, pitchBanks.length - 1)]
}

export type Region = {
  left: Float32Array
  right: Float32Array
  start: number
  end: number
  loop: number
  loopEnd: number
  speed: number
  group: number
  gain: number
  panL: number
  panR: number
  min: number
  max: number
  robin: number
  filter: Float32Array
  filterRatio: number
}

export class SampleMap {
  private readonly pitches: Region[][] = Array.from({ length: 128 }, () => [])
  constructor(instrument: Instrument, sources: SourceMap, outputRate: number, tune: number) {
    prepareSampler()
    const zones: Zone[] = instrument.zones?.length
      ? instrument.zones
      : instrument.assetId
        ? [{ assetId: instrument.assetId, root: instrument.params.root ?? 60, low: 0, high: 127 }]
        : []
    for (const zone of zones) {
      const source = sources[zone.assetId]
      if (source) this.add(zone, source, outputRate, tune)
    }
    for (const regions of this.pitches) regions.sort((a, b) => a.robin - b.robin)
  }
  private add(zone: Zone, source: Source, rate: number, tune: number) {
    if (source.stream)
      throw new Error('For sampler playback, trim and bounce a short region of this long source first.')
    const count = source.channels.length
    const left = source.channels[nativeChannel(zone, 0, count)],
      right = source.channels[nativeChannel(zone, 1, count)]
    if (
      !left ||
      !right ||
      (zone.channelRight != null &&
        (zone.channel == null || zone.channel === zone.channelRight || zone.channelRight >= count))
    ) {
      throw new RangeError('The sample zone refers to an unavailable channel pair.')
    }
    const start = Math.round(bound(zone.offset ?? 0, 0, left.length))
    const end = Math.round(bound(zone.end ?? left.length, start, left.length))
    const loop = Math.round(bound(zone.loopStart ?? start, start, end))
    const loopEnd = Math.round(bound(zone.loopEnd ?? loop, loop, end))
    const cents = tune + bound(zone.tune ?? 0, -12000, 12000)
    const pan = bound(zone.pan ?? 0, -1, 1)
    for (let pitch = Math.ceil(bound(zone.low, 0, 127)); pitch <= Math.min(zone.high, 127); pitch++) {
      const speed = source.rate * 2 ** ((pitch - bound(zone.root, 0, 127) + cents / 100) / 12)
      this.pitches[pitch].push({
        left,
        right,
        start,
        end,
        loop,
        loopEnd,
        speed,
        group: zone.group ?? 0,
        gain: gain(zone.gainDb ?? 0),
        robin: zone.roundRobin ?? 0,
        panL: 1 - Math.max(0, pan),
        panR: 1 + Math.min(0, pan),
        min: zone.minVelocity ?? 1,
        max: zone.maxVelocity ?? 127,
        filter: cutoff(speed / rate),
        filterRatio: speed / rate,
      })
    }
  }
  pick(pitch: number, velocity: number, variant: number): Region | undefined {
    const list = this.pitches[pitch]
    let count = 0
    if (!list) return
    for (let i = 0; i < list.length; i++) {
      const z = list[i]
      if (velocity >= z.min && velocity <= z.max) count++
    }
    if (!count) return
    let index = variant % count
    for (let i = 0; i < list.length; i++) {
      const z = list[i]
      if (velocity >= z.min && velocity <= z.max && index-- === 0) return z
    }
  }
}

export function readZone(
  region: Region,
  time: number,
  speedRatio: number,
  l: Float64Array,
  r: Float64Array,
  i: number,
  a: number,
  b: number,
) {
  const { start, end, left, right, loop, loopEnd } = region
  a *= region.panL
  b *= region.panR
  let pos = start + region.speed * time
  if (speedRatio === 1 && Math.abs(pos - Math.round(pos)) < 1e-7) pos = Math.round(pos)
  const looping = loopEnd > loop
  const wrapped = looping && pos >= loopEnd
  if (wrapped) pos = loop + ((pos - loop) % (loopEnd - loop))
  if (pos >= end || pos < start) return
  const nearest = Math.round(pos)
  if (speedRatio === 1 && Math.abs(nearest - pos) < 1e-7 && nearest < end) {
    l[i] += left[nearest] * a
    r[i] += right[nearest] * b
    return
  }
  if (speedRatio !== region.filterRatio) {
    region.filter = cutoff(speedRatio)
    region.filterRatio = speedRatio
  }
  const filter = region.filter
  const whole = Math.floor(pos),
    phase = (pos - whole) * PHASES
  const first = whole + 1 - TAPS / 2,
    bin = Math.floor(phase),
    blend = phase - bin
  let x = 0,
    y = 0
  if (first >= (wrapped ? loop : start) && first + TAPS <= (looping ? loopEnd : end)) {
    const base = bin * TAPS
    if (!blend) {
      for (let k = 0; k < TAPS; k++) {
        const weight = filter[base + k]
        x += left[first + k] * weight
        y += right[first + k] * weight
      }
    } else {
      for (let k = 0; k < TAPS; k++) {
        const t = base + k
        const weight = filter[t] + (filter[t + TAPS] - filter[t]) * blend
        x += left[first + k] * weight
        y += right[first + k] * weight
      }
    }
  } else {
    for (let k = 0; k < TAPS; k++) {
      let index = first + k
      if (looping && index >= loopEnd) index = loop + ((index - loop) % (loopEnd - loop))
      else if (wrapped && index < loop) index = loopEnd - 1 - ((loop - 1 - index) % (loopEnd - loop))
      if (index < start || index >= end) continue
      const t = bin * TAPS + k
      const weight = filter[t] + (filter[t + TAPS] - filter[t]) * blend
      x += left[index] * weight
      y += right[index] * weight
    }
  }
  l[i] += x * a
  r[i] += y * b
}
