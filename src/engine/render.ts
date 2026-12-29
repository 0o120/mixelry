import type { CueMix, Range, Song, Track } from '../model'
import type { Stereo } from './effects'
import { routing, type Route } from './graph'
import { bound, envelope, type Envelope, gain, SegmentList } from './math'
import { AudioRegion } from './sample'
import { PageCache, PagePlan, PageWindowTooWide, type PageKey, type SourceMap } from './pages'
import { MeterMap, TempoMap } from './time'
import { hasOneShot, VoiceBank } from './voices'
import { Align, BLOCK, Rack, RackHandoff, Scratch, wrap } from './rack'
import type { MixerMove } from './edits'
import { ModulationMatrix } from './modulation'
import { expandMidiRoutes } from './midi-route'
import { LiveMidi } from './midi-live'
import { CueSend } from './cue'
import type { CueBus } from './protocol'
import type { ChannelWindow } from './observe'
import type { WriteSession } from './write-monitor'

export { tailFrames, tailSamples, endFrame, routing } from './graph'
export { BLOCK } from './rack'
export type Meters = Record<string, [number, number]>
export type TapSink = (left: Float64Array, right: Float64Array, size: number, frame: number) => void
type PrintTap = { track: Strip; sink: TapSink; line?: Align; aligned?: Scratch; next?: PrintTap }
const EMPTY = new Float32Array(0)
const FLOAT_MAX = 3.4028234663852886e38

function panGain(pan: number, law: number) {
  if (pan <= -1) return 1
  if (pan >= 1) return 0
  if (law === 0) return 1 - Math.max(0, pan)
  const amount = (pan + 1) * 0.5
  if (law === -6) return 1 - amount
  const power = Math.cos(Math.PI * 0.5 * amount)
  return law === -4.5 ? Math.sqrt(power * (1 - amount)) : power
}

class Path {
  readonly bus: Strip
  amp: number
  private destination = 1
  private remaining = 0
  readonly index: number
  readonly pre: boolean
  readonly automation?: Envelope
  private line?: Align
  private work?: Scratch
  constructor(bus: Strip, db: number, pre: boolean, automation?: Envelope, index = -1) {
    this.bus = bus
    this.amp = this.destination = gain(db)
    this.pre = pre
    this.automation = automation
    this.index = index
  }
  prepare(latency: number) {
    if (this.bus.inputLatency > latency) {
      this.line = new Align(this.bus.inputLatency - latency)
      this.work = new Scratch()
    }
  }
  reset() {
    this.line?.reset()
    this.automation?.resetBase()
    if (this.remaining) this.amp = this.destination
    this.remaining = 0
  }
  mix(move: MixerMove, count: number) {
    if (this.index < 0) return
    if (this.automation) return this.automation.setBase(move.sends[this.index], count)
    this.destination = gain(move.sends[this.index])
    this.remaining = count
    if (!count) this.amp = this.destination
  }
  private nextGain() {
    if (this.remaining) this.amp += (this.destination - this.amp) / this.remaining--
    return this.amp
  }
  inherit(old: Path) {
    this.line?.inherit(old.line)
    this.automation?.inheritBase(old.automation)
    if (old.remaining && this.destination === old.destination && !this.automation) {
      this.amp = old.amp
      this.remaining = old.remaining
    }
  }
  send(from: Stereo, n: number, frame: number, step: number) {
    const a = this.bus.l,
      b = this.bus.r
    const lane = this.automation
    if (!this.line) {
      const l = from.l,
        r = from.r
      if (!lane && !this.remaining) {
        const amp = this.amp
        for (let i = 0; i < n; i++) {
          a[i] += amp * l[i]
          b[i] += amp * r[i]
        }
      } else {
        for (let i = 0; i < n; i++) {
          const amp = lane ? gain(lane.at(frame + step * i)) : this.nextGain()
          a[i] += amp * l[i]
          b[i] += amp * r[i]
        }
      }
    } else {
      const tmp = this.work!
      for (let i = 0; i < n; i++) {
        const amp = lane ? gain(lane.at(frame + step * i)) : this.nextGain()
        tmp.l[i] = from.l[i] * amp
        tmp.r[i] = from.r[i] * amp
      }
      this.line.run(tmp, tmp, n)
      for (let i = 0; i < n; i++) {
        a[i] += tmp.l[i]
        b[i] += tmp.r[i]
      }
    }
  }
}

class Strip extends Scratch {
  cue?: CueSend
  cueB?: CueSend
  observer?: ChannelWindow
  readonly routes: Path[] = []
  readonly track: Track
  readonly audible: boolean
  readonly allowed?: Set<string>
  readonly muted: boolean
  trim: number
  amp: number
  panL: number
  panR: number
  dual: number
  polarity: boolean
  private direction = 1
  readonly law: number
  width: number
  private goalTrim = 1
  private goalAmp = 1
  private goalL = 1
  private goalR = 1
  private goalWidth = 1
  private goalDual = 1
  private trimFrames = 0
  private moving = 0
  readonly volume?: Envelope
  readonly inputLevel?: Envelope
  readonly pan?: Envelope
  readonly panRight?: Envelope
  readonly image?: Envelope
  readonly audio: SegmentList<AudioRegion>
  readonly midi?: VoiceBank
  readonly modulation?: ModulationMatrix
  private vcaLevel = 1
  private readonly vcaLanes: Envelope[] = []
  private sourceLine?: Align
  private readonly tempo: TempoMap
  rack!: Rack
  inputLatency = 0
  latency = 0
  peakL = 0
  peakR = 0
  preL = 0
  preR = 0
  faults = 0
  receivesVoice = false
  inputsOnly = false

