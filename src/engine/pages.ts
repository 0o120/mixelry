import type { AudioClip, Range, Song } from '../model'
import type { StreamSource } from '../media/types'
import { SegmentList } from './math'

/** Only this metadata crosses into the worklet. Blobs and header parsing
 * remain in the feeder. Decimated peak previews are never used as audio.
 */
export type PageInfo = Pick<StreamSource, 'id' | 'frames' | 'channels' | 'blockSize'>
export type Source = { rate: number; channels: Float32Array[]; stream?: PageInfo }
export type SourceMap = Record<string, Source>
export type PageKey = { id: string; index: number }
export type Page = PageKey & { channels: Float32Array[] }
export type StreamStats = {
  bytes: number
  limit: number
  blocks: number
  evictions: number
  underruns: number
  missingFrames: number
  resampleSimdFrames: number
  resampleWasmFrames: number
  resampleJsFrames: number
}

type Entry = Page & {
  prev?: Entry
  next?: Entry
  bytes: number
}
export type EntryMap = Map<number, Entry>
export const DEFAULT_CACHE_BYTES = 64 * 1024 * 1024
// At the standard mono block size this already represents 256 MiB.
// Bound request metadata too, including hostile jumps between warp pins.
const MAX_PAGE_KEYS = 4096
export class PageWindowTooWide extends RangeError {
  constructor() {
    super('Source window exceeds the audio page cache. Shorten the range or reduce the warp speed.')
  }
}

/** Intrusive LRU. Touching a resident page during render does not create
 * map entries or short-lived key strings. Feed and eviction happen on
 * posted messages, outside process(). */
export class PageCache {
  readonly stats: StreamStats = {
    bytes: 0,
    limit: DEFAULT_CACHE_BYTES,
    blocks: 0,
    evictions: 0,
    underruns: 0,
    missingFrames: 0,
    resampleSimdFrames: 0,
    resampleWasmFrames: 0,
    resampleJsFrames: 0,
  }
  private readonly entries = new Map<string, EntryMap>()
  private first?: Entry
  private last?: Entry
  recycle?: (page: Page) => void
  pages(id: string): EntryMap {
    let map = this.entries.get(id)
    if (!map) {
      map = new Map()
      this.entries.set(id, map)
    }
    return map
  }
  contains(id: string, index: number) {
    return this.entries.get(id)?.has(index) ?? false
  }
  /** Before a seek batch arrives, protect held neighbors that the feeder
   * will skip. A false result means an eviction crossed the request. */
  refresh(pages: readonly PageKey[]) {
    let intact = true
    for (let i = 0; i < pages.length; i++) {
      const key = pages[i]
      const entry = this.entries.get(key.id)?.get(key.index)
      if (entry) this.touch(entry)
      else intact = false
    }
    return intact
  }
  private unlink(e: Entry) {
    if (e.next) e.next.prev = e.prev
    if (e.prev) e.prev.next = e.next
    if (this.first === e) this.first = e.next
    if (this.last === e) this.last = e.prev
    e.next = e.prev = undefined
  }
  touch(e: Entry) {
    if (this.first === e) return
    if (e.next || e.prev) this.unlink(e)
    e.next = this.first
    if (this.first) this.first.prev = e
    this.first = e
    this.last ??= e
  }
  private evict(e: Entry) {
    this.unlink(e)
    this.entries.get(e.id)?.delete(e.index)
    this.stats.bytes -= e.bytes
    this.stats.blocks--
    this.stats.evictions++
    this.recycle?.({ id: e.id, index: e.index, channels: e.channels })
  }
  remove(id: string) {
    const map = this.entries.get(id)
    if (map) for (const entry of map.values()) this.evict(entry)
    this.entries.delete(id)
  }
  limit(bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 1) throw new RangeError('Invalid audio cache size')
    this.stats.limit = bytes
    while (this.last && this.stats.bytes > bytes) this.evict(this.last)
  }
  feed(id: string, index: number, channels: Float32Array[]) {
    const map = this.pages(id)
    const existing = map.get(index)
    if (existing) {
      this.touch(existing)
      return
    }
    // A short terminal block may reuse a larger allocation. Count backing
    // storage, including the unexposed end of a view.
    const buffers = new Set(channels.map((plane) => plane.buffer))
    let bytes = 0
    for (const buffer of buffers) bytes += buffer.byteLength
    if (!bytes || bytes > this.stats.limit) throw new RangeError('A source block exceeds the audio cache')
    while (this.last && this.stats.bytes + bytes > this.stats.limit) this.evict(this.last)
    const entry: Entry = { id, index, channels, bytes }
    this.stats.bytes += bytes
    this.stats.blocks++
    this.touch(entry)
    map.set(index, entry)
  }
}

