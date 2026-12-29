import { RATE } from '../model'

export const pictureRates = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const
export function timebase(rate: number) {
  for (const value of pictureRates) {
    const base = Math.round(value)
    const fractional = !Number.isInteger(value)
    const n = fractional ? 1000 * base : base
    const d = fractional ? 1001 : 1
    if (rate === value || rate === n / d)
      return { rate: value, base, n, d, canDrop: fractional && (base === 30 || base === 60) }
  }
  throw Error('Choose a supported picture rate.')
}
function labels(rate: number, drop: boolean) {
  const { base, canDrop } = timebase(rate)
  if (drop && !canDrop) throw Error('Drop-frame labels require 29.97 or 59.94 fps.')
  return { base, skip: drop ? base / 15 : 0 }
}
function integer(n: number) {
  if (!Number.isSafeInteger(n)) throw Error('Choose a whole frame within the supported timeline.')
  return BigInt(n)
}
function safe(n: bigint) {
  const value = Number(n)
  if (!Number.isSafeInteger(value)) throw Error('Time lies beyond the supported timeline.')
  return value
}
/** Round once, with the same half-tie convention as Math.round, including
 * negative edit-list offsets. Intermediate products are exact integers. */
function rounded(n: bigint, d: bigint) {
  return n < 0n ? -((-n + (d - 1n) / 2n) / d) : (n + d / 2n) / d
}

/** Count actual picture frames. Drop-frame removes labels, never frames.
 * A colon is accepted for EDLs with an explicit DROP FRAME header. */
export function parseCode(text: string, rate: number, drop = false): number {
  const { base, skip } = labels(rate, drop)
  const groups = /^(\d{2,6}):(\d{2}):(\d{2})([:;])(\d{2})$/.exec(text.trim())
  if (!groups) throw Error('Enter hours, minutes, seconds and frames, for example 01:00:00:00.')
  const [, h, m, s, separator, f] = groups
  if (separator === ';' && !drop)
    throw Error('This label uses a semicolon. Select drop-frame timecode or correct the separator.')
  if (+m >= 60 || +s >= 60 || +f >= base) throw Error('Invalid timecode for ' + rate + ' fps.')
  if (skip && +m % 10 && +s === 0 && +f < skip)
    throw Error('This timecode label is skipped at a drop-frame minute.')
  const minutes = +h * 60 + +m
  return (minutes * 60 + +s) * base + +f - skip * (minutes - Math.floor(minutes / 10))
}

export function formatCode(pictureFrame: number, rate: number, drop = false): string {
  const { base, skip } = labels(rate, drop)
  if (!Number.isSafeInteger(pictureFrame) || pictureFrame < 0) throw Error('Timecode cannot precede zero.')
  const ten = base * 600 - skip * 9
  const minute = base * 60 - skip
  const count =
    Math.floor(pictureFrame / ten) * 9 + Math.max(0, Math.floor(((pictureFrame % ten) - skip) / minute))
  const label = pictureFrame + count * skip
  const seconds = Math.floor(label / base)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':') +
    (drop ? ';' : ':') +
    pad(label % base)
  )
}

/** The origin is the absolute picture frame at arrangement sample zero. */
export function toSamples(pictureFrame: number, rate: number, origin = 0): number {
  const { n, d } = timebase(rate)
  return safe(rounded((integer(pictureFrame) - integer(origin)) * BigInt(d * RATE), BigInt(n)))
}
export function toPicture(frame: number, rate: number, origin = 0): number {
  const { n, d } = timebase(rate)
  return safe(integer(origin) + rounded(integer(frame) * BigInt(n), BigInt(d * RATE)))
}

function sampleRate(rate: number) {
  if (!Number.isSafeInteger(rate) || rate < 1 || rate > 1536000) throw Error('Invalid source sample rate.')
  return BigInt(rate)
}
/** BWF TimeReference is a native sample count since midnight. Retain the
 * fractional-rate origin until the last conversion to the file clock. */
export function toBwf(frame: number, sourceRate: number, rate: number, origin = 0) {
  const { n, d } = timebase(rate)
  const numerator = (integer(frame) * BigInt(n) + integer(origin) * BigInt(RATE * d)) * sampleRate(sourceRate)
  if (numerator < 0n) throw Error('A BWF reference cannot precede midnight.')
  return safe(rounded(numerator, BigInt(n * RATE)))
}
export function fromBwf(reference: string | number, sourceRate: number, rate: number, origin = 0) {
  if (typeof reference === 'number') integer(reference)
  if (!/^\d{1,20}$/.test(String(reference)) || BigInt(reference) > 0xffffffffffffffffn)
    throw Error('Invalid BWF time reference.')
  const { n, d } = timebase(rate),
    sr = sampleRate(sourceRate)
  const numerator = (BigInt(reference) * BigInt(n) - integer(origin) * sr * BigInt(d)) * BigInt(RATE)
  return safe(rounded(numerator, sr * BigInt(n)))
}