  constructor(
    route: Route,
    sources: SourceMap,
    map: TempoMap,
    rate: number,
    outputRate: number,
    cache: PageCache,
    tracks: Map<string, Track>,
    stretchOrder?: ReadonlyMap<string, number>,
  ) {
    super()
    const original = route.track
    if (original.macros?.length || original.automation.some((lane) => lane.mod)) {
      this.modulation = new ModulationMatrix(original, tracks, map, rate, outputRate)
    }
    const t = this.modulation?.track ?? original
    this.track = t
    this.tempo = map
    this.audible = route.audible
    this.allowed = route.allowed
    this.muted = t.muted || (!this.audible && !route.trigger)
    this.trim = this.goalTrim = gain(t.trimDb ?? 0) * (t.polarity ? -1 : 1)
    this.polarity = !!t.polarity
    this.direction = this.polarity ? -1 : 1
    this.amp = this.goalAmp = gain(t.gainDb)
    this.law = t.panLaw ?? (t.panMode === 'mono' || t.panMode === 'dual' ? -3 : 0)
    this.panL = this.goalL = panGain(t.pan, this.law)
    this.panR = this.goalR = panGain(-t.pan, this.law)
    this.dual = this.goalDual = t.panRight ?? 1
    this.width = this.goalWidth = bound(t.width ?? 1, 0, 2)
    this.volume = envelope(t.automation, 'gainDb', map, t.gainDb)
    this.inputLevel = envelope(t.automation, 'trimDb', map, t.trimDb ?? 0)
    this.pan = envelope(t.automation, 'pan', map, t.pan)
    this.panRight = envelope(t.automation, 'panRight', map, t.panRight ?? 1)
    this.image = envelope(t.automation, 'width', map, this.width)
    const regions: AudioRegion[] = []
    let instrument = !!t.instrument || t.kind === 'instrument'
    for (const clip of t.clips) {
      if (clip.muted) continue
      if (clip.kind === 'audio') {
        const source = sources[clip.assetId]
        if (source?.stream || source?.channels?.length) {
          const order = stretchOrder?.get(clip.id)
          regions.push(
            new AudioRegion(clip, source, rate, outputRate, cache, map, order !== undefined, order),
          )
        }
      } else instrument = true
    }
    this.audio = new SegmentList(regions)
    if (instrument) this.midi = new VoiceBank(t, sources, map, rate, outputRate)
  }