/** A warped clip is piecewise linear between its anchors. Its native source
 * support over [from, to) can be bounded at the endpoints plus internal
 * anchors, including reverse playback. */
export function sourceAt(clip: AudioClip, position: number, rateRatio: number, interval = 1): number {
  if (clip.reverse) position = clip.length - interval - position
  const warp = clip.warp
  if (warp && warp.length > 1) {
    let a = 0,
      b = warp.length - 1
    while (b > a + 1) {
      const m = (a + b) >>> 1
      if (warp[m].frame <= position) a = m
      else b = m
    }
    const start = warp[a],
      end = warp[b]
    return start.source + (end.source - start.source) * ((position - start.frame) / (end.frame - start.frame))
  }
  return clip.offset + position * clip.speed * rateRatio
}

/** Mirror a half-open interval about its last output sample. The public
 * project-time sourceAt convention remains one 48 kHz frame. For a native
 * copy, quantize one absolute reflection anchor instead of rounding each
 * subclip's duration. Opposite sides of an edit share that same anchor.
 * Preserve intentional fractional slips and nonuniform warp positions. */
export function reverseInterval(clip: AudioClip, native: number, project: number, output: number) {
  const interval = project / output
  if (!clip.reverse || interval === 1 || native !== output || clip.speed !== 1) return interval
  let offset = clip.offset
  if (clip.warp && clip.warp.length > 1) {
    const points = clip.warp
    offset = points[0].source - points[0].frame / interval
    for (const pin of points) {
      if (Math.abs(pin.source - offset - pin.frame / interval) > 1e-7) return interval
    }
  }
  const projectOffset = offset * interval
  if (
    Math.abs(projectOffset - Math.round(projectOffset)) >
    Math.max(1e-7, Math.abs(projectOffset) * Number.EPSILON * 8)
  )
    return interval
  const anchor = ((clip.start + clip.length + Math.round(projectOffset)) * output) / project
  return interval * (1 + (anchor - Math.round(anchor)))
}

type Region = {
  start: number
  end: number
  clip: AudioClip
  stream: PageInfo
  ratio: number
  pad: number
  margin: number
  interval: number
}
// Bounds shared by the host's page planner and the realtime grain reader.
export const STRETCH_HOP_SECONDS = 0.018
export const STRETCH_SEARCH_SECONDS = 0.011

