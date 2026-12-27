import type { Song } from '../model'
import type { PageCache, SourceMap } from './pages'
import { bound, gain, SegmentList } from './math'
import { AudioRegion, type Kernel } from './sample'
import { bank, PREVIEW_PHASES, PREVIEW_TAPS } from './sampler'
import { BLOCK, Scratch } from './rack'
import type { TempoMap } from './time'

export type ScrubOptions = { clipIds?: string[]; trackIds?: string[]; gainDb?: number; rate?: number }
export type ScrubStart = {
  clipIds: string[]
  clipGains?: Record<string, number>
  gainDb: number
  frame: number
  speed: number
  destination?: number
}
export type ScrubReading = { id: number; frame: number; speed: number; waiting: boolean; move: number }

const tables: Kernel[] = []
function prepareTables() {
  if (tables.length) return
  for (let i = 0; i <= 20; i++) {
    tables.push({
      key: 'preview-' + i,
      taps: PREVIEW_TAPS,
      phases: PREVIEW_PHASES,
      step: 2 ** (i / 4),
      values: bank(i),
    })
  }
}

class Head extends Scratch {
  frame = 0
  speed = 0
  configure(frame: number, speed: number) {
    this.frame = frame
    this.speed = speed
  }
  mix(clips: SegmentList<AudioRegion>, step: number, n: number) {
    this.l.fill(0, 0, n)
    this.r.fill(0, 0, n)
    if (!this.speed) return
    const delta = step * this.speed
    const low = this.frame + Math.min(0, (n - 1) * delta)
    const high = this.frame + Math.max(0, (n - 1) * delta)
    const items = clips.items,
      speed = Math.abs(this.speed)
    for (let i = clips.first(low); i < items.length && items[i].start <= high; i = clips.next(low, i + 1)) {
      const region = items[i]
      const index =
        speed === 1 ? -1 : bound(Math.ceil(4 * Math.log2(region.sourceStep * speed)), 0, tables.length - 1)
      region.mix(this.l, this.r, this.frame, delta, n, index >= 0 ? tables[index] : undefined)
    }
    this.frame += delta * n
  }
}

/** Two dry read heads are enough for a continuous drag. Every relocation
 * uses a complementary raised-cosine fade. If another move arrives before
 * a fade ends, the last emitted sample bridges the subsequent transition.
 * No track fader, inserts, monitoring, synthesizer or click enters this path.
 */