  connect(all: Map<string, Strip>, song: Song, rate: number, sources: SourceMap) {
    const t = this.track
    const master = song.master
    for (const vca of song.vcas ?? []) {
      if (!vca.members.includes(t.id)) continue
      if (vca.muted) {
        this.vcaLevel = 0
        continue
      }
      const lane = envelope(vca.automation, 'gainDb', this.tempo, vca.gainDb)
      if (lane) this.vcaLanes.push(lane)
      else this.vcaLevel *= gain(vca.gainDb)
    }
    this.midi?.connect(all, this.allowed, this.audible)
    if (this.modulation) this.inputLatency = this.modulation.prepare(all, this.inputLatency)
    this.rack = new Rack(
      t.effects,
      t.automation,
      all,
      rate,
      this.tempo,
      this.inputLatency,
      sources,
      song.chords,
    )
    this.modulation?.connect(all, this.rack)
    this.inputLatency = this.rack.input
    this.latency = this.inputLatency + this.rack.latency
    if (this.inputLatency && (this.audio.items.length || this.midi || this.receivesVoice))
      this.sourceLine = new Align(this.inputLatency)
    const route = (id: string, db = 0, pre = false, automation?: Envelope, index = -1) => {
      const bus = all.get(id)!
      if (
        bus.muted ||
        this.muted ||
        (!this.audible && bus.audible) ||
        (this.allowed && !this.allowed.has(id))
      )
        return
      bus.inputLatency = Math.max(bus.inputLatency, this.latency)
      this.routes.push(new Path(bus, db, pre, automation, index))
    }
    if (t.id !== master.id) route(t.output || master.id)
    for (let i = 0; i < t.sends.length; i++) {
      const send = t.sends[i]
      route(
        send.to,
        send.db,
        send.pre,
        envelope(t.automation, 'send:' + send.to + ':db', this.tempo, send.db),
        i,
      )
    }
  }
  private commit() {
    this.trim = this.goalTrim
    this.direction = this.polarity ? -1 : 1
    this.amp = this.goalAmp
    this.panL = this.goalL
    this.panR = this.goalR
    this.dual = this.goalDual
    this.width = this.goalWidth
    this.moving = this.trimFrames = 0
  }
  mix(change: MixerMove, count: number, sourceFrame?: number) {
    this.polarity = change.polarity
    this.goalTrim = gain(change.trimDb) * (this.polarity ? -1 : 1)
    this.goalAmp = gain(change.gainDb)
    this.goalL = panGain(change.pan, this.law)
    this.goalR = panGain(-change.pan, this.law)
    this.goalDual = change.panRight
    this.goalWidth = bound(change.width, 0, 2)
    this.inputLevel?.setBase(change.trimDb, count)
    this.volume?.setBase(change.gainDb, count)
    this.pan?.setBase(change.pan, count)
    this.panRight?.setBase(change.panRight, count)
    this.image?.setBase(change.width, count)
    this.moving = this.trimFrames = count
    if (!count) this.commit()
    for (let i = 0; i < this.routes.length; i++) this.routes[i].mix(change, count)
    for (const level of change.levels) {
      const clip = this.audio.items.find((region) => region.clip.id === level.id)
      if (clip) {
        const sounding = sourceFrame === undefined || (sourceFrame >= clip.start && sourceFrame < clip.end)
        clip.setLevel(level.gainDb, sounding ? count : 0)
      }
    }
    if (change.effects) for (const fx of change.effects) this.rack.members.get(fx.id)?.dsp.adjust?.(fx, count)
  }
  reset() {
    if (this.moving || this.trimFrames) this.commit()
    this.inputLevel?.resetBase()
    this.volume?.resetBase()
    this.pan?.resetBase()
    this.panRight?.resetBase()
    this.image?.resetBase()
    this.peakL = this.peakR = this.preL = this.preR = 0
    for (let i = 0; i < this.audio.items.length; i++) this.audio.items[i].reset()
    for (let i = 0; i < this.routes.length; i++) this.routes[i].reset()
    this.sourceLine?.reset()
    this.rack.reset()
    this.cue?.reset()
    this.cueB?.reset()
    this.modulation?.reset()
    this.midi?.panic()
  }
  inherit(
    previous: Strip,
    sourceFrame: number,
    sameMaterial = false,
    compatibleRoutes = true,
    handoff?: RackHandoff,
  ) {
    this.inputLevel?.inheritBase(previous.inputLevel)
    this.volume?.inheritBase(previous.volume)
    this.pan?.inheritBase(previous.pan)
    this.panRight?.inheritBase(previous.panRight)
    this.image?.inheritBase(previous.image)
    if (previous.trimFrames && this.goalTrim === previous.goalTrim) {
      this.trim = previous.trim
      this.direction = previous.direction
      this.trimFrames = previous.trimFrames
    }
    if (
      previous.moving &&
      this.goalAmp === previous.goalAmp &&
      this.goalWidth === previous.goalWidth &&
      this.goalL === previous.goalL &&
      this.goalR === previous.goalR &&
      this.goalDual === previous.goalDual
    ) {
      this.amp = previous.amp
      this.panL = previous.panL
      this.panR = previous.panR
      this.dual = previous.dual
      this.width = previous.width
      this.moving = previous.moving
    }
    if (sameMaterial) {
      const regions = this.audio.items,
        old = previous.audio.items
      for (let i = 0; i < regions.length && i < old.length; i++) {
        if (regions[i].clip.id === old[i].clip.id) regions[i].inherit(old[i])
      }
    } else {
      const regions = this.audio.items,
        prior = previous.audio.items
      for (
        let i = this.audio.first(sourceFrame);
        i < regions.length && regions[i].start <= sourceFrame;
        i = this.audio.next(sourceFrame, i + 1)
      ) {
        const old = prior[i],
          current = regions[i]
        if (!old || old.start !== current.start || old.end !== current.end || old.clip.id !== current.clip.id)
          continue
        if (
          old.clip.assetId === current.clip.assetId &&
          old.clip.channel === current.clip.channel &&
          old.clip.channelRight === current.clip.channelRight
        )
          current.inherit(old)
      }
    }
    for (const path of this.routes) {
      // A separate post-fader send can share the main route's bus. Each
      // alignment line contains its own already-scaled signal.
      const old = previous.routes.find(
        (p) => p.index === path.index && p.pre === path.pre && p.bus.track.id === path.bus.track.id,
      )
      if (old) path.inherit(old)
    }
    this.sourceLine?.inherit(previous.sourceLine)
    this.rack.inherit(previous.rack, handoff)
    this.cue?.inherit(previous.cue)
    this.cueB?.inherit(previous.cueB)
    if (previous.modulation) this.modulation?.inherit(previous.modulation, handoff)
    if (previous.midi && !this.muted && !previous.muted && compatibleRoutes)
      this.midi?.inherit(previous.midi, sourceFrame)
  }
  source(
    frame: number,
    step: number,
    n: number,
    preview: boolean,
    releaseAt: number,
    origin: number,
    sample: number,
  ) {
    if (this.muted) return
    if (!this.inputsOnly && !preview && frame < releaseAt) {
      const regions = this.audio.items,
        end = frame + n * step
      for (
        let i = this.audio.first(frame);
        i < regions.length && regions[i].start < end;
        i = this.audio.next(frame, i + 1)
      ) {
        regions[i].mix(this.l, this.r, frame, step, n, undefined, origin, sample)
      }
    }
    if (!this.inputsOnly) this.midi?.mix(this.l, this.r, frame, step, n, preview, releaseAt)
    this.sourceLine?.run(this, this, n)
  }
  process(frame: number, step: number, n: number, loop?: Range) {
    if (this.muted) {
      this.observer?.push(this.l, this.r, n)
      return
    }
    this.modulation?.process(frame, step, n, loop)
    const l = this.l,
      r = this.r
    if (this.trim !== 1 || this.inputLevel || this.trimFrames || this.rack.groups.length) {
      const inputFrame = wrap(frame - this.inputLatency * step, loop)
      for (let i = 0; i < n; i++) {
        if (this.trimFrames) {
          this.direction += ((this.polarity ? -1 : 1) - this.direction) / this.trimFrames
          this.trim += (this.goalTrim - this.trim) / this.trimFrames--
        }
        const g = this.inputLevel
          ? this.inputLevel.amplitude(inputFrame + i * step) * this.direction
          : this.trim
        const a = l[i] * g,
          b = r[i] * g
        // Reject poison before a feedback line or detector can retain it.
        // The bound is about Float32 representability, never unity gain.
        if (
          !Number.isFinite(a) ||
          !Number.isFinite(b) ||
          Math.abs(a) > FLOAT_MAX ||
          Math.abs(b) > FLOAT_MAX
        ) {
          this.faults++
          l[i] = r[i] = 0
        } else {
          l[i] = a
          r[i] = b
        }
      }
    }
    this.rack.process(this, n, frame, step, loop)
    this.observer?.push(this.l, this.r, n)
    this.cue?.before(this, n)
    this.cueB?.before(this, n)
    const time = wrap(frame - this.latency * step, loop)
    const paths = this.routes
    for (let i = 0; i < paths.length; i++) if (paths[i].pre) paths[i].send(this, n, time, step)
    let amp = this.amp,
      a = this.panL,
      b = this.panR,
      width = this.width
    let peakL = this.peakL,
      peakR = this.peakR,
      preL = this.preL,
      preR = this.preR
    const mode = this.track.panMode
    let invalidState = false
    for (let i = 0; i < n; i++) {
      const t = time + i * step
      if (this.moving) {
        amp = this.amp += (this.goalAmp - this.amp) / this.moving
        a = this.panL += (this.goalL - this.panL) / this.moving
        b = this.panR += (this.goalR - this.panR) / this.moving
        width = this.width += (this.goalWidth - this.width) / this.moving
        this.dual += (this.goalDual - this.dual) / this.moving
        this.moving--
      }
      if (this.volume) amp = this.volume.amplitude(t)
      if (this.pan) {
        const pan = this.pan.at(t)
        a = panGain(pan, this.law)
        b = panGain(-pan, this.law)
      }
      if (this.image) width = bound(this.image.at(t), 0, 2)
      let fader = amp * this.vcaLevel
      for (let k = 0; k < this.vcaLanes.length; k++) fader *= this.vcaLanes[k].amplitude(t)
      let x = l[i],
        y = r[i]
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        this.faults++
        invalidState = true
        x = y = 0
      }
      preL = Math.max(preL, Math.abs(x))
      preR = Math.max(preR, Math.abs(y))
      if (width !== 1 || mode === 'mono') {
        const mid = (x + y) * 0.5,
          side = mode === 'mono' ? 0 : (x - y) * 0.5 * width
        x = mid + side
        y = mid - side
      }
      if (mode === 'dual') {
        const p = this.panRight ? this.panRight.at(t) : this.dual
        const left = x
        x = fader * (a * x + panGain(p, this.law) * y)
        y = fader * (b * left + panGain(-p, this.law) * y)
      } else {
        x *= fader * a
        y *= fader * b
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > FLOAT_MAX || Math.abs(y) > FLOAT_MAX) {
        this.faults++
        x = y = 0
      }
      l[i] = x
      r[i] = y
      peakL = Math.max(peakL, Math.abs(x))
      peakR = Math.max(peakR, Math.abs(y))
    }
    this.preL = preL
    this.preR = preR
    this.peakL = peakL
    this.peakR = peakR
    this.cue?.after(this, n)
    if (this.cue?.retired) this.cue = undefined
    this.cueB?.after(this, n)
    if (this.cueB?.retired) this.cueB = undefined
    if (invalidState) this.rack.reset()
    for (let i = 0; i < paths.length; i++) if (!paths[i].pre) paths[i].send(this, n, time, step)
  }
}

