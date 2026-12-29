import type { Asset } from '../model'
import { formatCode, timebase } from './timecode'

export type AdrClock = { rate: number; drop: boolean; origin: number }
export type AdrLink = { id: string; trackId: string; clipId: string; assetId: string }
export type AdrTake = AdrLink & { rating: number }
export type AdrLine = {
  id: string
  code: string
  actor: string
  character: string
  text: string
  start: number
  end: number
  takes: AdrTake[]
  approved?: string
}
export type Spot = AdrLink & { frame: number; source: number }
export type AdrSheet = AdrClock & { lines: AdrLine[]; spots?: Spot[] }
export const MAX_LINES = 10000
export const MAX_TAKES = 256
export const MAX_SPOTS = 10000

function valid(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error('Invalid dialogue sheet (' + reason + ').')
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !value.includes('\0')
}
function key(value: unknown) {
  return (
    text(value, 256) &&
    !!value.trim() &&
    !/[\\/]/.test(value) &&
    !['.', '..', '__proto__', 'prototype', 'constructor'].includes(value) &&
    Array.from(value).every((c) => c.charCodeAt(0) >= 32)
  )
}
function frame(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1e12
}
export function validateClock(clock: AdrClock) {
  valid(clock && typeof clock.drop === 'boolean' && frame(clock.origin), 'clock')
  timebase(clock.rate)
  valid(formatCode(clock.origin, clock.rate, clock.drop).length <= 15, 'origin')
}

/** Asset identity stays authoritative even if a later edit removed, moved,
 * replaced or froze the original clip. Missing links are shown for review.
 * Approval may only reference a specific take of this exact line. */
export function validateAdr(song: { adr?: AdrSheet }, assets: Record<string, Asset>) {
  const sheet = song.adr
  if (sheet === undefined) return
  validateClock(sheet)
  valid(Array.isArray(sheet.lines) && sheet.lines.length <= MAX_LINES, 'line count')
  valid(
    sheet.spots === undefined || (Array.isArray(sheet.spots) && sheet.spots.length <= MAX_SPOTS),
    'effect count',
  )
  const ids = new Set<string>()
  function unique(id: string) {
    valid(key(id) && !ids.has(id), 'duplicate or invalid ID')
    ids.add(id)
  }
  function link(item: AdrLink) {
    valid(item && key(item.trackId) && key(item.clipId), 'clip reference')
    unique(item.id)
    const ref = item.assetId
    valid(
      typeof ref === 'string' &&
        /^[a-f0-9]{64}$/.test(ref) &&
        Object.hasOwn(assets, ref) &&
        assets[ref].channels > 0,
      'audio source',
    )
    return assets[ref]
  }
  for (const line of sheet.lines) {
    valid(
      line &&
        text(line.code, 128) &&
        line.code.trim() &&
        text(line.actor, 256) &&
        text(line.character, 256) &&
        line.character.trim() &&
        text(line.text, 8192),
      'line',
    )
    unique(line.id)
    valid(frame(line.start) && frame(line.end) && line.start < line.end, 'line timing')
    valid(Array.isArray(line.takes) && line.takes.length <= MAX_TAKES, 'take count')
    const clips = new Set<string>()
    for (const take of line.takes) {
      link(take)
      valid(!clips.has(take.clipId), 'duplicate take clip')
      clips.add(take.clipId)
      valid(Number.isInteger(take.rating) && take.rating >= 0 && take.rating <= 5, 'rating')
    }
    valid(line.approved === undefined || line.takes.some((t) => t.id === line.approved), 'approval')
  }
  for (const spot of sheet.spots ?? []) {
    const asset = link(spot)
    valid(
      frame(spot.frame) && Number.isFinite(spot.source) && spot.source >= 0 && spot.source < asset.frames,
      'effect sync point',
    )
  }
}