export class PagePlan {
  readonly streams = new Map<string, PageInfo>()
  private readonly clips: SegmentList<Region>
  constructor(song: Song, sources: SourceMap, outputRate: number, stretchPreview?: ReadonlySet<string>) {
    const regions: Region[] = []
    for (const track of song.tracks) {
      if (track.muted) continue
      for (const clip of track.clips) {
        if (clip.kind !== 'audio' || clip.muted) continue
        const source = sources[clip.assetId]
        const stream = source?.stream
        if (!stream) continue
        this.streams.set(stream.id, stream)
        const direct =
          source.rate === outputRate &&
          outputRate === song.rate &&
          clip.speed === 1 &&
          !clip.warp?.length &&
          Number.isInteger(clip.offset)
        const preview = stretchPreview?.has(clip.id)
        regions.push({
          start: clip.start,
          end: clip.start + clip.length,
          clip,
          stream,
          ratio: source.rate / song.rate,
          pad: preview
            ? Math.ceil(source.rate * (2 * STRETCH_HOP_SECONDS + STRETCH_SEARCH_SECONDS)) + 36
            : direct
              ? 0
              : 385,
          margin: preview ? Math.ceil(song.rate * STRETCH_HOP_SECONDS) : 0,
          interval: reverseInterval(clip, source.rate, song.rate, outputRate),
        })
      }
    }
    this.clips = new SegmentList(regions)
  }
  /** Include both sides of a loop seam, even when a compensated future
   * read begins beyond the first wrap. A short loop only needs one copy. */
  playback(frame: number, frames: number, loop?: Range, cache?: PageCache, firstOnly = false): PageKey[] {
    if (!loop || loop.end <= loop.start || frame + frames <= loop.end) {
      return this.required(frame, frames, cache, firstOnly)
    }
    const width = loop.end - loop.start
    if (frame >= loop.end) frame = loop.start + ((frame - loop.end) % width)
    const before = Math.min(frames, loop.end - frame)
    const prior = this.required(frame, before, cache, firstOnly)
    if (before >= frames || (firstOnly && prior.length)) return prior
    const later = this.required(loop.start, Math.min(width, frames - before), cache, firstOnly)
    if (!prior.length) return later
    if (!later.length) return prior
    const seen = new Set(prior.map((p) => p.id + '/' + p.index))
    for (const page of later) if (!seen.has(page.id + '/' + page.index)) prior.push(page)
    return prior
  }
  required(frame: number, frames: number, cache?: PageCache, firstOnly = false): PageKey[] {
    const result: PageKey[] = []
    if (!this.clips.items.length || !(frames > 0)) return result
    const end = frame + frames
    const seen = new Map<string, Set<number>>()
    for (
      let idx = this.clips.first(frame);
      idx < this.clips.items.length;
      idx = this.clips.next(frame, idx + 1)
    ) {
      const { clip, stream, ratio, pad, interval, margin } = this.clips.items[idx]
      if (clip.start >= end) break
      const from = Math.max(0, frame - clip.start - margin)
      const to = Math.min(clip.length, end - clip.start + margin) - (pad ? 0 : 1)
      const first = sourceAt(clip, from, ratio, interval),
        last = sourceAt(clip, to, ratio, interval)
      let low = Math.min(first, last),
        high = Math.max(first, last)
      if (clip.warp?.length) {
        const a = clip.reverse ? clip.length - interval - to : from
        const b = clip.reverse ? clip.length - interval - from : to
        let left = 0,
          right = clip.warp.length
        while (left < right) {
          const mid = (left + right) >>> 1
          if (clip.warp[mid].frame <= a) left = mid + 1
          else right = mid
        }
        for (let i = left; i < clip.warp.length && clip.warp[i].frame < b; i++) {
          low = Math.min(low, clip.warp[i].source)
          high = Math.max(high, clip.warp[i].source)
        }
      }
      const lo = Math.max(0, Math.floor((low - pad) / stream.blockSize))
      const hi = Math.floor(Math.min(stream.frames - 1, high + pad) / stream.blockSize)
      if (!firstOnly && hi - lo >= MAX_PAGE_KEYS) throw new PageWindowTooWide()
      let keys = seen.get(stream.id)
      if (!keys) {
        keys = new Set()
        seen.set(stream.id, keys)
      }
      for (let i = lo; i <= hi; i++) {
        const index = clip.reverse ? hi - (i - lo) : i
        if (keys.has(index) || cache?.contains(stream.id, index)) continue
        if (result.length >= MAX_PAGE_KEYS) throw new PageWindowTooWide()
        keys.add(index)
        result.push({ id: stream.id, index })
        if (firstOnly) return result
      }
    }
    return result
  }
}