/** Deterministic stereo engine. Cursors are always expressed in project
 * frames. The output frame index is integral at any device rate, so source
 * phases never drift with varying host block sizes. No implicit clipping.
 */
export class Renderer {
  readonly rate: number
  readonly song: Song
  readonly step: number
  readonly tempo: TempoMap
  readonly meter: MeterMap
  readonly latency: number
  private readonly strips: Strip[]
  private readonly map = new Map<string, Strip>()
  private readonly offsets: number[]
  private bus: Strip
  private isolatedInput?: string
  private observed?: Strip
  private tapLine?: Align
  private aux?: Scratch
  private auxB?: Scratch
  private print?: PrintTap
  private anchor = 0
  private samples = 0
  private prime = 0
  private handoff?: RackHandoff
  private releaseAt = Infinity
  private loop?: Range
  private readonly cache: PageCache
  private readonly pagePlan: PagePlan
  private readonly modulators = new Map<string, ModulationMatrix['events']>()
  private readonly liveMidi?: LiveMidi
  private readonly oneShots: VoiceBank[] = []
  private readonly writes?: WriteSession
  constructor(
    song: Song,
    sources: SourceMap,
    rate = song.rate,
    cache = new PageCache(),
    writes?: WriteSession,
    readonly stretchPreview?: ReadonlySet<string>,
  ) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 384000) throw new Error('Unsupported output rate')
    this.song = song
    this.rate = rate
    this.step = song.rate / rate
    this.tempo = new TempoMap(song.tempo, song.rate)
    this.meter = new MeterMap(song.meters)
    if (song.tracks.some((t) => t.midiInput)) {
      this.liveMidi = new LiveMidi(song, this.tempo, this.deliverNote, this.deliverControl, () =>
        this.panic(),
      )
    }
    this.cache = cache
    this.pagePlan = new PagePlan(song, sources, rate, stretchPreview)
    this.writes = writes
    const plan = routing(expandMidiRoutes(writes ? writes.bind(song) : song))
    const tracks = new Map(plan.map((entry) => [entry.track.id, entry.track]))
    const stretchOrder = stretchPreview?.size ? new Map<string, number>() : undefined
    if (stretchOrder && stretchPreview)
      for (const id of stretchPreview) stretchOrder.set(id, stretchOrder.size)
    this.strips = plan.map(
      (route) => new Strip(route, sources, this.tempo, song.rate, rate, cache, tracks, stretchOrder),
    )
    for (const strip of this.strips) this.map.set(strip.track.id, strip)
    const offsets = new Set([0])
    let latency = 0
    for (const strip of this.strips) {
      strip.connect(this.map, song, rate, sources)
      if (strip.midi && !strip.muted && hasOneShot(strip.track.instrument)) this.oneShots.push(strip.midi)
      for (const event of strip.modulation?.events ?? []) {
        const id = event.config.trackId
        const list = this.modulators.get(id) ?? []
        list.push(event)
        this.modulators.set(id, list)
      }
      for (const group of strip.rack.groups) {
        offsets.add(group.offset)
        for (const branch of group.branches) offsets.add(group.offset + branch.dsp.latency)
      }
      latency = Math.max(latency, strip.latency)
    }
    for (const strip of this.strips) for (const path of strip.routes) path.prepare(strip.latency)
    this.bus = this.map.get(song.master.id)!
    this.latency = this.prime = latency
    if (writes) for (const strip of this.strips) writes.align(strip.track, strip.rack, latency, this.step)
    this.offsets = [...offsets]
    if (latency > this.bus.latency) this.tapLine = new Align(latency - this.bus.latency)
  }
  get stats() {
    return this.cache.stats
  }
  cacheLimit(bytes: number) {
    this.cache.limit(bytes)
  }
  need(frame: number, frames: number, firstOnly = false) {
    return this.pagePlan.playback(
      frame,
      Math.min(frames + this.latency * this.step, this.releaseAt - frame),
      this.loop,
      this.cache,
      firstOnly,
    )
  }
  /** Offline prefetch reservation. Count all resident and absent pages,
   * including the lookahead and filter margins. Moving current pages to
   * the LRU front keeps them alive while the missing set is installed. */
  reserve(frame: number, frames: number): { bytes: number; pages: PageKey[] } {
    let all: PageKey[]
    try {
      all = this.pagePlan.required(frame, Math.min(frames + this.latency * this.step, this.releaseAt - frame))
    } catch (error) {
      if (error instanceof PageWindowTooWide) return { bytes: Infinity, pages: [] }
      throw error
    }
    let bytes = 0
    const pages: PageKey[] = []
    for (const request of all) {
      const { id, index } = request
      const held = this.cache.pages(id).get(index)
      if (held) {
        this.cache.touch(held)
        bytes += held.bytes
      } else {
        const info = this.pagePlan.streams.get(id)!
        bytes +=
          Math.min(info.blockSize, info.frames - index * info.blockSize) *
          info.channels *
          Float32Array.BYTES_PER_ELEMENT
        pages.push(request)
      }
    }
    return { bytes, pages }
  }
  feed(id: string, index: number, channels: Float32Array[]) {
    const stream = this.pagePlan.streams.get(id)
    if (!stream) throw new Error('Unknown source for audio block')
    const length = Math.min(stream.blockSize, stream.frames - index * stream.blockSize)
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      length <= 0 ||
      channels.length !== stream.channels ||
      channels.some((c) => c.length !== length)
    ) {
      throw new RangeError('Invalid audio block')
    }
    this.cache.feed(id, index, channels)
  }
  get frame() {
    return this.anchor + this.samples * this.step
  }
  observe(observer?: ChannelWindow) {
    if (this.observed) this.observed.observer = undefined
    this.observed = observer && this.map.get(observer.id)
    if (this.observed) this.observed.observer = observer
    observer?.reset()
  }
  get pendingNotes() {
    if (this.liveMidi?.pending) return true
    for (let i = 0; i < this.oneShots.length; i++) if (this.oneShots[i].pendingShot) return true
    return false
  }
  get midiOverflows() {
    return this.liveMidi?.faults ?? 0
  }
  configureCue(mix?: CueMix, ramp = 0, bus: CueBus = 'a') {
    const key = bus === 'a' ? 'cue' : 'cueB'
    const sum = bus === 'a' ? 'aux' : 'auxB'
    if (!mix && !this[sum]) return
    if (mix) this[sum] ??= new Scratch()
    const scratch = this[sum]
    for (const channel of this.strips) {
      const id = channel.track.id
      const value = mix && Object.hasOwn(mix.tracks, id) ? mix.tracks[id] : undefined
      if (!value || !scratch || !channel.audible || channel.muted) {
        if (!value && mix && ramp && channel[key]) channel[key].remove(ramp)
        else channel[key] = undefined
        continue
      }
      if (channel[key]) channel[key].set(value.db, value.pre, ramp)
      else channel[key] = new CueSend(scratch, this.latency - channel.latency, value.db, value.pre, ramp)
    }
    if (!mix) this[sum] = undefined
  }
  /** Prime a scheduled graph before its boundary, after all required
   * source pages arrive. This consumes no output or arrangement frames. */
  primeOutput() {
    if (this.prime) this.render(EMPTY, EMPTY, 0, 0, false, true)
  }
  get faults() {
    let total = 0
    for (let i = 0; i < this.strips.length; i++) total += this.strips[i].faults
    return total
  }
  tap(id: string) {
    if (this.isolatedInput) throw new Error('Use a fresh renderer for a different stem tap.')
    const bus = this.map.get(id)
    if (!bus) throw new Error('Cannot tap an unknown track')
    this.bus = bus
    this.tapLine = this.latency > bus.latency ? new Align(this.latency - bus.latency) : undefined
  }
  /** Print one producer's contribution at the master input. Apply once,
   * before rendering, to a plan whose master processing the caller has
   * bypassed. Leave upstream mixing, detector inputs, hidden sidechains,
   * shared returns and every precomputed compensation delay intact. */
  isolateMasterInput(trackId: string) {
    const master = this.map.get(this.song.master.id)!
    const selected = this.map.get(trackId)
    if (!selected || selected === master)
      throw new Error('Choose an existing non-master source for this stem.')
    if (this.isolatedInput || this.samples || this.prime !== this.latency || this.bus !== master) {
      throw new Error('Use a fresh renderer for each master input stem.')
    }
    this.isolatedInput = trackId
    master.inputsOnly = true
    for (const strip of this.strips) {
      if (strip === selected || strip === master) continue
      for (let i = strip.routes.length - 1; i >= 0; i--) {
        if (strip.routes[i].bus === master) strip.routes.splice(i, 1)
      }
      strip.midi?.excludeOutput(master)
    }
  }
  tapDelay(id: string) {
    const strip = this.map.get(id)
    if (!strip) throw new Error('The recording source no longer exists.')
    return this.latency - strip.latency
  }
  /** Live recording tap independent of the selected monitoring bus. Input
   * has not yet passed through the deck's click, comparison or monitor. */
  capture(id?: string, sink?: TapSink) {
    this.print = id && sink ? this.makeTap(id, sink) : undefined
  }
  private makeTap(id: string, sink: TapSink): PrintTap {
    const track = this.map.get(id)
    if (!track) throw new Error('The recording source no longer exists.')
    const wait = this.latency - track.latency
    return wait > 0 ? { track, sink, line: new Align(wait), aligned: new Scratch() } : { track, sink }
  }
  /** An offline pass can sample several compensated strips in one graph.
   * Build the complete chain before activation. Ordinary stereo rendering
   * has no tap nodes, extra buffers or traversal. */
  captureMany(sinks: ReadonlyMap<string, TapSink>) {
    if (this.samples || this.prime !== this.latency) throw Error('Choose print taps before rendering.')
    let first: PrintTap | undefined, last: PrintTap | undefined
    for (const [id, sink] of sinks) {
      const tap = this.makeTap(id, sink)
      if (last) last.next = tap
      else first = tap
      last = tap
    }
    this.print = first
  }
  seek(frame: number, preserveTail = false) {
    if (!Number.isFinite(frame)) throw new Error('Invalid transport position')
    this.anchor = frame
    this.samples = 0
    this.releaseAt = Infinity
    if (!preserveTail) {
      this.endWrite()
      this.handoff = undefined
      this.observed?.observer?.reset()
      this.liveMidi?.reset()
      for (let i = 0; i < this.strips.length; i++) this.strips[i].reset()
      this.tapLine?.reset()
      for (let tap = this.print; tap; tap = tap.next) tap.line?.reset()
      this.prime = this.latency
    }
  }
  endWrite() {
    if (this.writes) this.writes.active = false
  }
  /** Skip silent pre-roll in a stateless export while preserving the
   * original output grid. The caller must establish that no source,
   * processor or modulation requires signal history before this sample. */
  seekOutputSample(frameIndex: number) {
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0)
      throw new RangeError('Invalid output sample index')
    this.seek(0)
    this.samples = frameIndex
  }
  setLoop(loop?: Range) {
    this.loop = loop && loop.end > loop.start ? loop : undefined
  }
  /** Announce a known range boundary before rendering to include all lookahead.
   * Sources stop there while inserts and held voices are allowed to decay. */
  releaseSources(frame = this.frame) {
    this.releaseAt = Math.min(frame, this.releaseAt)
    for (const strip of this.strips) strip.midi?.releaseSources(this.releaseAt)
  }
  get primed() {
    return this.prime === 0
  }
  timingChanged(previous: Renderer) {
    if (this.latency !== previous.latency) return true
    if (!this.latency) return false
    for (const strip of this.strips) {
      const prior = previous.map.get(strip.track.id)
      if (!prior || strip.rack.moved(prior.rack)) return true
    }
    return false
  }
  /** A mute, reroute or bypass before a compensated stage cannot reach
   * the output until its downstream queues drain. Starting the monitor
   * crossfade immediately would waste it on two identical histories. */
  transitionLag(previous: Renderer) {
    if (!this.latency) return 0
    if (previous.strips.length !== this.strips.length) return this.latency
    const head = wrap(this.frame + this.latency * this.step, this.loop)
    let lag = 0
    for (const strip of this.strips) {
      const old = previous.map.get(strip.track.id)
      if (
        !old ||
        old.muted !== strip.muted ||
        old.audible !== strip.audible ||
        old.track.output !== strip.track.output ||
        old.routes.length !== strip.routes.length ||
        old.audio.items.length !== strip.audio.items.length ||
        old.track.instrument?.type !== strip.track.instrument?.type
      )
        return this.latency
      const a = old.audio.items,
        b = strip.audio.items
      if (old.audio.first(head) !== strip.audio.first(head)) return this.latency
      for (
        let i = strip.audio.first(head);
        i < b.length && (a[i].start <= head || b[i].start <= head);
        i = strip.audio.next(head, i + 1)
      ) {
        const left = a[i].clip,
          right = b[i].clip
        if (
          left.id !== right.id ||
          left.assetId !== right.assetId ||
          left.offset !== right.offset ||
          left.start !== right.start ||
          left.length !== right.length ||
          left.speed !== right.speed ||
          left.reverse !== right.reverse ||
          left.channel !== right.channel ||
          !!this.stretchPreview?.has(right.id) !== !!previous.stretchPreview?.has(left.id) ||
          left.channelRight !== right.channelRight
        )
          return this.latency
      }
      for (const [id, branch] of strip.rack.members) {
        const original = old.rack.members.get(id)
        if (!original || branch.dsp.type !== original.dsp.type)
          lag = Math.max(lag, this.latency - branch.offset)
      }
      for (const [id, branch] of old.rack.members) {
        if (!strip.rack.members.has(id)) lag = Math.max(lag, this.latency - branch.offset)
      }
    }
    return lag
  }
  compensationSpan(samples: number) {
    return this.handoff?.oldSpan(samples) ?? samples
  }
  /** During a latency reduction the old graph still owns these audible
   * samples. Its source head is already ahead by exactly this interval. */
  advanceCompensation(samples: number) {
    this.samples += samples
    this.handoff?.advanceOld(samples)
    if (this.handoff?.done) this.handoff = undefined
  }
  inherit(previous: Renderer, sameMaterial = false, mode: 'direct' | 'handoff' | 'preview' = 'direct') {
    if (this.latency === previous.latency || mode !== 'direct') {
      const compatibleRoutes = this.liveMidi?.signature === previous.liveMidi?.signature
      if (this.frame === previous.frame) {
        this.anchor = previous.anchor
        this.samples = previous.samples
      }
      const handoff = mode === 'handoff' ? new RackHandoff() : undefined
      this.prime = mode === 'preview' ? this.latency : previous.prime
      this.tapLine?.inherit(previous.tapLine)
      this.print?.line?.inherit(previous.print?.line)
      if (previous.liveMidi) this.liveMidi?.inherit(previous.liveMidi)
      const sourceFrame = wrap(
        previous.anchor + (previous.samples + previous.latency - previous.prime) * previous.step,
        previous.loop,
      )
      for (const strip of this.strips) {
        const prior = previous.map.get(strip.track.id)
        if (prior) strip.inherit(prior, sourceFrame, sameMaterial, compatibleRoutes, handoff)
      }
      if (handoff) {
        const wait = handoff.prepare(previous.latency, this.latency)
        this.prime = this.latency - previous.latency + wait
        if (!handoff.done) this.handoff = handoff
        return wait
      }
    }
    return 0
  }
  note(trackId: string, pitch: number, velocity: number, channel = 0) {
    if (this.liveMidi) this.liveMidi.note(trackId, pitch, velocity, channel)
    else this.deliverNote(trackId, pitch, velocity, channel)
  }
  private deliverNote = (trackId: string, pitch: number, velocity: number, channel: number) => {
    const strip = this.map.get(trackId)
    if (!strip?.muted || !velocity) strip?.midi?.note(pitch, velocity, channel)
    const list = this.modulators.get(trackId)
    if (list) for (let i = 0; i < list.length; i++) list[i].note(pitch, velocity, channel)
  }
  control(trackId: string, cc: number, value: number, channel = 0) {
    if (this.liveMidi) this.liveMidi.control(trackId, cc, value, channel)
    else this.deliverControl(trackId, cc, value, channel)
  }
  private deliverControl = (trackId: string, cc: number, value: number, channel: number) => {
    this.map.get(trackId)?.midi?.control(cc, value, channel)
    const list = this.modulators.get(trackId)
    if (list) for (let i = 0; i < list.length; i++) list[i].control(cc, value, channel)
  }
  mix(moves: MixerMove[], smooth = true) {
    const length = smooth ? Math.round(this.rate * 0.005) : 0
    const sourceFrame = wrap(this.anchor + (this.samples + this.latency - this.prime) * this.step, this.loop)
    for (const move of moves) this.map.get(move.id)?.mix(move, length, sourceFrame)
  }
  warm() {
    const left = new Float32Array(128),
      right = new Float32Array(128)
    // Exercise both steady-state and control-smoothing loops while muted.
    // Levels remain unchanged. The discarded data never enters an output.
    for (const strip of this.strips) {
      strip.volume?.warmGain()
      strip.inputLevel?.warmGain()
      const t = strip.track
      strip.mix(
        {
          id: t.id,
          gainDb: t.gainDb,
          trimDb: t.trimDb ?? 0,
          polarity: !!t.polarity,
          pan: t.pan,
          panRight: t.panRight ?? 1,
          width: t.width ?? 1,
          sends: t.sends.map((s) => s.db),
          levels: t.clips.slice(0, 1).map((c) => ({ id: c.id, gainDb: c.gainDb })),
        },
        240,
      )
    }
    for (let i = 0; i < 48; i++) {
      this.render(left, right)
      if (i % 16 === 15) this.meters()
    }
    this.seek(0)
  }
  panic() {
    this.liveMidi?.reset()
    for (let i = 0; i < this.strips.length; i++) {
      this.strips[i].midi?.panic()
      const events = this.strips[i].modulation?.events
      if (events) for (let j = 0; j < events.length; j++) events[j].reset()
    }
  }
  /** Call at UI meter cadence. Keys are track IDs for post-fader peaks,
   * pre:<track ID> for post-insert pre-fader peaks and gr:<effect ID> for
   * current gain reduction in dB. */
  vocalMeters(out: Meters) {
    for (const strip of this.strips) {
      if (strip.muted) continue
      for (const [id, member] of strip.rack.members) {
        const v = member.dsp.vocal
        if (v) {
          out['vocal:' + id] = [v.hz, v.cents]
          out['voicing:' + id] = [v.confidence, member.dsp.mask ?? 0]
        }
      }
    }
  }
  meters(): Meters {
    const out: Meters = Object.create(null)
    for (const strip of this.strips) {
      out[strip.track.id] = [strip.peakL, strip.peakR]
      out['pre:' + strip.track.id] = [strip.preL, strip.preR]
      strip.modulation?.meters(out)
      for (const [id, member] of strip.rack.members) {
        if (member.dsp.reduction) out['gr:' + id] = [member.dsp.reduction, member.dsp.reduction]
      }
      strip.peakL = strip.peakR = strip.preL = strip.preR = 0
    }
    return out
  }
  render(
    left: Float32Array,
    right: Float32Array,
    offset = 0,
    length = left.length - offset,
    preview = false,
    prepare = false,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ): void {
    if (offset < 0 || length < 0 || offset + length > Math.min(left.length, right.length))
      throw new RangeError('Invalid stereo render range')
    const strips = this.strips
    const step = this.step
    while (length > 0 || (prepare && !preview && this.prime > 0)) {
      const priming = !preview && this.prime > 0
      let n = Math.min(BLOCK, priming ? this.prime : length)
      if (this.handoff) n = this.handoff.newSpan(n)
      const sample = this.samples + this.latency - this.prime
      const frame = this.anchor + sample * step
      if (this.writes) this.writes.sourceFrame = frame
      const sourceFrame = wrap(frame, this.loop)
      const sourceOrigin = this.anchor + (sourceFrame - frame)
      if (this.loop && this.latency) {
        for (let k = 0; k < this.offsets.length; k++) {
          const local = wrap(frame - this.offsets[k] * step, this.loop)
          n = Math.min(n, Math.max(1, Math.ceil((this.loop.end - local) / step - 1e-8)))
        }
      }
      if (sourceFrame < this.releaseAt)
        n = Math.min(n, Math.max(1, Math.ceil((this.releaseAt - sourceFrame) / step - 1e-8)))
      if (this.liveMidi?.pending) n = this.liveMidi.span(sourceFrame, step, n)
      if (this.aux) {
        this.aux.l.fill(0, 0, n)
        this.aux.r.fill(0, 0, n)
      }
      if (this.auxB) {
        this.auxB.l.fill(0, 0, n)
        this.auxB.r.fill(0, 0, n)
      }
      for (let i = 0; i < strips.length; i++) {
        strips[i].l.fill(0, 0, n)
        strips[i].r.fill(0, 0, n)
      }
      for (let i = 0; i < strips.length; i++)
        strips[i].source(sourceFrame, step, n, preview, this.releaseAt, sourceOrigin, sample)
      for (let i = 0; i < strips.length; i++) strips[i].process(frame, step, n, this.loop)
      if (this.handoff) {
        this.handoff.advanceNew(n)
        if (this.handoff.done) this.handoff = undefined
      }
      if (this.print && !preview) {
        for (let tap: PrintTap | undefined = this.print; tap; tap = tap.next) {
          if (tap.line) tap.line.run(tap.track, tap.aligned!, n)
          if (!priming && !prepare) {
            const output = tap.aligned ?? tap.track
            tap.sink(output.l, output.r, n, this.frame)
          }
        }
      }
      this.tapLine?.run(this.bus, this.bus, n)
      if (priming) {
        this.prime -= n
        continue
      }
      const l = this.bus.l,
        r = this.bus.r
      if (this.aux && cueL && cueR) {
        for (let j = 0; j < n; j++) {
          cueL[offset + j] = this.aux.l[j]
          cueR[offset + j] = this.aux.r[j]
        }
      }
      if (this.auxB && cueBL && cueBR) {
        for (let j = 0; j < n; j++) {
          cueBL[offset + j] = this.auxB.l[j]
          cueBR[offset + j] = this.auxB.r[j]
        }
      }
      for (let j = 0; j < n; j++) {
        left[offset + j] = l[j]
        right[offset + j] = r[j]
      }
      if (!preview) this.samples += n
      length -= n
      offset += n
    }
  }
}