export class Scrubber {
  private head = new Head()
  private prior = new Head()
  private readonly selected: SegmentList<AudioRegion>
  private readonly step: number
  private readonly gain: number
  private readonly duration: number
  private fade = 0
  private fading = false
  private edgeL = 0
  private edgeR = 0
  private lastL: number
  private lastR: number
  private wanted = 0
  private rate = 0
  private jogFrames = Infinity
  private jogTotal = Infinity
  private readonly ceiling = 0.95
  readonly streamed: boolean
  readonly id: number
  move = 0
  waiting = false
  closing = false
  finished = false
  destination?: number
  peakL = 0
  peakR = 0
  constructor(
    id: number,
    song: Song,
    sources: SourceMap,
    pages: PageCache,
    tempo: TempoMap,
    outputRate: number,
    config: ScrubStart,
    priorL = 0,
    priorR = 0,
  ) {
    this.id = id
    this.step = song.rate / outputRate
    this.duration = Math.max(1, Math.round(0.005 * outputRate))
    this.lastL = priorL
    this.lastR = priorR
    this.gain = gain(bound(config.gainDb, -120, 0))
    const ids = new Set(config.clipIds)
    const regions: AudioRegion[] = []
    let streamed = false
    for (const t of song.tracks) {
      for (const c of t.clips) {
        if (c.kind !== 'audio' || !ids.has(c.id)) continue
        const source = sources[c.assetId]
        if (!source) continue
        if (source.stream) streamed = true
        // Fast mixer gestures can change a gain without replacing the
        // immutable arrangement object from which this preview is built.
        const level =
          config.clipGains && Object.hasOwn(config.clipGains, c.id) ? config.clipGains[c.id] : c.gainDb
        const clip = level === c.gainDb ? c : { ...c, gainDb: level }
        regions.push(new AudioRegion(clip, source, song.rate, outputRate, pages, tempo))
      }
    }
    if (!regions.length) throw new Error('Select an available audio clip before scrubbing.')
    this.selected = new SegmentList(regions)
    this.streamed = streamed
    this.destination = config.destination
    if (this.destination !== undefined) {
      this.jogFrames = this.jogTotal = Math.max(
        1,
        Math.ceil(Math.abs(this.destination - config.frame) / Math.abs(config.speed * this.step) - 1e-8),
      )
    }
    prepareTables()
    this.request(config.frame, config.speed, 0)
  }
  get frame() {
    return Math.max(0, this.waiting ? this.wanted : this.head.frame)
  }
  get speed() {
    return this.waiting ? this.rate : this.head.speed
  }
  private relocate(frame: number, speed: number) {
    const old = this.prior
    this.prior = this.head
    this.head = old
    // A fixed bridge is used only for a rapid second change or a pause.
    this.fading = !this.fade && !!this.prior.speed
    this.edgeL = this.lastL
    this.edgeR = this.lastR
    this.fade = this.duration
    this.head.configure(frame, speed)
  }
  request(frame: number, speed: number, move: number) {
    if (this.closing || this.finished) return
    this.move = move
    this.wanted = frame
    this.rate = bound(speed, -4, 4)
    this.waiting = this.streamed && !!this.rate
    if (this.waiting) {
      if (this.head.speed || this.lastL || this.lastR) this.relocate(frame, 0)
    } else this.ready()
  }
  ready() {
    if (this.closing || this.finished) return
    this.waiting = false
    // Mirror the forward jog's output grid. One project frame is not
    // necessarily one device sample, especially at a non-unit jog speed.
    const first =
      this.destination !== undefined && this.rate < 0
        ? this.destination + (this.jogTotal - 1) * Math.abs(this.rate * this.step)
        : this.wanted
    this.relocate(first, this.rate)
  }
  finish(destination?: number) {
    if (this.finished) return
    this.destination = destination
    this.closing = true
    this.waiting = false
    this.jogFrames = this.jogTotal = Infinity
    this.relocate(this.frame, 0)
  }
  render(left: Float32Array, right: Float32Array) {
    let offset = 0
    left.fill(0)
    right.fill(0)
    while (offset < left.length && !this.finished) {
      const n = Math.min(BLOCK, left.length - offset, this.waiting ? Infinity : this.jogFrames)
      this.head.mix(this.selected, this.step, n)
      if (this.fading && this.fade) this.prior.mix(this.selected, this.step, Math.min(this.fade, n))
      const fadeFrames = Math.min(this.duration, Math.max(1, this.jogTotal * 0.5))
      for (let i = 0; i < n; i++) {
        let a = this.head.l[i] * this.gain,
          b = this.head.r[i] * this.gain
        if (this.fade) {
          const x = bound(1 - (this.duration - this.fade) / fadeFrames, 0, 1)
          const w = 0.5 - 0.5 * Math.cos(Math.PI * x)
          a += ((this.fading ? this.prior.l[i] * this.gain : this.edgeL) - a) * w
          b += ((this.fading ? this.prior.r[i] * this.gain : this.edgeR) - b) * w
          this.fade--
        }
        if (this.jogFrames - i <= fadeFrames) {
          const w = 0.5 - 0.5 * Math.cos((Math.PI * (this.jogFrames - i - 1)) / fadeFrames)
          a *= w
          b *= w
        }
        this.lastL = left[offset + i] = Number.isFinite(a) ? bound(a, -this.ceiling, this.ceiling) : 0
        this.lastR = right[offset + i] = Number.isFinite(b) ? bound(b, -this.ceiling, this.ceiling) : 0
        this.peakL = Math.max(this.peakL, Math.abs(this.lastL))
        this.peakR = Math.max(this.peakR, Math.abs(this.lastR))
      }
      if (!this.waiting) this.jogFrames -= n
      offset += n
      if (this.jogFrames <= 0 || (this.closing && !this.fade)) this.finished = true
    }
  }
}
