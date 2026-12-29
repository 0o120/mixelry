import type { CueMix, PCM, Song, Sources } from '../model'
import { VOCAL, type VoiceMonitor } from '../vocal/settings'
import { vocalLatency } from '../vocal/dsp/kernel'
import { RATE } from '../model'
import { endFrame, routing } from './graph'
import { effectActive, oversampleFactor } from './effect-core'
import { bound } from './math'
import {
  CHUNK,
  MAX_INPUT_CHANNELS,
  PROCESSOR,
  type Audition,
  type CueBus,
  type FeederControl,
  type Recorded,
  type Report,
  type Request,
} from './protocol'
import { DEFAULT_CACHE_BYTES, type SourceMap } from './pages'
import type { Meters } from './render'
import { bankStep, kernelFor, kernelKey, type Kernel } from './sample'
import workletURL from './worklet.ts?worker&url'
import { mixerMoves, sameRenderState } from './edits'
import { sharedCapture, type CaptureRing } from './capture-ring'
import { projectFrame, projectPass } from './time'
import { PlaybackPressure } from './pressure'
import { copyIR, prepareIR, IR_VARIANTS, type StereoKernel } from './convolution'
import type { ScrubOptions, ScrubStart } from './scrub'
import type { WindowListener } from './observe'
import { sameTargets, validateWrite, type WriteMonitorEntry } from './write-monitor'
export type { WriteMonitorEntry } from './write-monitor'
export type { ScrubOptions } from './scrub'
export type { CueBus } from './protocol'
export { MAX_INPUT_CHANNELS } from './protocol'

function completion<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
type Preview = {
  id: number
  config: ScrubStart
  original: number
  move: number
  frame: number
  speed: number
  at: number
  sent: boolean
  waiting: boolean
  closing: boolean
  cue?: CueBus
  start: ReturnType<typeof completion<void>>
  end: ReturnType<typeof completion<number>>
  error?: Error
  timer?: ReturnType<typeof setTimeout>
  movement?: ReturnType<typeof setTimeout>
}

type Block = { offset: number; channels: Float32Array[] }
type Session = {
  start: number
  rate: number
  channels: number
  blocks: Block[]
  frames: number
  threshold: number
  committed: number
  streamed: boolean
  requestedStop: boolean
  busId?: string
  quantized?: boolean
  interrupted?: boolean
}
type Launch = {
  token: number
  frame: number
  song: Song
  sources: Sources
  resolve: (frame: number) => void
  reject: (error: Error) => void
}

function collect(take: Session, frames: number, gaps: number): Recorded {
  if (take.streamed) {
    return {
      start: take.start,
      channelCount: take.channels,
      pcm: { rate: take.rate, channels: [] },
      gaps,
      frames,
      streamed: true,
      uncommitted: take.blocks,
      interrupted: take.interrupted,
    }
  }
  const channels = Array.from({ length: take.channels }, () => new Float32Array(frames))
  for (const block of take.blocks) {
    for (let c = 0; c < channels.length; c++) channels[c].set(block.channels[c], block.offset)
  }
  return {
    start: take.start,
    channelCount: take.channels,
    pcm: { rate: take.rate, channels },
    gaps,
    frames,
    streamed: false,
    interrupted: take.interrupted,
  }
}

/** Owns a single context. No AudioContext is created at application boot.
 * The audio clock drives actual rendering. frame() only interpolates the
 * display from timestamped worklet reports at the device's native rate.
 */
export class Transport {
  onerror?: (message: string) => void
  onended?: () => void
  onmeter?: (meters: Meters) => void
  onchunk?: (pcm: PCM, offset: number, index: number) => void
  oncapturestop?: (reason: string) => void
  readonly diagnostics = {
    rate: 0,
    quantum: 0,
    baseLatency: 0,
    outputLatency: 0,
    gaps: 0,
    faults: 0,
    freeBuffers: 0,
    interruptions: 0,
    generation: 0,
    inputChannels: 0,
    inputPeaks: new Float32Array(MAX_INPUT_CHANNELS),
    inputLayoutChanges: 0,
    latency: 0,
    bytes: 0,
    limit: DEFAULT_CACHE_BYTES,
    blocks: 0,
    underruns: 0,
    missingFrames: 0,
    evictions: 0,
    capturePath: 'transfer',
    resampleSimdFrames: 0,
    resampleWasmFrames: 0,
    resampleJsFrames: 0,
    plans: 0,
    writePlans: 0,
    writeMoves: 0,
    mixerBatches: 0,
    coalesced: 0,
    meterHz: 25,
    pressure: false,
    skippedDeviceFrames: 0,
    irBanks: 0,
    clockDiscontinuities: 0,
    steadyFrames: 0,
    inputSteadyFrames: 0,
    midiOverflows: 0,
    processorFailures: 0,
    clockDeltas: [] as { at: number; delta: number; affectedCapture: boolean; corrected: boolean }[],
    correctedClockReads: 0,
    inputClockLoss: 0,
  }
  private ctx: AudioContext | null = null
  private node?: AudioWorkletNode
  private processorError?: () => void
  private mainMonitor?: GainNode
  private cueNode?: GainNode
  private cueMonitor?: GainNode
  private cueSink?: MediaStreamAudioDestinationNode
  private cueBNode?: GainNode
  private cueBMonitor?: GainNode
  private cueBSink?: MediaStreamAudioDestinationNode
  private cueActive = false
  private cueBus: CueBus = 'a'
  private listenIntent = 0
  private measurement?: AbortController
  private feeder?: Worker
  private reference: Song | null = null
  private referenceToken = 0
  private referenceWaiting = false
  private observer?: { id: string; token: number; listener: WindowListener }
  private revision = 0
  private queued?: Launch
  private preview?: Preview
  private stopJob?: {
    frame: number
    token: number
    resolve: (frame: number) => void
    reject: (error: Error) => void
  }
  private until?: number
  private lastClock = 0
  private epoch = 0
  private warming?: { input: boolean; resolve: () => void; reject: (error: Error) => void }
  private pressure = new PlaybackPressure()
  private nextPressure = 0
  private sequence = 0
  private writing?: { token: number; entries: WriteMonitorEntry[]; pass: number; end: number }
  private playIntent = 0
  private inputIntent = 0
  private arming?: { gen: number; resolve: () => void; reject: (cause: Error) => void }
  private source?: MediaStreamAudioSourceNode
  private stream: MediaStream | null = null
  private loading?: Promise<void>
  private ready?: () => void
  private song?: Song
  private stretchPreview?: ReadonlySet<string>
  private sources: Sources = Object.create(null)
  private loaded = new Map<string, PCM>()
  private kernels = new Set<string>()
  private impulseBanks = new Map<string, Set<StereoKernel>>()
  private sent?: { song: Song; sources: Sources }
  private inFlight = 0
  private dirty = false
  private publishTimer?: ReturnType<typeof setTimeout>
  private lastPlan = -Infinity
  private gen = 0
  private cursor = 0
  private origin = 0
  private wraps = 0
  private at = -1
  private running = false
  private count = false
  private waiting = false
  private metronome = false
  private monitoring = false
  private tuningRateWarning = false
  private voiceMonitor?: VoiceMonitor
  private monitorToken = 0
  onmonitorfailed?: () => void
  private take?: Session
  private ring?: CaptureRing
  private drain?: Promise<Recorded>
  private drainTimer?: ReturnType<typeof setTimeout>
  private complete?: (result: Recorded) => void
  private failure?: (cause: Error) => void
  private failed = false
  private latency: AudioContextLatencyCategory = 'interactive'
  private fastPath = false
  private readonly sampleRate: number | 'device'

  constructor(options: { sampleRate?: number | 'device' } = {}) {
    this.sampleRate = options.sampleRate ?? RATE
  }

  get context() {
    return this.ctx
  }
  /** Post-monitor tap for an AnalyserNode or a local meter. */
  get output(): AudioNode | null {
    return this.node ?? null
  }
  get cueOutput(): AudioNode | null {
    return this.cueNode ?? null
  }
  get cueBOutput(): AudioNode | null {
    return this.cueBNode ?? null
  }
  get auditionedCue(): CueBus | undefined {
    return this.cueActive ? this.cueBus : undefined
  }
  /** One replaceable stereo post-insert, pre-fader spectrum tap. No device
   * is started by subscribing. Arrays are caller-owned snapshots. */
  observeChannel(id: string, listener: WindowListener): () => void {
    const token = ++this.sequence
    this.observer = { id, listener, token }
    this.post({ op: 'observe', id, token })
    return () => {
      if (this.observer?.token !== token) return
      this.observer = undefined
      this.post({ op: 'observe', token })
    }
  }
  get auditioningCue() {
    return this.cueActive
  }
  get playing() {
    return this.running
  }
  get recording() {
    return !!this.take
  }
  get countingIn() {
    return this.count
  }
  get buffering() {
    return this.preview?.waiting ?? (this.waiting || this.referenceWaiting)
  }
  get scrubbing() {
    return !!this.preview
  }
  get scheduledStopFrame() {
    return this.stopJob?.frame ?? this.until
  }
  get preRolling() {
    return !!this.take?.quantized && this.frame() < this.take.start
  }
  get lowLatencyActive() {
    return this.fastPath
  }
  get playbackStats() {
    const context = this.ctx as
      (AudioContext & { playbackStats?: { toJSON(): Record<string, number> } }) | null
    return context?.playbackStats?.toJSON?.() ?? null
  }

