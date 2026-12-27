import type { Marker, Song } from '../model'
import { clean, code, readText } from './common'

export type WaveCue = { frame: number; name: string; end?: number }
const MAX_CUES = 4096
export const CUE_BUDGET = 2 * 1024 * 1024

/** Convert project markers into source-local sample offsets at the output rate. */
export function printedCues(song: Song, start: number, end: number, outputRate: number) {
  const zero = Math.round((start * outputRate) / song.rate)
  const local = (frame: number) => Math.round((frame * outputRate) / song.rate) - zero
  const points: WaveCue[] = []
  for (const marker of song.markers) {
    if (marker.frame >= end || (marker.frame < start && (marker.end === undefined || marker.end <= start)))
      continue
    const frame = local(Math.max(start, marker.frame))
    const stop = marker.end !== undefined ? local(Math.min(marker.end, end)) : 0
    if (frame >= local(end)) continue
    points.push({ frame, name: clean(marker.name, 128), ...(stop > frame ? { end: stop } : {}) })
  }
  return points.sort((a, b) => a.frame - b.frame)
}

/** Build cue and associated-data chunks. Region lengths use the ltxt
 * record. Label text is zero-terminated and aligned to an even boundary. */
export function waveCueData(cues?: WaveCue[]) {
  if (!cues?.length) return new Uint8Array()
  if (cues.length > MAX_CUES)
    throw new Error('WAV supports up to 4,096 embedded markers here. Choose a shorter range.')
  const encoder = new TextEncoder()
  const names = cues.map((cue, i) => encoder.encode((clean(cue.name, 128) || 'Marker ' + (i + 1)) + '\0'))
  const labels = names.reduce(
    (bytes, text, i) => bytes + 12 + text.length + (text.length & 1) + (cues[i].end !== undefined ? 28 : 0),
    0,
  )
  if (labels > CUE_BUDGET - 4) throw new Error('WAV marker labels exceed 2 MiB. Shorten their names.')
  const base = 12 + 24 * cues.length
  const bytes = new Uint8Array(base + 12 + labels)
  const view = new DataView(bytes.buffer)
  const tag = (p: number, id: string) => bytes.set(encoder.encode(id), p)
  const number = (p: number, value: number) => view.setUint32(p, value, true)
  tag(0, 'cue ')
  number(4, base - 8)
  number(8, cues.length)
  tag(base, 'LIST')
  number(base + 4, labels + 4)
  tag(base + 8, 'adtl')
  let pos = base + 12
  for (const [i, cue] of cues.entries()) {
    if (!Number.isSafeInteger(cue.frame) || cue.frame < 0 || cue.frame > 0xffffffff)
      throw new Error(
        'Marker position exceeds the WAV cue range. Disable embedded markers or use a shorter range.',
      )
    const p = 12 + i * 24
    number(p, i + 1)
    number(p + 4, cue.frame)
    tag(p + 8, 'data')
    number(p + 20, cue.frame)
    const name = names[i]
    tag(pos, 'labl')
    number(pos + 4, 4 + name.length)
    number(pos + 8, i + 1)
    bytes.set(name, pos + 12)
    pos += 12 + name.length + (name.length & 1)
    if (cue.end !== undefined) {
      const length = cue.end - cue.frame
      if (!Number.isSafeInteger(length) || length <= 0 || length > 0xffffffff)
        throw new Error('Marker region exceeds the WAV cue length range.')
      tag(pos, 'ltxt')
      number(pos + 4, 20)
      number(pos + 8, i + 1)
      number(pos + 12, length)
      tag(pos + 16, 'rgn ')
      pos += 28
    }
  }
  return bytes
}

export class CueReader {
  private positions = new Map<number, number>()
  private names = new Map<number, string>()
  private lengths = new Map<number, number>()
  cues(data: Uint8Array, little: boolean) {
    if (data.length < 4) return
    const view = new DataView(data.buffer, data.byteOffset, data.length)
    const count = Math.min(MAX_CUES, view.getUint32(0, little))
    for (let i = 0; i < count && 28 + i * 24 <= data.length; i++) {
      const base = 4 + i * 24
      if (code(data, base + 8) !== 'data' || this.positions.size >= MAX_CUES) continue
      this.positions.set(view.getUint32(base, little), view.getUint32(base + 20, little))
    }
  }
  labels(data: Uint8Array, little: boolean) {
    const view = new DataView(data.buffer, data.byteOffset, data.length)
    for (let p = 4; p + 12 <= data.length;) {
      const size = view.getUint32(p + 4, little)
      if (p + 8 + size > data.length) break
      const key = view.getUint32(p + 8, little)
      if (code(data, p) === 'labl' && size > 4 && this.names.size < MAX_CUES)
        this.names.set(key, readText(data.subarray(p + 12, p + 8 + size)).slice(0, 128))
      else if (code(data, p) === 'ltxt' && size >= 8 && this.lengths.size < MAX_CUES)
        this.lengths.set(key, view.getUint32(p + 12, little))
      p += 8 + size + (size & 1)
    }
  }
  metadata(target: Record<string, string>, frames: number) {
    const points: WaveCue[] = []
    for (const [id, frame] of this.positions) {
      if (frame >= frames) continue
      const end = Math.min(frames, frame + (this.lengths.get(id) ?? 0))
      points.push({ frame, name: this.names.get(id) || 'Marker ' + id, ...(end > frame ? { end } : {}) })
    }
    if (points.length) {
      target.cueFrames = points.map((point) => point.frame).join(',')
      target.cues = JSON.stringify(points)
    }
  }
}

export function sourceMarkers(
  metadata: Record<string, string> | undefined,
  sourceRate: number,
  songRate: number,
  start: number,
): Marker[] {
  if (!metadata?.cues) return []
  try {
    const entries: unknown = JSON.parse(metadata.cues)
    if (!Array.isArray(entries) || entries.length > MAX_CUES) return []
    return entries
      .filter(
        (point) =>
          point &&
          Number.isSafeInteger(point.frame) &&
          point.frame >= 0 &&
          point.frame <= 0xffffffff &&
          typeof point.name === 'string',
      )
      .map((point) => {
        const frame = start + Math.round((point.frame * songRate) / sourceRate)
        const end =
          Number.isSafeInteger(point.end) && point.end <= 0xffffffff
            ? start + Math.round((point.end * songRate) / sourceRate)
            : undefined
        return {
          id: crypto.randomUUID(),
          name: clean(point.name, 128),
          frame,
          ...(end && end > frame ? { end } : {}),
        }
      })
  } catch {
    return []
  }
}