  private post(data: Request) {
    this.node?.port.postMessage(data)
  }
  private restartClock() {
    this.diagnostics.steadyFrames = this.diagnostics.inputSteadyFrames = 0
    this.diagnostics.inputChannels = 0
    this.diagnostics.inputPeaks.fill(0)
    this.post({ op: 'stabilize', epoch: ++this.epoch })
  }
  private steady(input: boolean) {
    const frames = input ? this.diagnostics.inputSteadyFrames : this.diagnostics.steadyFrames
    return !!this.ctx && this.ctx.state === 'running' && frames > this.ctx.sampleRate * 0.08
  }
  private waitForClock(input: boolean) {
    if (this.steady(input)) return Promise.resolve()
    if (this.warming) return Promise.reject(new Error('Recording is already being prepared.'))
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.warming = undefined
        reject(
          new Error(
            input
              ? 'No stable microphone input. Reconnect the input or select another device.'
              : 'The audio device did not start. Resume audio and retry.',
          ),
        )
      }, 4000)
      this.warming = {
        input,
        resolve: () => {
          clearTimeout(timer)
          this.warming = undefined
          resolve()
        },
        reject: (e) => {
          clearTimeout(timer)
          this.warming = undefined
          reject(e)
        },
      }
    })
  }
  private sendPlan(data: Extract<Request, { op: 'plan' | 'compare' | 'schedule' }>) {
    if (!this.node) return
    // Make a private copy on the control thread, then hand off ownership.
    // Deserializing many megabytes inside the audio thread can consume an
    // entire buffer period before even the first playback callback.
    const transfer: ArrayBuffer[] = []
    data.kernels = data.kernels.map((k) => {
      const values = k.values.slice()
      transfer.push(values.buffer)
      return { ...k, values }
    })
    if (data.song && this.ctx) {
      for (const channel of [...data.song.tracks, data.song.master]) {
        for (const fx of channel.effects) {
          if (fx.type !== 'convolution' || !fx.assetId || !effectActive(channel, fx)) continue
          const pcm = this.loaded.get(fx.assetId)
          if (!pcm) continue
          const bank = prepareIR(this.ctx.sampleRate, bound(fx.params.maxSeconds ?? 1, 0.01, 2), pcm)
          let variants = this.impulseBanks.get(fx.assetId)
          if (!variants) {
            variants = new Set()
            this.impulseBanks.set(fx.assetId, variants)
          }
          if (variants.has(bank)) continue
          if (variants.size >= IR_VARIANTS) variants.delete(variants.values().next().value!)
          variants.add(bank)
          ;(data.impulses ??= []).push({ id: fx.assetId, kernel: copyIR(bank, transfer) })
          this.diagnostics.irBanks++
        }
      }
    }
    this.copySources(data.sources, transfer)
    this.node.port.postMessage(data, transfer)
  }
  private copySources(sources: SourceMap, transfer: ArrayBuffer[]) {
    for (const [id, source] of Object.entries(sources)) {
      if (source.stream) continue
      const channels = source.channels.map((samples) => {
        const copy = samples.slice()
        transfer.push(copy.buffer)
        return copy
      })
      sources[id] = { rate: source.rate, channels }
    }
  }
  private async load(context: AudioContext) {
    if (!context.audioWorklet)
      throw new Error('AudioWorklet needs a secure browser context. Use HTTPS or a local development server.')
    const needsTuneWarmup =
      !!this.song &&
      [this.song.master, ...this.song.tracks].some((track) =>
        track.effects.some((effect) => effect.type === VOCAL && effectActive(track, effect)),
      )
    const large =
      needsTuneWarmup ||
      (this.song?.tracks.length ?? 0) >= 48 ||
      (this.song?.tracks.reduce((count, track) => count + track.effects.filter((e) => e.enabled).length, 0) ??
        0) >= 96
    // Cold graphs, including the first pitch detector and compensated
    // vocal path, can otherwise spend their initial callback budget
    // deserializing the plan and tiering up loops. Warm under suspension,
    // before playback or capture can begin. No existing context is stopped.
    if (large) await context.suspend()
    else if (context.state !== 'running') await context.resume()
    await context.audioWorklet.addModule(workletURL)
    if (this.ctx !== context) return
    const node = new AudioWorkletNode(context, PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 3,
      outputChannelCount: [2, 2, 2],
      channelCountMode: 'max',
      channelInterpretation: 'discrete',
    })
    this.node = node
    this.pressure = new PlaybackPressure()
    this.diagnostics.meterHz = 25
    this.diagnostics.pressure = false
    node.port.onmessage = (event: MessageEvent<Report>) => {
      if (this.node === node) this.receive(event.data)
    }
    this.processorError = () => {
      if (this.node !== node) return
      this.failed = true
      this.diagnostics.processorFailures++
      this.diagnostics.interruptions++
      if (this.take) this.take.interrupted = true
      this.running = false
      this.count = false
      this.disconnect()
      this.onerror?.(
        'Audio processing stopped. Finish any recorded take, then press Play to restart the engine.',
      )
      if (this.complete && this.take) this.finalizeInterrupted()
      else if (this.take)
        this.oncapturestop?.('The audio processor failed. Preserve the available recording.')
    }
    node.onprocessorerror = this.processorError
    node.addEventListener('processorerror', this.processorError)
    this.failed = false
    this.loaded.clear()
    this.kernels.clear()
    this.impulseBanks.clear()
    if (this.song) this.plan(this.song, this.sources)
    if (this.observer) this.post({ op: 'observe', id: this.observer.id, token: this.observer.token })
    this.post({
      op: 'monitor',
      enabled: this.monitoring,
      voice: this.voiceMonitor,
      token: ++this.monitorToken,
    })
    if (this.stream) this.connectInput()
    this.mainMonitor = context.createGain()
    this.cueNode = context.createGain()
    this.cueMonitor = context.createGain()
    this.cueMonitor.gain.value = 0
    node.connect(this.mainMonitor, 0)
    node.connect(this.cueNode, 1)
    this.mainMonitor.connect(context.destination)
    this.cueNode.connect(this.cueMonitor)
    this.cueMonitor.connect(context.destination)
    if (this.song?.cueB) this.ensureCueB()
    this.restartClock()
    if (large) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 800)
        this.ready = () => {
          clearTimeout(timeout)
          resolve()
        }
        this.post({ op: 'warm', vocal: needsTuneWarmup })
      })
      this.ready = undefined
      if (this.ctx === context) await context.resume()
    }
    // A replacement worklet begins at generation zero. Synchronize it
    // before waiting for capture readiness, otherwise every clock report
    // after a context change or processor restart looks stale.
    if (this.node === node) {
      this.at = -1
      this.waiting = false
      this.nextPressure = 0
      if (this.song) this.post({ op: 'seek', gen: ++this.gen, frame: this.cursor })
    }
  }
  async resume() {
    if (!this.ctx || this.ctx.state === 'closed') {
      if (!globalThis.AudioContext) throw new Error('Web Audio is unavailable in this browser.')
      let context: AudioContext
      const options: AudioContextOptions = { latencyHint: this.latency }
      if (this.sampleRate !== 'device') options.sampleRate = this.sampleRate
      try {
        context = new AudioContext(options)
      } catch (cause) {
        if (!(cause instanceof DOMException) || cause.name !== 'NotSupportedError' || !options.sampleRate)
          throw cause
        context = new AudioContext({ latencyHint: this.latency })
      }
      this.ctx = context
      this.diagnostics.rate = context.sampleRate
      this.diagnostics.baseLatency = context.baseLatency
      this.diagnostics.outputLatency = context.outputLatency || 0
      context.onstatechange = () => {
        if (context === this.ctx && context.state !== 'running' && this.node) this.restartClock()
        if (context === this.ctx && context.state !== 'running' && this.running) {
          this.diagnostics.interruptions++
          if (this.take) {
            this.take.interrupted = true
            this.oncapturestop?.('The browser interrupted audio. Finishing the available recording.')
          }
          this.onerror?.('Audio was interrupted by the browser or device. Resume audio or finish the take.')
        }
      }
    }
    const ctx = this.ctx
    if (!this.node && !this.loading) {
      const loading = this.load(ctx)
        .catch((error) => {
          if (this.ctx === ctx) this.disconnect()
          throw error
        })
        .finally(() => {
          if (this.loading === loading) this.loading = undefined
        })
      this.loading = loading
    }
    if (this.loading) await this.loading
    else if (ctx.state !== 'running') await ctx.resume()
    if (!this.node || ctx !== this.ctx) throw new Error('The audio engine was closed.')
    this.flushPlan()
  }
  private disconnect() {
    this.measurement?.abort()
    this.writing = undefined
    this.diagnostics.inputChannels = this.diagnostics.inputSteadyFrames = 0
    this.diagnostics.inputPeaks.fill(0)
    this.playIntent++
    this.inputIntent++
    if (this.preview)
      this.previewFinished(this.preview.original, false, new Error('Audio preview was interrupted.'), true)
    this.cancelSchedule()
    this.cancelStop()
    this.warming?.reject(new Error('The audio device disconnected before recording.'))
    this.ready?.()
    this.ready = undefined
    if (this.arming) {
      this.arming.reject(new Error('The audio device was disconnected before recording.'))
      this.arming = undefined
      if (!this.drain) this.take = this.ring = undefined
    }
    clearTimeout(this.publishTimer)
    this.publishTimer = undefined
    this.sent = undefined
    this.inFlight = 0
    this.dirty = false
    this.feeder?.terminate()
    this.feeder = undefined
    this.releaseCueStream()
    this.releaseCueStream('b')
    this.mainMonitor?.disconnect()
    this.cueMonitor?.disconnect()
    this.cueNode?.disconnect()
    this.cueBMonitor?.disconnect()
    this.cueBNode?.disconnect()
    this.cueBMonitor = this.cueBNode = undefined
    this.listenIntent++
    this.mainMonitor = this.cueMonitor = this.cueNode = undefined
    this.cueActive = false
    this.source?.disconnect()
    this.source = undefined
    if (this.node) {
      this.node.port.onmessage = null
      this.node.onprocessorerror = null
      if (this.processorError) this.node.removeEventListener('processorerror', this.processorError)
    }
    this.processorError = undefined
    this.node?.disconnect()
    this.node?.port.close()
    this.node = undefined
  }
  async close() {
    if (this.take) throw new Error('Finish the recording before closing audio.')
    if (this.preview) await this.endScrub()
    this.running = this.count = false
    this.disconnect()
    const ctx = this.ctx
    this.ctx = null
    this.loading = undefined
    if (ctx) ctx.onstatechange = null
    this.stream = null
    this.reference = null
    this.referenceToken = 0
    this.referenceWaiting = false
    this.monitoring = false
    this.voiceMonitor = undefined
    this.monitorToken++
    this.loaded.clear()
    this.kernels.clear()
    this.impulseBanks.clear()
    if (ctx && ctx.state !== 'closed') await ctx.close()
  }
  async mode(mode: 'tracking' | 'mixing') {
    if (this.playing || this.recording || this.stream || this.preview)
      throw new Error('Stop and disarm before changing latency mode.')
    this.latency = mode === 'tracking' ? 'interactive' : 'playback'
    if (this.ctx) await this.close()
  }
  private ensureCueB() {
    const ctx = this.ctx,
      node = this.node
    if (!ctx || !node || this.cueBNode) return
    const outlet = ctx.createGain(),
      monitor = ctx.createGain()
    monitor.gain.value = 0
    node.connect(outlet, 2)
    outlet.connect(monitor)
    monitor.connect(ctx.destination)
    this.cueBNode = outlet
    this.cueBMonitor = monitor
  }
  async measureCueBridge(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (this.measurement) throw Error('An internal measurement is already running.')
    const check = () => {
      if (this.playing || this.recording || this.scrubbing || this.stream || this.cueSink || this.cueBSink)
        throw Error('Stop playback and disconnect live inputs and separate outputs before measuring.')
    }
    check()
    const control = new AbortController()
    this.measurement = control
    const abort = () => control.abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      await this.resume()
      const { measureBridge } = await import('./cue-delay')
      control.signal.throwIfAborted()
      check()
      const result = await measureBridge(this.ctx!, control.signal)
      check()
      return result
    } finally {
      signal?.removeEventListener('abort', abort)
      if (this.measurement === control) this.measurement = undefined
    }
  }
  private reconcileCues(song: Song) {
    if (song.cueB) this.ensureCueB()
    if (!song.cue) this.releaseCueStream()
    if (!song.cueB) this.releaseCueStream('b')
    if (this.cueActive && !(this.cueBus === 'a' ? song.cue : song.cueB)) this.crossfadeMonitor(false)
  }
  /** Expose only a browser-local destination. Routing to a second physical
   * device requires a separate, supported sink and a user gesture. */
  async cueStream(bus: CueBus = 'a') {
    this.measurement?.abort()
    const key = bus === 'a' ? 'cue' : 'cueB'
    if (!this.song?.[key]) throw new Error('Create a cue mix first.')
    await this.resume()
    if (!this.song?.[key] || !this.ctx) throw new Error('The cue mix was closed.')
    const sink = bus === 'a' ? 'cueSink' : 'cueBSink'
    const held = this[sink]
    if (held?.stream.active) return held.stream
    this.releaseCueStream(bus)
    if (bus === 'b') this.ensureCueB()
    const node = bus === 'a' ? this.cueNode : this.cueBNode
    if (!node) throw new Error('The cue output is unavailable.')
    const target = this.ctx.createMediaStreamDestination()
    node.connect(target)
    this[sink] = target
    return target.stream
  }
  releaseCueStream(bus: CueBus = 'a') {
    const sink = bus === 'a' ? 'cueSink' : 'cueBSink'
    const output = this[sink]
    if (!output) return
    const node = bus === 'a' ? this.cueNode : this.cueBNode
    node?.disconnect(output)
    for (const track of output.stream.getTracks()) track.stop()
    this[sink] = undefined
  }
  setCueMix(cue?: CueMix, bus: CueBus = 'a') {
    if (!this.song) throw new Error('Open a project first.')
    this.update({ ...this.song, [bus === 'a' ? 'cue' : 'cueB']: cue }, this.sources)
  }
  private crossfadeMonitor(cue: boolean, bus: CueBus = 'a') {
    if (!this.ctx || !this.mainMonitor || !this.cueMonitor) return
    const now = this.ctx.currentTime
    function ramp(param: AudioParam, target: number) {
      const level = param.value
      param.cancelScheduledValues(now)
      param.setValueAtTime(level, now)
      param.linearRampToValueAtTime(target, now + 0.008)
    }
    ramp(this.mainMonitor.gain, cue ? 0 : 1)
    ramp(this.cueMonitor.gain, cue && bus === 'a' ? 1 : 0)
    if (this.cueBMonitor) ramp(this.cueBMonitor.gain, cue && bus === 'b' ? 1 : 0)
    this.cueActive = cue
    this.cueBus = bus
  }
  async auditionCue(enabled: boolean, bus: CueBus = 'a') {
    if (this.preview) throw new Error('Finish audible scrubbing before switching monitors.')
    const key = bus === 'a' ? 'cue' : 'cueB'
    const ticket = ++this.listenIntent
    if (enabled && !this.song?.[key]) throw new Error('Create a cue mix first.')
    if (enabled) await this.resume()
    if (ticket !== this.listenIntent || this.preview) return
    if (enabled && !this.song?.[key]) throw new Error('The cue mix was closed.')
    if (enabled && bus === 'b') this.ensureCueB()
    this.crossfadeMonitor(enabled, bus)
  }
  /** Explicit tracking override. The saved song and offline render retain
   * their original parameters. The host can present these changes first. */
  bypassList(song = this.song): string[] {
    if (!song) return []
    const names: string[] = []
    for (const track of [...song.tracks, song.master]) {
      for (const fx of track.effects) {
        if (!effectActive(track, fx)) continue
        if (fx.type === 'limiter' && fx.params.lookahead > 0) names.push(track.name + ' • Limiter lookahead')
        if (fx.type === 'convolution') names.push(track.name + ' • Convolution')
        if (oversampleFactor(fx) > 1) names.push(track.name + ' • Oversampling')
      }
    }
    return names
  }
  lowLatency(enabled: boolean) {
    this.writeMonitor([])
    if (this.take || this.reference || this.preview)
      throw new Error('Finish recording or preview before changing latency compensation.')
    this.fastPath = enabled
    this.cancelSchedule()
    if (this.node && this.song) this.plan(this.song, this.sources)
    return enabled ? this.bypassList() : []
  }
  private forTracking(song: Song) {
    if (!this.fastPath) return song
    const configure = (t: Song['master']) => ({
      ...t,
      effects: t.effects.map((fx) => {
        if (!effectActive(t, fx)) return fx
        if (fx.type === 'convolution') return { ...fx, enabled: false }
        if (fx.type === 'limiter' && fx.params.lookahead > 0)
          return { ...fx, params: { ...fx.params, lookahead: 0 } }
        if (oversampleFactor(fx) > 1) return { ...fx, params: { ...fx.params, oversample: 1 } }
        return fx
      }),
    })
    return { ...song, tracks: song.tracks.map(configure), master: configure(song.master) }
  }
  private prepare(song: Song, sources: Sources, removeUnused: boolean) {
    const fresh: SourceMap = Object.create(null)
    const deviceRate = this.ctx?.sampleRate ?? RATE
    if (!vocalLatency(deviceRate)) {
      const unsupported = [...song.tracks, song.master].some((t) =>
        t.effects.some((e) => e.type === VOCAL && effectActive(t, e)),
      )
      if (unsupported && !this.tuningRateWarning)
        this.onerror?.('Vocal tune is bypassed at this device rate. Choose 32–96 kHz for corrected playback.')
      this.tuningRateWarning = unsupported
    } else this.tuningRateWarning = false
    const remove: string[] = []
    const kernels: Kernel[] = []
    const required = new Set<string>()
    const rate = this.ctx?.sampleRate ?? song.rate
    for (const track of [...song.tracks, song.master]) {
      for (const fx of track.effects) if (fx.assetId) required.add(fx.assetId)
      const stack = track.instrument ? [track.instrument] : []
      while (stack.length) {
        const instrument = stack.pop()!
        if (instrument.assetId) required.add(instrument.assetId)
        for (const zone of instrument.zones ?? []) required.add(zone.assetId)
        if (instrument.layers) stack.push(...instrument.layers)
      }
      for (const c of track.clips) {
        if (c.kind !== 'audio') continue
        required.add(c.assetId)
        if (removeUnused && this.stretchPreview?.has(c.id)) continue
        const pcm = sources[c.assetId]
        if (!pcm) continue
        const step = bankStep(c, pcm.rate, rate)
        const key = kernelKey(step)
        if (
          (c.speed * pcm.rate !== rate ||
            c.warp?.length ||
            !Number.isInteger(c.offset) ||
            song.rate !== rate) &&
          !this.kernels.has(key)
        ) {
          kernels.push(kernelFor(step))
          this.kernels.add(key)
        }
      }
    }
    for (const id of required) {
      const pcm = sources[id]
      if (pcm && this.loaded.get(id) !== pcm) {
        this.impulseBanks.delete(id)
        if (pcm.stream) {
          const { id, frames, channels, blockSize } = pcm.stream
          fresh[id] = { rate: pcm.rate, channels: [], stream: { id, frames, channels, blockSize } }
        } else fresh[id] = pcm
        this.loaded.set(id, pcm)
      }
    }
    if (removeUnused) {
      const retained = new Set<string>()
      for (const pending of [this.reference, this.queued?.song]) {
        if (!pending) continue
        for (const t of [...pending.tracks, pending.master]) {
          for (const c of t.clips) if (c.kind === 'audio') retained.add(c.assetId)
          for (const e of t.effects) if (e.assetId) retained.add(e.assetId)
          const stack = t.instrument ? [t.instrument] : []
          while (stack.length) {
            const instrument = stack.pop()!
            if (instrument.assetId) retained.add(instrument.assetId)
            for (const zone of instrument.zones ?? []) retained.add(zone.assetId)
            if (instrument.layers) stack.push(...instrument.layers)
          }
        }
      }
      for (const id of this.loaded.keys()) {
        if ((!required.has(id) || !sources[id]) && !retained.has(id)) {
          remove.push(id)
          this.loaded.delete(id)
          this.impulseBanks.delete(id)
        }
      }
    }
    const revision = this.setupFeeder()
    return { sources: fresh, remove, kernels, revision }
  }
  private setupFeeder() {
    const sources: Sources = Object.create(null)
    let count = 0
    for (const [id, source] of this.loaded) {
      if (!source.stream) continue
      sources[id] = { rate: source.rate, channels: [], stream: source.stream }
      count++
    }
    if (!count || !this.node || !this.song) {
      this.feeder?.terminate()
      this.feeder = undefined
      return 0
    }
    if (!this.feeder) {
      this.feeder = new Worker(new URL('./feeder.ts', import.meta.url), {
        type: 'module',
        name: 'mixelry media feeder',
      })
      this.feeder.onerror = () => {
        this.onerror?.('The audio feeder stopped. Reopen the project to reconnect streamed sources.')
        if (this.take) this.oncapturestop?.('A playback source could not be read.')
        else {
          this.stop()
          this.onended?.()
        }
      }
      const channel = new MessageChannel()
      const request: Request = { op: 'feeder', port: channel.port1 }
      const init: FeederControl = { op: 'connect', port: channel.port2 }
      this.node.port.postMessage(request, [channel.port1])
      this.feeder.postMessage(init, [channel.port2])
    }
    const revision = ++this.revision
    const plan: FeederControl = {
      op: 'plan',
      song: this.until === undefined ? this.song : { ...this.song, loopEnabled: false },
      reference: this.reference,
      sources,
      rate: this.ctx!.sampleRate,
      revision,
      launch: this.queued ? { song: this.queued.song, frame: this.queued.frame } : undefined,
      scrubClips: this.preview?.config.clipIds,
      stretchPreview: this.stretchPreview,
    }
    this.feeder.postMessage(plan)
    return revision
  }
  private plan(song: Song, sources: Sources) {
    const serial = ++this.sequence
    this.sendPlan({
      op: 'plan',
      song: this.forTracking(song),
      stretchPreview: this.stretchPreview,
      serial,
      ...this.prepare(song, sources, true),
    })
    this.post({ op: 'click', enabled: this.metronome })
    this.sent = { song, sources }
    this.lastPlan = performance.now()
    this.inFlight = serial
    this.dirty = false
    this.diagnostics.plans++
  }
  /** At most one normal change in flight and one newest snapshot retained.
   * Commands requiring a precise graph (Play, Record, Schedule, Note) flush
   * the newest state synchronously before posting the ordered command. */
  private flushPlan(immediate = true) {
    if (!this.dirty || !this.node || !this.song || (!immediate && this.inFlight)) return
    const song = this.song,
      sources = this.sources
    if (this.sent && this.sent.sources === sources && this.sent.song !== song) {
      const moves = mixerMoves(this.sent.song, song)
      if (moves) {
        const cue = this.sent.song.cue !== song.cue ? (song.cue ?? null) : undefined
        const cueB = this.sent.song.cueB !== song.cueB ? (song.cueB ?? null) : undefined
        this.dirty = false
        this.sent = { song, sources }
        if (moves.length || cue !== undefined || cueB !== undefined) {
          this.inFlight = ++this.sequence
          const end = moves.some((m) => m.effects)
            ? endFrame(this.forTracking(song), sources, this.ctx?.sampleRate ?? song.rate)
            : undefined
          this.post({ op: 'mix', serial: this.inFlight, moves, cue, cueB, end })
          this.diagnostics.mixerBatches++
        }
        return
      }
    }
    const remaining = 16 - (performance.now() - this.lastPlan)
    if (!immediate && remaining > 0) {
      this.publishTimer ??= setTimeout(() => {
        this.publishTimer = undefined
        try {
          this.flushPlan(false)
        } catch (e) {
          this.onerror?.(e instanceof Error ? e.message : 'Could not publish the audio graph.')
        }
      }, Math.ceil(remaining))
      return
    }
    this.plan(song, sources)
  }
  /** The first packet prepares any missing lanes on the live graph. The
   * remaining packets carry only scalar targets, never editor points. */
  writeMonitor(entries: WriteMonitorEntry[]): void {
    const active = this.writing
    if (!entries.length) {
      if (!active) return
      this.writing = undefined
      this.post({ op: 'write', token: active.token, pass: active.pass, entries: [] })
      this.sent = undefined
      this.dirty = true
      // A synchronous transaction can replace the song before restoration.
      queueMicrotask(() => {
        if (this.writing) return
        try {
          this.flushPlan(false)
        } catch (cause) {
          this.onerror?.(cause instanceof Error ? cause.message : 'Could not restore automation playback.')
        }
      })
      return
    }
    if (
      !this.song ||
      !this.node ||
      !this.running ||
      this.take ||
      this.reference ||
      this.preview ||
      this.queued
    )
      return
    validateWrite(entries)
    const pass = entries[0].pass ?? active?.pass ?? this.loopPass
    if (entries.some((e) => e.pass !== undefined && e.pass !== pass))
      throw new Error('Inconsistent automation loop pass.')
    if (active && active.pass === pass && sameTargets(active.entries, entries)) {
      const value = entries.every((e) => e.value === entries[0].value)
        ? entries[0].value
        : entries.map((e) => e.value)
      this.post({ op: 'writeValue', token: active.token, value })
      this.diagnostics.writeMoves++
      return
    }
    this.flushPlan()
    const token = ++this.sequence
    let end = 0
    for (const entry of entries) end = Math.max(end, entry.end)
    this.writing = { token, pass, end, entries: entries.map((e) => ({ ...e })) }
    this.post({ op: 'write', token, pass, entries, song: this.forTracking(this.song) })
    this.diagnostics.writePlans++
  }
  /** Pass the temporary resized arrangement while its native-rate print
   * runs. A normal update commits or cancels all temporary readers. */
  update(song: Song, sources: Sources, options?: { stretchPreview: readonly string[] }) {
    this.writeMonitor([])
    this.cancelSchedule()
    if (this.stopJob && song.loopEnabled && song.loop.end < this.stopJob.frame) this.cancelStop()
    if (this.take?.quantized && song.loopEnabled)
      throw new Error('Keep looping off until the scheduled recording is complete.')
    const busId = this.take?.busId
    if (busId && busId !== song.master.id && !song.tracks.some((track) => track.id === busId)) {
      this.oncapturestop?.('Recording source removed. Finishing the available take.')
      return
    }
    routing(song)
    this.reconcileCues(song)
    const preview = options?.stretchPreview
    // A temporary reader is never a scalar mixer edit. Keep the selection
    // out of Song so persisted clip properties cannot enable it.
    const previous = this.stretchPreview
    const selected = preview?.length ? new Set(preview) : undefined
    if ((selected?.size ?? 0) !== (previous?.size ?? 0) || preview?.some((id) => !previous?.has(id))) {
      this.sent = undefined
      this.stretchPreview = selected
    }
    this.song = song
    this.sources = sources
    if (this.node) {
      if (this.dirty) this.diagnostics.coalesced++
      this.dirty = true
      if (this.preview) {
        void this.endScrub().catch((e) => this.onerror?.(String(e)))
        return
      }
      this.flushPlan(false)
    }
  }
  compare(song: Song | null, sources: Sources, mode: Audition = 'a', gainDb = 0, vocalEdit = false) {
    this.writeMonitor([])
    if (this.preview) throw new Error('Finish audible scrubbing before comparing versions.')
    if (this.take) throw new Error('Finish recording before comparing versions.')
    if (song) routing(song)
    if (!this.node) throw new Error('Resume audio before comparing versions.')
    this.flushPlan()
    this.cancelSchedule()
    if (vocalEdit && this.reference && song) {
      const moves = mixerMoves(this.reference, song)
      // An audition can have a different insert from the main graph.
      // Send scalar changes only to the matching comparison renderer.
      if (
        moves?.length &&
        moves.every((m) => m.effects?.length && m.effects.every((e) => e.type === 'vocalTune'))
      ) {
        this.reference = song
        this.post({ op: 'referenceMix', moves, mode, gainDb })
        this.diagnostics.mixerBatches++
        return
      }
    }
    this.reference = song
    const token = (this.referenceToken = ++this.sequence)
    const same = !!(this.song && song && sameRenderState(this.song, song))
    const data = song
      ? this.prepare(song, sources, false)
      : { kernels: [], sources: {}, revision: this.setupFeeder() }
    this.sendPlan({ op: 'compare', song: song && this.forTracking(song), mode, gainDb, token, same, ...data })
  }
  switch(mode: Audition, gainDb = 0) {
    this.post({ op: 'switch', mode, gainDb })
  }
  continuous(enabled: boolean) {
    this.post({ op: 'continuous', enabled })
  }
  scheduleStop(frame: number): Promise<number> {
    if (this.preview) return Promise.reject(new Error('Finish audible scrubbing before scheduling a stop.'))
    if (!this.node || !this.running || !Number.isSafeInteger(frame) || frame < this.frame()) {
      return Promise.reject(new Error('Choose a future stop on a running transport.'))
    }
    if (this.stopJob) this.cancelStop()
    const token = ++this.sequence
    return new Promise<number>((resolve, reject) => {
      this.stopJob = { token, frame, resolve, reject }
      this.post({ op: 'stopAt', token, frame })
    })
  }
  cancelStop() {
    if (!this.stopJob && this.until === undefined) return
    this.stopJob?.reject(new DOMException('Transport stop cancelled.', 'AbortError'))
    this.stopJob = undefined
    this.post({ op: 'cancelStop' })
    const wasBounded = this.until !== undefined
    this.until = undefined
    if (wasBounded && this.feeder) this.prune()
  }
  get scheduledFrame() {
    return this.queued?.frame
  }
  private prune() {
    if (!this.node || !this.song) return
    const { sources, remove, revision } = this.prepare(this.song, this.sources, true)
    // A cancelled scene or reference may have installed a different
    // resident/streamed representation of the same immutable asset.
    const transfer: ArrayBuffer[] = []
    this.copySources(sources, transfer)
    const message: Request = { op: 'prune', sources, remove, revision }
    this.node.port.postMessage(message, transfer)
  }
  cancelSchedule() {
    if (!this.queued) return
    const launch = this.queued
    this.queued = undefined
    this.post({ op: 'cancel', token: launch.token })
    launch.reject(new DOMException('Launch cancelled.', 'AbortError'))
    this.prune()
  }
  async schedule(song: Song, sources: Sources, frame: number): Promise<number> {
    this.writeMonitor([])
    if (this.preview) throw new Error('Finish audible scrubbing before scheduling a launch.')
    if (!this.node || !this.running) throw new Error('Start playback before scheduling.')
    this.flushPlan()
    if (this.reference) throw new Error('Stop version comparison before scheduling.')
    if (!Number.isSafeInteger(frame) || frame < this.frame())
      throw new Error('Choose a future launch position.')
    if (this.take?.quantized && song.loopEnabled)
      throw new Error('Keep looping off during quantized recording.')
    const busId = this.take?.busId
    if (busId && song.master.id !== busId && !song.tracks.some((t) => t.id === busId))
      throw new Error('Keep the recording source available in the new scene.')
    routing(song)
    this.cancelSchedule()
    const token = ++this.sequence
    return new Promise<number>((resolve, reject) => {
      this.queued = { song, sources, token, frame, resolve, reject }
      try {
        const data = this.prepare(song, sources, false)
        this.sendPlan({ op: 'schedule', song: this.forTracking(song), frame, token, ...data })
      } catch (cause) {
        this.queued = undefined
        reject(cause)
        this.prune()
      }
    })
  }
  private startPreview(frame: number, rate: number, options: ScrubOptions, destination?: number) {
    this.writeMonitor([])
    if (!this.song) throw new Error('Open a song before scrubbing.')
    if (
      this.preview ||
      this.take ||
      this.warming ||
      this.reference ||
      this.queued ||
      this.scheduledStopFrame != null
    ) {
      throw new Error('Finish recording, comparison, range play or the queued scene before scrubbing.')
    }
    if (!Number.isFinite(frame) || !Number.isFinite(rate) || !Number.isFinite(options.gainDb ?? -12))
      throw new Error('Invalid scrub position, level or speed.')
    const clips = options.clipIds?.length ? new Set(options.clipIds) : undefined
    const tracks = options.trackIds?.length ? new Set(options.trackIds) : undefined
    const clipIds: string[] = []
    const clipGains: Record<string, number> = Object.create(null)
    for (const route of routing(this.song)) {
      const t = route.track
      if (!clips && !tracks && (t.muted || !route.audible)) continue
      if (tracks && !tracks.has(t.id)) continue
      for (const c of t.clips) {
        if (c.kind !== 'audio' || c.muted || !this.sources[c.assetId] || (clips && !clips.has(c.id))) continue
        clipIds.push(c.id)
        clipGains[c.id] = c.gainDb
      }
    }
    if (!clipIds.length) throw new Error('Choose a non-muted audio clip with available media to scrub.')
    const first = Math.max(0, Math.round(frame)),
      speed = bound(rate, -4, 4)
    const state: Preview = {
      id: ++this.sequence,
      config: {
        clipIds,
        clipGains,
        frame: first,
        speed,
        destination,
        gainDb: bound(options.gainDb ?? -12, -120, 0),
      },
      original: this.frame(),
      move: 0,
      frame: first,
      speed,
      at: -1,
      waiting: true,
      sent: false,
      closing: false,
      cue: this.auditionedCue,
      start: completion<void>(),
      end: completion<number>(),
    }
    this.preview = state
    void this.resume()
      .then(() => {
        if (this.preview !== state || state.closing) return
        if (state.cue) this.crossfadeMonitor(false)
        state.config.frame = state.frame
        state.config.speed = state.speed
        state.move = 0
        const revision = this.setupFeeder()
        this.post({ op: 'scrubStart', id: state.id, gen: ++this.gen, config: state.config, revision })
        state.sent = true
        state.timer = setTimeout(() => {
          if (this.preview !== state) return
          this.post({ op: 'scrubEnd', id: state.id })
          this.previewFinished(state.original, this.running, new Error('Audio preview did not start.'))
        }, 4000)
      })
      .catch((e) => {
        if (this.preview === state)
          this.previewFinished(state.original, this.running, e instanceof Error ? e : new Error(String(e)))
      })
    return state
  }
  /** Dry audio-clip preview with an independent signed cursor. The
   * scrubbing flag is set before awaiting context activation. */
  async beginScrub(frame: number, rate = 1, options: ScrubOptions = {}): Promise<void> {
    this.measurement?.abort()
    const state = this.startPreview(frame, rate, options)
    await state.start.promise
  }
  scrub(frame: number, rate: number) {
    const state = this.preview
    if (
      !state ||
      state.closing ||
      state.config.destination != null ||
      !Number.isFinite(frame) ||
      !Number.isFinite(rate)
    )
      return
    state.frame = Math.max(0, Math.round(frame))
    state.speed = bound(rate, -4, 4)
    state.at = -1
    state.move++
    if (!state.sent || state.movement) return
    state.movement = setTimeout(() => {
      state.movement = undefined
      if (this.preview === state && !state.closing) {
        this.post({ op: 'scrubMove', id: state.id, move: state.move, frame: state.frame, speed: state.speed })
      }
    }, 6)
  }
  scrubFrame(): number {
    const state = this.preview
    if (!state) return this.frame()
    if (state.at < 0 || state.waiting || !this.ctx) return Math.round(state.frame)
    const delta = bound(this.ctx.currentTime - state.at / this.ctx.sampleRate, 0, 0.12)
    return Math.max(0, Math.round(state.frame + state.speed * delta * (this.song?.rate ?? RATE)))
  }
  async endScrub(frame?: number): Promise<number> {
    const state = this.preview
    if (!state) return this.frame()
    const target = frame != null && Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : undefined
    if (!state.closing) {
      state.closing = true
      clearTimeout(state.movement)
      if (!state.sent || !this.node) {
        this.previewFinished(target ?? state.original, this.running)
        if (target != null) this.seek(target)
      } else {
        this.post({ op: 'scrubEnd', id: state.id, frame: target })
        clearTimeout(state.timer)
        state.timer = setTimeout(() => {
          if (this.preview === state)
            this.previewFinished(
              target ?? state.original,
              this.running,
              new Error('The device did not finish audio preview.'),
            )
        }, 3000)
      }
    }
    const position = await state.end.promise
    if (state.error) throw state.error
    return position
  }
  async jog(start: number, deltaFrames: number, options: ScrubOptions = {}): Promise<number> {
    if (!Number.isFinite(start) || !Number.isFinite(deltaFrames)) throw new Error('Invalid jog position.')
    if (this.preview) await this.endScrub()
    start = Math.max(0, Math.round(start))
    const destination = Math.max(0, start + Math.round(deltaFrames))
    if (destination === start) return start
    const rate = Math.sign(destination - start) * bound(Math.abs(options.rate ?? 1), 0.05, 4)
    const state = this.startPreview(start, rate, options, destination)
    await state.start.promise
    const position = await state.end.promise
    if (state.error) throw state.error
    return position
  }
  private previewFinished(frame: number, playing: boolean, error?: Error, detached = false) {
    const state = this.preview
    if (!state) return
    clearTimeout(state.timer)
    clearTimeout(state.movement)
    this.preview = undefined
    this.running = playing
    this.cursor = this.origin = Math.max(0, Math.round(frame))
    this.wraps = 0
    this.at = -1
    if (error) {
      state.error = error
      state.start.reject(error)
      if (!detached && state.config.destination === undefined) this.onerror?.(error.message)
    } else state.start.resolve()
    state.end.resolve(this.cursor)
    if (!detached && this.node) {
      if (state.cue && this.song?.[state.cue === 'a' ? 'cue' : 'cueB']) this.crossfadeMonitor(true, state.cue)
      if (this.dirty) this.flushPlan()
      else if (this.feeder) this.prune()
    }
  }
  private projected(time: number) {
    if (!this.ctx || this.at < 0) return Math.round(this.cursor)
    const elapsed = bound(time - this.at / this.ctx.sampleRate, -2, 0.25)
    const loop = this.until === undefined && this.song?.loopEnabled ? this.song.loop : undefined
    let frame = projectFrame(this.cursor, elapsed, this.song?.rate ?? RATE, this.origin, this.wraps, loop)
    if (this.scheduledStopFrame != null) frame = Math.min(frame, this.scheduledStopFrame)
    return Math.max(0, Math.round(frame))
  }
  private outputTime(timestampMs: number) {
    const ctx = this.ctx!
    const timestamp = ctx.getOutputTimestamp?.()
    return timestamp?.performanceTime && timestamp.contextTime != null && ctx.state === 'running'
      ? timestamp.contextTime + (timestampMs - timestamp.performanceTime) / 1000
      : ctx.currentTime + (timestampMs - performance.now()) / 1000
  }
  /** Number of audible loop wraps since the last play/seek or loop edit. */
  get loopPass(): number {
    if (!this.song?.loopEnabled || this.until !== undefined) return 0
    if (!this.running || this.count || this.waiting || this.preview || !this.ctx || this.at < 0)
      return this.wraps
    const elapsed = bound(this.outputTime(performance.now()) - this.at / this.ctx.sampleRate, -2, 0.25)
    return projectPass(this.cursor, elapsed, this.song.rate, this.origin, this.wraps, this.song.loop)
  }
  /** Visual and incoming MIDI alignment at a DOMHighResTimeStamp. */
  frameAt(timestampMs: number): number {
    if (this.preview) return this.scrubFrame()
    if (!this.running || this.count || this.waiting || !this.ctx || this.at < 0)
      return Math.round(this.cursor)
    return this.projected(this.outputTime(timestampMs))
  }
  /** Resolve the note and its loop pass from one device timestamp. Using
   * a later display tick to infer the pass would move delayed events across
   * the loop boundary, and could miss an entire traversal on a held key. */
  recordPosition(stamp = performance.now()) {
    if (!this.running || this.count || this.waiting || this.preview || !this.ctx || this.at < 0) {
      return { frame: this.frameAt(stamp), pass: this.loopPass }
    }
    const time = this.outputTime(stamp),
      frame = this.projected(time)
    const loop = this.song?.loopEnabled && this.until === undefined ? this.song.loop : undefined
    if (!loop) return { frame, pass: 0 }
    const elapsed = bound(time - this.at / this.ctx.sampleRate, -2, 0.25)
    const pass = projectPass(this.cursor, elapsed, this.song!.rate, this.origin, this.wraps, loop)
    if (frame >= loop.end) return { frame: loop.start, pass: pass + 1 }
    return { frame, pass }
  }
  frame(): number {
    return this.frameAt(performance.now())
  }
  /** Most recent render position, independent of estimated speaker delay. */
  renderFrame() {
    if (!this.running || this.count || this.waiting || !this.ctx || this.at < 0)
      return Math.round(this.cursor)
    return this.projected(this.ctx.currentTime)
  }
  async play(frame = this.frame(), options: { continuous?: boolean; until?: number } = {}) {
    this.measurement?.abort()
    this.writeMonitor([])
    const intent = ++this.playIntent
    if (this.preview) await this.endScrub()
    if (intent !== this.playIntent) return
    if (this.take) throw new Error('Finish the take before restarting playback.')
    if (!Number.isFinite(frame)) throw new Error('Invalid playback position.')
    if (!this.song) throw new Error('Load a project before playback.')
    if (options.until != null && (!Number.isSafeInteger(options.until) || options.until <= frame))
      throw new Error('Choose a selection end after the start.')
    await this.resume()
    if (intent !== this.playIntent || this.take) return
    this.cancelSchedule()
    this.cancelStop()
    this.until = options.until
    if (this.until !== undefined && this.feeder) this.prune()
    this.cursor = Math.max(0, Math.round(frame))
    this.origin = this.cursor
    this.wraps = 0
    this.at = -1
    this.running = true
    this.post({
      op: 'play',
      gen: ++this.gen,
      frame: this.cursor,
      continuous: options.continuous,
      until: this.until,
    })
  }
  seek(frame: number) {
    this.writeMonitor([])
    if (this.take || !Number.isFinite(frame)) return
    this.playIntent++
    if (this.preview) {
      void this.endScrub(frame).catch((e) => this.onerror?.(String(e)))
      return
    }
    this.cancelSchedule()
    this.cancelStop()
    this.cursor = Math.max(0, Math.round(frame))
    this.origin = this.cursor
    this.wraps = 0
    this.at = -1
    this.post({ op: 'seek', gen: ++this.gen, frame: this.cursor })
  }
  stop() {
    this.writeMonitor([])
    const intent = ++this.playIntent
    if (this.preview) {
      void this.endScrub()
        .then(() => {
          if (intent === this.playIntent) this.stop()
        })
        .catch((e) => this.onerror?.(String(e)))
      return
    }
    if (this.take) {
      this.onerror?.('Use Finish to save your recording.')
      return
    }
    this.cancelSchedule()
    this.cancelStop()
    this.cursor = this.frame()
    this.running = this.count = false
    this.at = -1
    this.post({ op: 'stop', gen: ++this.gen })
  }
  click(enabled: boolean) {
    this.metronome = enabled
    if (this.song) this.post({ op: 'click', enabled })
  }
  note(trackId: string, pitch: number, velocity: number, channel = 0) {
    if (this.preview) return
    this.flushPlan()
    this.post({
      op: 'note',
      trackId,
      pitch: Math.round(bound(pitch, 0, 127)),
      velocity: bound(velocity, 0, 127),
      channel: Math.round(bound(channel, 0, 15)),
    })
  }
  control(trackId: string, cc: number, value: number, channel = 0) {
    if (this.preview) return
    this.flushPlan()
    this.post({
      op: 'control',
      trackId,
      cc: Math.round(bound(cc, -3, 255)),
      value,
      channel: Math.round(bound(channel, 0, 15)),
    })
  }
  panic() {
    this.post({ op: 'panic' })
  }
  private connectInput() {
    this.source?.disconnect()
    this.source = undefined
    if (!this.stream || !this.ctx || !this.node) {
      this.restartClock()
      return
    }
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.source.connect(this.node)
    this.restartClock()
  }
  async input(stream: MediaStream | null, monitor = false) {
    if (stream) this.measurement?.abort()
    if (this.preview && stream) throw new Error('Finish audible scrubbing before changing inputs.')
    if (this.take && stream) throw new Error('Finish the take before changing inputs.')
    if (this.take && !this.take.busId && !this.drain) {
      this.take.interrupted = true
      this.oncapturestop?.('Input disconnected. Finishing the available take.')
    }
    const intent = ++this.inputIntent
    if (stream) await this.resume()
    if (intent !== this.inputIntent) return
    if (this.take && stream) throw new Error('Finish the take before changing inputs.')
    if (this.warming?.input)
      this.warming.reject(
        new Error('Input changed while preparing to record. Retry with the selected device.'),
      )
    this.stream = stream
    this.monitor(!!stream && monitor)
    this.connectInput()
  }
  monitor(enabled: boolean, voice?: VoiceMonitor) {
    this.monitoring = !!this.stream && enabled
    this.voiceMonitor = this.monitoring ? voice : undefined
    this.post({
      op: 'monitor',
      enabled: this.monitoring,
      voice: this.voiceMonitor,
      token: ++this.monitorToken,
    })
  }
  async record(
    frame: number,
    countInBeats = 0,
    options: {
      journalThreshold?: number
      shared?: boolean
      busId?: string
      requiredChannels?: number
      quantized?: boolean
      preRoll?: number
      signal?: AbortSignal
    } = {},
  ) {
    options.signal?.throwIfAborted()
    this.measurement?.abort()
    this.writeMonitor([])
    if (this.preview) throw new Error('Finish audible scrubbing before recording.')
    if (this.take) throw new Error('A take is already in progress.')
    if (!Number.isFinite(frame) || !Number.isFinite(countInBeats))
      throw new Error('Invalid recording position or count-in.')
    if (!this.song) throw new Error('Load a project before recording.')
    const { busId, quantized, preRoll, requiredChannels = 1 } = options
    if (
      !Number.isSafeInteger(requiredChannels) ||
      requiredChannels < 1 ||
      requiredChannels > (busId ? 2 : MAX_INPUT_CHANNELS)
    ) {
      throw new RangeError('Select an available input channel.')
    }
    if (
      preRoll !== undefined &&
      (quantized || !Number.isSafeInteger(preRoll) || preRoll < 0 || this.song.loopEnabled)
    ) {
      throw new Error('Pre-roll needs a non-looping timeline and a nonnegative frame count.')
    }
    if (
      quantized &&
      (!this.running ||
        this.song.loopEnabled ||
        countInBeats ||
        frame < this.frame() ||
        !Number.isSafeInteger(frame))
    ) {
      throw new Error(
        'Quantized recording needs a future position on a running timeline, with looping and count-in off.',
      )
    }
    if (this.reference) throw new Error('Stop version comparison before recording.')
    if (busId && this.song.master.id !== busId && !this.song.tracks.some((t) => t.id === busId))
      throw new Error('Select an available recording source.')
    const track = this.stream?.getAudioTracks()[0]
    if (!busId && (!track || track.readyState !== 'live'))
      throw new Error('Arm a connected microphone before recording.')
    await this.resume()
    options.signal?.throwIfAborted()
    await this.waitForClock(!busId)
    options.signal?.throwIfAborted()
    if (this.preview) throw new Error('Finish audible scrubbing before recording.')
    if (this.reference) throw new Error('Stop version comparison before recording.')
    if (busId && this.song.master.id !== busId && !this.song.tracks.some((t) => t.id === busId))
      throw new Error('Select an available recording source.')
    if (!busId && (!track || track.readyState !== 'live' || this.stream?.getAudioTracks()[0] !== track))
      throw new Error('Microphone disconnected before recording began.')
    if (this.take) throw new Error('A take is already in progress.')
    // Track settings can describe the physical interface while Web Audio
    // exposes a narrower bus. Only arm the observed stable input planes.
    const channels = busId ? 2 : Math.min(MAX_INPUT_CHANNELS, this.diagnostics.inputChannels)
    if (channels < requiredChannels) {
      throw new Error(
        'Input ' +
          requiredChannels +
          ' is unavailable. Web Audio exposed ' +
          channels +
          ' channel' +
          (channels === 1 ? '' : 's') +
          '.',
      )
    }
    this.playIntent++
    if (!quantized) this.cancelSchedule()
    this.cancelStop()
    const start = Math.max(0, Math.round(frame))
    if (!quantized) {
      this.cursor = Math.max(0, start - (preRoll ?? 0))
      this.origin = this.cursor
      this.wraps = 0
      this.at = -1
    }
    this.count = countInBeats > 0
    this.running = true
    const threshold = Math.max(CHUNK, options.journalThreshold ?? Infinity)
    this.take = {
      start,
      rate: this.ctx!.sampleRate,
      channels,
      blocks: [],
      frames: 0,
      threshold,
      committed: 0,
      streamed: false,
      requestedStop: false,
      busId,
      quantized: !!quantized || preRoll !== undefined,
    }
    this.ring = options.shared === false ? undefined : sharedCapture(channels)
    const command: Request = {
      op: 'record',
      frame: start,
      gen: ++this.gen,
      beats: countInBeats,
      channels,
      busId,
      quantized,
      preRoll,
    }
    const armed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.arming?.gen !== command.gen) return
        this.running = false
        this.disconnect()
      }, 4000)
      this.arming = {
        gen: command.gen,
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      }
    })
    this.diagnostics.capturePath = 'transfer'
    if (this.ring) {
      try {
        this.post({ ...command, memory: this.ring.memory })
        this.diagnostics.capturePath = 'shared'
        return armed
      } catch {
        this.ring = undefined
      }
    }
    this.post(command)
    return armed
  }
  /** Confirm only after the complete chunk is safely journalled. Uncommitted
   * blocks stay available for recovery. An acknowledgement arriving after
   * finish() never changes the returned take. */
  confirmWrite(throughNativeFrame: number) {
    const take = this.take
    if (!take || !Number.isSafeInteger(throughNativeFrame) || throughNativeFrame > take.frames) return
    take.committed = Math.max(take.committed, throughNativeFrame)
    if (take.committed < take.threshold) return
    take.streamed = true
    let n = 0
    for (const block of take.blocks) {
      if (block.offset + block.channels[0].length > take.committed) break
      n++
    }
    if (n) take.blocks.splice(0, n)
  }
  finish(stopFrame?: number): Promise<Recorded> {
    if (this.drain) {
      if (stopFrame === undefined && this.take?.quantized) {
        this.post({ op: 'finish', gen: this.gen })
        this.watchDrain(this.drain)
      }
      return this.drain
    }
    if (!this.take) return Promise.reject(new Error('No recording is active.'))
    if (
      stopFrame !== undefined &&
      (!this.take.quantized || !Number.isSafeInteger(stopFrame) || stopFrame <= this.take.start)
    ) {
      return Promise.reject(new Error('A scheduled stop must follow a quantized start.'))
    }
    this.drain = new Promise((resolve, reject) => {
      this.complete = resolve
      this.failure = reject
    })
    const done = this.drain
    if (!this.node || this.failed || this.ctx?.state === 'closed') this.finalizeInterrupted()
    else {
      if (this.ctx && this.ctx.state !== 'running')
        this.ctx.resume().catch(() => {
          if (this.take) this.finalizeInterrupted()
        })
      this.post({ op: 'finish', gen: ++this.gen, frame: stopFrame })
      this.watchDrain(done, stopFrame)
    }
    return done
  }
  /** A scheduled punch can legitimately last hours. Require progress
   * while waiting, then bound the final drain independently of the
   * original duration, including a user stop before the punch-out. */
  private watchDrain(done: Promise<Recorded>, stopFrame?: number) {
    clearTimeout(this.drainTimer)
    let prior = this.cursor
    const check = () => {
      if (!this.take || this.drain !== done) return
      if (
        stopFrame !== undefined &&
        this.cursor < stopFrame &&
        (this.count || this.cursor !== prior) &&
        performance.now() - this.lastClock < 3500 &&
        this.ctx?.state === 'running'
      ) {
        prior = this.cursor
        this.drainTimer = setTimeout(check, 4000)
        return
      }
      this.disconnect()
      this.finalizeInterrupted()
      this.onerror?.('The browser interrupted capture. The last partial block may be missing.')
    }
    this.drainTimer = setTimeout(check, 4000)
  }
  private finalizeInterrupted() {
    if (!this.take) return
    this.take.interrupted = true
    this.running = false
    // The missing final packet length is unknown. Preserve the exact known
    // gap count and mark uncertainty explicitly, without inventing a frame.
    this.finalize(this.take.frames, this.diagnostics.gaps)
  }
  private finalize(frames: number, gaps: number) {
    if (!this.take) return
    clearTimeout(this.drainTimer)
    this.drainTimer = undefined
    try {
      this.complete?.(collect(this.take, frames, gaps))
    } catch (cause) {
      this.failure?.(cause instanceof Error ? cause : new Error('Could not assemble the recording.'))
    }
    if (!this.take.quantized || !this.node || this.failed) this.running = false
    this.take = this.drain = this.failure = this.complete = this.ring = undefined
    this.count = false
    this.diagnostics.gaps = gaps
    this.at = -1
  }
  private receive(report: Report) {
    if ('gen' in report && report.gen !== this.gen && report.op !== 'done' && report.op !== 'armed') return
    switch (report.op) {
      case 'retired':
        this.post({ op: 'reclaim' })
        break
      case 'window': {
        const observer = this.observer,
          node = this.node
        if (!node || !observer || report.token !== observer.token) break
        try {
          if (!this.take && !this.preview && !this.diagnostics.pressure) {
            observer.listener(report.left.slice(), report.right.slice(), this.ctx!.sampleRate)
          }
        } catch (e) {
          this.observer = undefined
          this.post({ op: 'observe', token: observer.token })
          this.onerror?.(e instanceof Error ? e.message : 'Spectrum display failed.')
        } finally {
          if (this.node === node && this.observer === observer) {
            const packet: Request = {
              op: 'returnWindow',
              token: report.token,
              left: report.left as Float32Array<ArrayBuffer>,
              right: report.right as Float32Array<ArrayBuffer>,
            }
            node.port.postMessage(packet, [packet.left.buffer, packet.right.buffer])
          }
        }
        break
      }
      case 'reference':
        if (report.token === this.referenceToken) {
          this.referenceWaiting = report.waiting
          if (!report.waiting) {
            this.referenceToken = 0
            if (!this.queued && !this.preview && !this.dirty) this.prune()
          }
        }
        break
      case 'scrubReady': {
        const state = this.preview
        if (!state || report.id !== state.id) break
        if (report.error) {
          this.previewFinished(state.original, this.running, new Error(report.error))
          break
        }
        state.original = report.frame
        if (!state.closing) {
          clearTimeout(state.timer)
          state.timer = undefined
        }
        state.start.resolve()
        break
      }
      case 'scrubDone':
        if (this.preview?.id === report.id)
          this.previewFinished(
            report.frame,
            report.playing,
            report.error ? new Error(report.error) : undefined,
          )
        break
      case 'ready':
        this.ready?.()
        break
      case 'applied':
        if (report.serial === this.inFlight) {
          this.inFlight = 0
          if (!report.ok) this.sent = undefined
          try {
            this.flushPlan(false)
          } catch (e) {
            this.onerror?.(e instanceof Error ? e.message : 'Could not publish the audio graph.')
          }
        }
        break
      case 'clock':
        if (this.writing && (this.writing.pass !== report.wraps || report.frame >= this.writing.end))
          this.writeMonitor([])
        this.lastClock = performance.now()
        if (report.scrub && this.preview?.id === report.scrub.id && this.preview.move === report.scrub.move) {
          this.preview.at = report.at
          this.preview.frame = report.scrub.frame
          this.preview.speed = report.scrub.speed
          this.preview.waiting = report.scrub.waiting
        }
        if (report.epoch === this.epoch) {
          this.diagnostics.inputChannels = report.inputChannels
          this.diagnostics.inputPeaks.set(report.inputPeaks)
          this.diagnostics.steadyFrames = report.steady
          this.diagnostics.inputSteadyFrames = report.inputSteady
          if (this.warming && this.steady(this.warming.input)) this.warming.resolve()
        }
        if (this.lastClock >= this.nextPressure) {
          this.nextPressure = this.lastClock + 1000
          const hz = this.pressure.update(
            this.lastClock,
            this.playbackStats?.underrunEvents ?? 0,
            report.stream.underruns,
            report.gaps,
          )
          if (hz !== this.diagnostics.meterHz) {
            this.diagnostics.meterHz = hz
            this.diagnostics.pressure = hz < 25
            this.post({ op: 'meterRate', hz })
          }
        }
        this.wraps = report.wraps
        if (!this.wraps) this.origin = Math.min(this.origin, report.frame)
        this.cursor = report.frame
        this.at = report.at
        this.count = report.countingIn
        this.waiting = report.waiting
        if (report.midiOverflows > this.diagnostics.midiOverflows)
          this.onerror?.(
            'MIDI routing queue full. Voices were released. Simplify the live links or generators.',
          )
        this.diagnostics.midiOverflows = report.midiOverflows
        this.diagnostics.latency = report.latency
        Object.assign(this.diagnostics, report.stream)
        this.diagnostics.quantum = report.quantum
        this.diagnostics.gaps = report.gaps
        this.diagnostics.faults = report.faults
        this.diagnostics.freeBuffers = report.free
        this.diagnostics.generation = report.gen
        this.onmeter?.(report.meters)
        break
      case 'ended':
        this.writeMonitor([])
        this.cancelSchedule()
        this.running = false
        this.cursor = Math.round(report.frame)
        this.at = -1
        this.onended?.()
        break
      case 'stopped': {
        const job = this.stopJob
        if (job && report.token === job.token) {
          this.stopJob = undefined
          if (report.error) job.reject(new Error(report.error))
          else job.resolve(report.frame)
        }
        if (!report.error && this.until !== undefined) {
          this.until = undefined
          if (this.feeder) this.prune()
        }
        break
      }
      case 'launch': {
        if (report.token !== this.queued?.token) break
        const next = this.queued
        this.queued = undefined
        if (report.error) next.reject(new Error(report.error))
        else {
          this.post({ op: 'accept', token: report.token })
          this.song = next.song
          this.stretchPreview = undefined
          this.sources = next.sources
          this.sent = { song: next.song, sources: next.sources }
          this.reconcileCues(next.song)
          next.resolve(report.frame)
        }
        this.prune()
        break
      }
      case 'armed':
        if (this.arming?.gen !== report.gen) return
        if (report.error) {
          if (!this.take?.quantized) this.running = false
          this.take = this.ring = undefined
          this.arming?.reject(new Error(report.error))
        } else this.arming?.resolve()
        this.arming = undefined
        break
      case 'inputLayout':
        this.diagnostics.inputLayoutChanges++
        if (this.take && !this.take.interrupted && !this.take.busId) {
          this.diagnostics.interruptions++
          this.take.interrupted = true
          this.oncapturestop?.(
            'Input changed from ' +
              report.expected +
              ' to ' +
              report.observed +
              ' channels. Finishing the available take.',
          )
        }
        break
      case 'monitorFailed':
        if (report.token !== this.monitorToken) break
        this.monitoring = false
        this.voiceMonitor = undefined
        this.onmonitorfailed?.()
        this.onerror?.(
          'Vocal monitoring stopped. Check the input channel and audio rate. Dry recording is independent.',
        )
        break
      case 'error':
        if (report.media && this.take && !this.take.interrupted) {
          this.take.interrupted = true
          this.oncapturestop?.('A backing source was lost. Finishing the available take.')
        }
        this.onerror?.(report.message)
        break
      case 'interrupted':
        if (this.diagnostics.clockDeltas.length === 16) this.diagnostics.clockDeltas.shift()
        this.diagnostics.clockDeltas.push({
          at: report.at,
          delta: report.delta,
          affectedCapture: report.affected,
          corrected: !!report.corrected,
        })
        this.diagnostics.clockDiscontinuities++
        if (report.corrected) this.diagnostics.correctedClockReads++
        if (report.affected) this.diagnostics.inputClockLoss += report.skipped
        this.diagnostics.skippedDeviceFrames += report.skipped
        this.diagnostics.steadyFrames = this.diagnostics.inputSteadyFrames = 0
        if (report.affected && this.take && !this.take.interrupted) {
          this.diagnostics.interruptions++
          this.take.interrupted = true
          this.oncapturestop?.('The input clock skipped frames. Inspect the available take.')
        }
        break
      case 'shared':
      case 'chunk': {
        if (!this.take) break
        let channels: Float32Array[]
        if (report.op === 'shared') {
          try {
            channels = this.ring!.read(report.index, report.length)
          } catch {
            this.oncapturestop?.('Shared capture queue failed. Stop and recover the last complete blocks.')
            return
          }
        } else {
          channels = report.channels.map((channel) => channel.slice(0, report.length))
          const recycle: Request = { op: 'recycle', channels: report.channels }
          this.node?.port.postMessage(
            recycle,
            report.channels.map((c) => c.buffer),
          )
        }
        this.take.channels = channels.length
        this.take.blocks.push({ offset: report.offset, channels })
        this.take.frames = report.offset + report.length
        this.onchunk?.({ rate: this.take.rate, channels }, report.offset, report.index)
        if (
          !this.take.requestedStop &&
          Number.isFinite(this.take.threshold) &&
          this.take.frames >= this.take.threshold &&
          this.take.frames - this.take.committed >= 24 * CHUNK
        ) {
          this.take.requestedStop = true
          this.oncapturestop?.(
            'Recording storage is falling behind. Stopping now to preserve the available take.',
          )
        }
        break
      }
      case 'done':
        this.cursor = Math.round(report.frame)
        this.finalize(report.frames, report.gaps)
        if (report.late)
          this.onerror?.('Recording stopped after the requested boundary. Trim the extra recorded frames.')
        break
    }
  }
}
