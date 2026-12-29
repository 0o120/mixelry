import type { Page, SourceMap } from './pages'
import { Deck } from './deck'
import {
  CHUNK,
  MAX_INPUT_CHANNELS,
  POOL,
  PROCESSOR,
  type FeederReport,
  type Refill,
  type Report,
  type Request,
} from './protocol'
import { installKernel } from './sample'
import { CaptureRing } from './capture-ring'
import { installIR } from './convolution'
import { Scrubber } from './scrub'
import { prepareSampler } from './sampler'
import { prepareOscillators } from './bandlimit'
import { ChannelWindow } from './observe'
import { InputMonitor } from './monitor'
import { MonitoredVoice } from '../vocal/processor'
import { monitorSettings, pitchMask } from '../vocal/settings'
import { qualities } from '../harmony/state'

declare const sampleRate: number
declare const currentFrame: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: typeof Engine): void

/** No DOM, fetch, dynamic imports, filesystem, timers or waits. Recycled dry
 * chunks carry their absolute offsets so an overloaded consumer cannot
 * silently close up missing time. Refill never blocks the render callback. */
class Engine extends AudioWorkletProcessor {
  private deck?: Deck
  private gen = 0
  private sources: SourceMap = Object.create(null)
  private retired = new Set<string>()
  private reclaimRequested = false
  private feeder?: MessagePort
  private revision = 0
  private nextFeed = 0
  private waiting = false
  // A quantized arm or punch-out advances the command generation without
  // changing the playback position. The original page reservation remains
  // authoritative until a new seek, plan or explicit reprime supersedes it.
  private waitToken = 0
  private inputCount = 0
  private monitor = false
  private tuned?: MonitoredVoice
  private monitorToken = 0
  private inputWidth = 0
  private readonly inputMonitor = new InputMonitor(sampleRate)
  private channelCount = 0
  private armedInput = 0
  private layoutReported = false
  private printBus = false
  private scheduledCapture = false
  private recordAt = 0
  private finishAt = Infinity
  private pool: Float32Array[][] = []
  private ring?: CaptureRing
  private chunk?: Float32Array[]
  private length = 0
  private captured = 0
  private gaps = 0
  private index = 0
  private readonly inputPeaks = new Float32Array(MAX_INPUT_CHANNELS)
  private cueL = 0
  private cueR = 0
  private cueBL = 0
  private cueBR = 0
  private next = 0
  private expected = -1
  private deferredDelta = 0
  private deferredFrame = 0
  private deferredInput = false
  private epoch = 0
  private steady = 0
  private inputSteady = 0
  private meterInterval = sampleRate / 25
  private scrubber?: Scrubber
  private scrubToken = -1
  private scrubError?: string
  private lastLeft = 0
  private lastRight = 0
  private observer?: ChannelWindow
  private referenceToken = 0
  private referenceStarted = false
  private refreshMiss = false
  private refreshRetried = false

  constructor() {
    super()
    prepareSampler()
    prepareOscillators()
    this.port.onmessage = (event: MessageEvent<Request>) => {
      let ok = false
      try {
        this.handle(event.data)
        ok = true
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Audio engine rejected a change.'
        const m = event.data
        if (m.op === 'schedule') this.send({ op: 'launch', token: m.token, frame: m.frame, error: message })
        else if (m.op === 'scrubStart')
          this.send({ op: 'scrubReady', id: m.id, frame: this.deck?.frame ?? 0, error: message })
        else if (m.op === 'stopAt')
          this.send({ op: 'stopped', frame: m.frame, token: m.token, error: message })
        else if (m.op === 'record') {
          if (this.deck?.recording) {
            if (this.scheduledCapture) this.deck.finishCapture()
            else this.deck.stop()
          }
          this.releaseCapture()
          this.send({ op: 'armed', gen: m.gen, error: message })
        } else this.send({ op: 'error', message })
      } finally {
        const command = event.data
        if (command.op === 'plan' || command.op === 'mix')
          this.send({ op: 'applied', serial: command.serial, ok })
      }
    }
  }

  private send(report: Report) {
    this.port.postMessage(report)
  }
  private position(token = 0) {
    if (!this.feeder || !this.deck || !this.revision) return
    const preview = this.scrubber
    const request: Refill = {
      op: 'position',
      frame: preview?.frame ?? this.deck.frame,
      revision: this.revision,
      latency: Math.ceil(this.deck.feedLatency * this.deck.renderer.step),
      referenceLatency: Math.ceil(this.deck.referenceLatency * this.deck.renderer.step),
      launchLatency: Math.ceil(this.deck.queuedLatency * this.deck.renderer.step),
      token: preview?.waiting ? --this.scrubToken : token,
      scrubRate: preview?.speed,
      cachePressure: this.deck.pages.stats.bytes >= this.deck.pages.stats.limit * 0.5,
    }
    if (this.waiting) this.waitToken = request.token
    this.feeder.postMessage(request)
    this.nextFeed = currentFrame + sampleRate * 0.12
  }
  private recycle = (page: Page) => {
    const msg: Refill = { op: 'recycle', page }
    this.feeder?.postMessage(
      msg,
      page.channels.map((c) => c.buffer),
    )
  }
  private forget(id: string) {
    if (this.sources[id]?.stream && this.deck?.transitioning) this.retired.add(id)
    else this.deck?.pages.remove(id)
    delete this.sources[id]
  }
  private receive = (event: MessageEvent<FeederReport>) => {
    const msg = event.data
    if (msg.op === 'block') {
      const page = msg.page
      if (!this.deck || !this.sources[page.id]?.stream) this.recycle(page)
      else {
        this.deck.pages.feed(page.id, page.index, page.channels)
        this.deck.checkLaunch()
      }
    } else if (msg.revision === this.revision) {
      if (msg.op === 'retain') {
        if (this.deck && !this.deck.pages.refresh(msg.pages)) {
          if (this.waiting && msg.token === this.waitToken) this.refreshMiss = true
          else this.nextFeed = 0
        }
        return
      }
      if (msg.op === 'ready' && this.scrubber?.waiting && msg.token === this.scrubToken) {
        this.scrubber.ready()
        this.next = 0
      } else if (msg.op === 'ready' && this.waiting && msg.token === this.waitToken) {
        // A recycle sent after the initial request precedes this retry
        // on the same port. Retry once, never wait indefinitely.
        if (this.waiting && this.refreshMiss && !this.refreshRetried) {
          this.refreshRetried = true
          this.refreshMiss = false
          this.position(this.gen)
          return
        }
        this.waiting = false
        this.next = 0
      } else if (msg.op === 'error') {
        if (msg.launch && this.deck?.rejectLaunch(msg.message)) return
        if (this.scrubber) {
          this.scrubError = msg.message
          this.scrubber.finish()
          return
        }
        this.waiting = false
        this.send({ op: 'error', message: msg.message, media: true })
        if (this.deck && !this.deck.recording) {
          this.deck.stop()
          this.send({ op: 'ended', frame: this.deck.frame, gen: this.gen })
        }
      }
    }
  }
  private prime() {
    this.refreshMiss = this.refreshRetried = false
    this.waiting = !!(this.revision && this.deck?.playing)
    this.position(this.waiting ? this.gen : 0)
  }
  private handle(m: Request) {
    if ('gen' in m) {
      this.gen = m.gen
      this.next = 0
    }
    if (m.op === 'meterRate') {
      this.meterInterval = sampleRate / m.hz
      return
    }
    if (m.op === 'observe') {
      this.observer = m.id ? new ChannelWindow(m.id, m.token, sampleRate, this.publishWindow) : undefined
      this.deck?.observe(this.observer)
      return
    }
    if (m.op === 'returnWindow') {
      this.observer?.recycle(m.token, m.left, m.right)
      return
    }
    if (m.op === 'stabilize') {
      this.confirmClock()
      this.epoch = m.epoch
      this.steady = this.inputSteady = this.next = 0
      this.inputPeaks.fill(0)
      this.expected = -1
      return
    }
    if (m.op === 'reclaim') {
      this.reclaimRequested = false
      if (this.deck?.transitioning) return
      for (const id of this.retired) if (!this.sources[id]) this.deck?.pages.remove(id)
      this.retired.clear()
      return
    }
    if (m.op === 'feeder') {
      this.feeder?.close()
      this.feeder = m.port
      this.feeder.onmessage = this.receive
      return
    }
    if (m.op === 'prune') {
      this.revision = m.revision
      Object.assign(this.sources, m.sources)
      for (const id of m.remove) this.forget(id)
      if (!this.revision) this.waiting = false
      this.position(this.waiting ? this.gen : 0)
      return
    }
    if (m.op === 'plan' || m.op === 'compare' || m.op === 'schedule') {
      for (const kernel of m.kernels) installKernel(kernel)
      Object.assign(this.sources, m.sources)
      for (const impulse of m.impulses ?? []) {
        const source = this.sources[impulse.id]
        if (source) installIR(source, impulse.kernel)
      }
      if (m.op === 'plan') {
        if (this.deck) this.deck.update(m.song, this.sources, undefined, m.stretchPreview)
        else {
          this.deck = new Deck(m.song, this.sources, sampleRate, m.stretchPreview)
          this.deck.observe(this.observer)
          this.deck.onlaunch = (token, frame, error) => this.send({ op: 'launch', token, frame, error })
          this.deck.onstop = (token, frame) => this.send({ op: 'stopped', token, frame, gen: this.gen })
        }
        for (const key of m.remove) this.forget(key)
      } else if (m.op === 'schedule') {
        if (!this.deck) throw new Error('Start playback before scheduling.')
        this.deck.schedule(m.song, this.sources, m.frame, m.token)
      } else {
        this.deck?.setReference(m.song, this.sources, m.mode, m.gainDb, m.same)
        this.referenceToken = m.token
        this.referenceStarted = false
      }
      this.revision = m.revision
      if (!this.revision) this.waiting = false
      if (this.deck) this.deck.pages.recycle = this.recycle
      this.position(this.waiting ? this.gen : 0)
      return
    }
    if (m.op === 'monitor') {
      this.monitorToken = m.token ?? 0
      this.monitor = m.enabled
      try {
        const next = monitorSettings(m.voice)
        if (!m.enabled || !m.voice || !next) {
          if (this.tuned) this.inputMonitor.handoff()
          this.tuned = undefined
          this.inputWidth = 0
        } else {
          const channel = m.voice.channel
          if (!Number.isInteger(channel) || channel < -1 || channel >= MAX_INPUT_CHANNELS)
            throw Error('Unsupported channel')
          if (this.tuned) this.tuned.set(next, channel)
          else {
            this.tuned = new MonitoredVoice(sampleRate, next, channel)
            this.inputMonitor.handoff()
          }
          if (!this.tuned.kernel.available) throw Error('Unsupported audio rate')
        }
      } catch {
        this.monitorFailure()
      }
      return
    }
    if (m.op === 'recycle') {
      if (!this.ring && m.channels.length === this.channelCount && this.pool.length < POOL)
        this.pool.push(m.channels)
      return
    }
    const deck = this.deck
    if (!deck) throw new Error('Load a project before starting audio.')
    switch (m.op) {
      case 'write':
        if (!this.scrubber) {
          deck.writeMonitor(m.entries, m.token, m.pass, this.sources, m.song)
          if (m.song) this.position(this.waiting ? this.gen : 0)
        }
        break
      case 'writeValue':
        if (!this.scrubber) deck.writeValue(m.token, m.value)
        break
      case 'scrubStart': {
        deck.endWrite()
        if (deck.recording || deck.queued !== undefined || this.scrubber)
          throw new Error('Finish the current audio action before scrubbing.')
        const preview = new Scrubber(
          m.id,
          deck.renderer.song,
          this.sources,
          deck.pages,
          deck.renderer.tempo,
          sampleRate,
          m.config,
          this.lastLeft,
          this.lastRight,
        )
        this.revision = m.revision
        this.scrubber = preview
        this.scrubError = undefined
        this.waiting = false
        if (preview.streamed) this.position()
        this.send({ op: 'scrubReady', id: m.id, frame: deck.frame })
        break
      }
      case 'scrubMove': {
        if (this.scrubber?.id !== m.id || this.scrubber.closing) return
        this.scrubber.request(m.frame, m.speed, m.move)
        if (this.scrubber.streamed && this.scrubber.speed) this.position()
        break
      }
      case 'scrubEnd':
        if (this.scrubber?.id === m.id) this.scrubber.finish(m.frame)
        else this.send({ op: 'scrubDone', id: m.id, frame: deck.frame, playing: deck.playing })
        break
      case 'warm': {
        // Issued only during initial setup while the context is suspended.
        // Throw away every output and reset DSP before exposing playback.
        if (!this.revision && !deck.playing) {
          deck.renderer.warm()
          if (m.vocal) deck.warmVocalPath()
        }
        this.send({ op: 'ready' })
        break
      }
      case 'mix':
        if (m.cue !== undefined) deck.setCue(m.cue ?? undefined)
        if (m.cueB !== undefined) deck.setCue(m.cueB ?? undefined, 'b')
        deck.mix(m.moves, m.end)
        break
      case 'cancel':
        deck.cancel(m.token)
        break
      case 'accept':
        deck.accept(m.token)
        break
      case 'continuous':
        deck.continuous = m.enabled
        break
      case 'referenceMix':
        deck.mixReference(m.moves, m.mode, m.gainDb)
        break
      case 'switch':
        deck.switch(m.mode, m.gainDb)
        break
      case 'note':
        deck.note(m.trackId, m.pitch, m.velocity, m.channel)
        break
      case 'control':
        deck.control(m.trackId, m.cc, m.value, m.channel)
        break
      case 'panic':
        deck.panic()
        break
      case 'click':
        deck.click = m.enabled
        break
      case 'play':
        deck.play(m.frame, false, 0, m.continuous, m.until)
        this.prime()
        break
      case 'stopAt': {
        if (deck.recording && this.finishAt > m.frame)
          throw new Error('Finish the take before the scheduled transport stop.')
        deck.scheduleStop(m.frame, m.token)
        break
      }
      case 'cancelStop':
        deck.cancelStop()
        break
      case 'seek':
        deck.seek(m.frame)
        this.prime()
        break
      case 'record': {
        deck.endWrite()
        if (this.scrubber) throw new Error('End the audio preview before recording.')
        const width = m.busId ? 2 : Math.min(MAX_INPUT_CHANNELS, this.inputCount)
        if (!width || m.channels !== width)
          throw new Error(
            'The input channel layout changed before recording. Check the selected input and retry.',
          )
        if (m.quantized && (!deck.playing || deck.renderer.song.loopEnabled || m.frame < deck.frame - 1e-8)) {
          throw new Error('Quantized recording needs a future boundary on a running, non-looping transport.')
        }
        if (
          m.quantized &&
          m.busId &&
          m.frame < deck.frame + deck.tapDelay(m.busId) * deck.renderer.step - 1e-8
        ) {
          throw new Error('Choose a later recording boundary to allow for effect latency.')
        }
        this.scheduledCapture = !!m.quantized || m.preRoll !== undefined
        this.recordAt = this.scheduledCapture ? m.frame : 0
        this.finishAt = Infinity
        this.printBus = !!m.busId
        this.channelCount = width
        this.armedInput = this.inputCount
        this.layoutReported = false
        this.ring = m.memory ? new CaptureRing(this.channelCount, m.memory) : undefined
        this.pool = this.ring
          ? []
          : Array.from({ length: POOL }, () =>
              Array.from({ length: this.channelCount }, () => new Float32Array(CHUNK)),
            )
        this.index = this.captured = this.length = this.gaps = 0
        this.chunk = undefined
        if (m.preRoll !== undefined) deck.play(Math.max(0, m.frame - m.preRoll), true, m.beats, true)
        else if (this.scheduledCapture) deck.recording = true
        else deck.play(m.frame, true, m.beats)
        if (m.busId) deck.capture(m.busId, this.captureBus)
        if (!m.quantized) this.prime()
        this.send({ op: 'armed', gen: this.gen })
        break
      }
      case 'stop':
      case 'finish': {
        if (this.scheduledCapture && m.op === 'finish' && m.frame !== undefined && m.frame > deck.frame) {
          this.finishAt = m.frame
          return
        }
        // An early cell finish keeps the backing transport running. Keep
        // it buffered too, even when no input samples have been collected.
        if (!this.scheduledCapture || !deck.recording) this.waiting = false
        if (deck.recording)
          this.done(!!(this.scheduledCapture && m.frame !== undefined && m.frame < deck.frame - 1e-8))
        else deck.stop()
        break
      }
    }
  }
  private done(late = false) {
    const deck = this.deck!
    this.confirmClock()
    this.flush()
    this.send({ op: 'done', frame: deck.frame, frames: this.captured, gaps: this.gaps, gen: this.gen, late })
    if (this.scheduledCapture) deck.finishCapture()
    else deck.stop()
    this.releaseCapture()
  }
  private releaseCapture() {
    // Once the tail packet is published, the UI owns all remaining data.
    // Do not retain an idle eight-plane queue or accept late returns.
    this.pool.length = 0
    this.chunk = undefined
    this.ring = undefined
    this.length = this.channelCount = this.armedInput = 0
    this.finishAt = Infinity
    this.scheduledCapture = false
    this.printBus = false
  }
  private publishWindow = (token: number, left: Float32Array, right: Float32Array) => {
    const packet: Report = { op: 'window', token, left, right }
    this.port.postMessage(packet, [left.buffer, right.buffer])
  }
  private monitorFailure() {
    this.monitor = false
    this.tuned = undefined
    this.inputWidth = 0
    this.send({ op: 'monitorFailed', token: this.monitorToken })
  }
  private monitorMask(deck: Deck, frame: number) {
    const { song, tempo } = deck.renderer
    const changes = song.chords
    if (!changes?.length) return 0
    let lo = 0,
      hi = changes.length
    const tick = tempo.frameToTick(Math.max(0, frame))
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (changes[mid].tick <= tick) lo = mid + 1
      else hi = mid
    }
    const c = changes[lo - 1]
    return c ? pitchMask(c.root, qualities[c.quality]) : 0
  }
  private reportDelta(delta: number, at: number, affected: boolean, corrected: boolean) {
    const report: Report = { op: 'interrupted', skipped: Math.max(0, delta), affected, delta, at }
    if (corrected) report.corrected = true
    this.send(report)
  }
  private confirmClock(next = 0) {
    if (!this.deferredDelta) return false
    // Some sinks briefly repeat a currentFrame value and compensate on
    // the very next callback. Both PCM buffers have still been delivered.
    // Keep both observations, but only stop on a persistent discontinuity.
    const paired = next === -this.deferredDelta
    this.reportDelta(this.deferredDelta, this.deferredFrame, this.deferredInput && !paired, paired)
    this.deferredDelta = 0
    this.deferredInput = false
    if (paired) this.reportDelta(next, currentFrame, false, true)
    return paired
  }
  private flush() {
    const channels = this.chunk
    if (!channels || !this.length) return
    if (this.ring) {
      this.ring.publish()
      this.send({
        op: 'shared',
        index: this.index++,
        offset: this.captured - this.length,
        length: this.length,
      })
    } else {
      const msg: Report = {
        op: 'chunk',
        channels,
        index: this.index++,
        offset: this.captured - this.length,
        length: this.length,
      }
      const buffers = channels.map((plane) => plane.buffer)
      this.port.postMessage(msg, buffers)
    }
    this.chunk = undefined
    this.length = 0
  }
  private captureBus = (left: Float64Array, right: Float64Array, size: number, frame: number) => {
    this.capture(left, right, 0, size, undefined, frame)
  }
  private capture(
    left: Float32Array | Float64Array | undefined,
    right: Float32Array | Float64Array | undefined,
    from: number,
    size: number,
    planes?: Float32Array[],
    sourceFrame?: number,
  ) {
    if (this.scheduledCapture) {
      const frame = sourceFrame ?? this.deck!.frame
      const step = this.deck!.renderer.step
      size = Math.min(size, from + Math.ceil((this.finishAt - frame) / step - 1e-8))
      from += Math.max(0, Math.ceil((this.recordAt - frame) / step - 1e-8))
    }
    for (let i = from; i < size; i++) {
      if (!this.chunk) {
        this.chunk = this.ring ? this.ring.writable() : this.pool.pop()
        if (!this.chunk) {
          this.gaps += size - i
          this.captured += size - i
          return
        }
      }
      let missing = false
      for (let c = 0; c < this.channelCount; c++) {
        const value = c === 0 ? left?.[i] : c === 1 ? right?.[i] : planes?.[c]?.[i]
        if (value === undefined || !Number.isFinite(value)) {
          missing = true
          this.chunk[c][this.length] = 0
        } else this.chunk[c][this.length] = value
      }
      if (missing) this.gaps++
      this.captured++
      if (++this.length === CHUNK) this.flush()
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const deck = this.deck
    const out = outputs[0]
    if (!deck || !out?.[0]?.length || !out[1]) return true
    const l = out[0],
      r = out[1],
      n = l.length
    const input = inputs[0]
    const channels = input?.length ?? 0
    const width = Math.min(channels, MAX_INPUT_CHANNELS)
    const delta = this.expected < 0 ? 0 : currentFrame - this.expected
    const paired = this.confirmClock(delta)
    if (delta && !paired) {
      // The platform may rebase the device clock while its sink starts.
      // Only missing live input *after* capture began threatens the take.
      // Printed buses advance with the rendered timeline, not the sink.
      this.deferredInput = deck.recording && !this.printBus && !this.waiting && this.captured > this.gaps
      this.deferredDelta = delta
      this.deferredFrame = currentFrame
      this.steady = this.inputSteady = this.next = 0
    }
    this.expected = currentFrame + n
    this.steady += n
    if (channels !== this.inputCount) {
      this.inputSteady = 0
      this.inputPeaks.fill(0)
      this.next = 0
    }
    this.inputCount = channels
    let complete = width > 0
    for (let c = 0; c < width; c++) if (input[c]?.length !== n) complete = false
    this.inputSteady = complete ? this.inputSteady + n : 0
    if (deck.recording && !this.printBus && !this.layoutReported && this.armedInput !== channels) {
      // Keep the original packet width during the asynchronous drain.
      // Missing samples become explicit gaps, never a channel reindex.
      this.layoutReported = true
      this.send({ op: 'inputLayout', expected: this.armedInput, observed: channels })
    }
    const preview = this.scrubber
    const monitorAt = deck.frame
    this.observer?.enable(
      !deck.recording && !preview && !this.waiting && this.meterInterval <= sampleRate / 20,
    )
    if (preview) {
      preview.render(l, r)
      if (preview.finished) {
        this.scrubber = undefined
        deck.resumeFromScrub(preview.destination)
        this.prime()
        this.next = 0
        this.send({
          op: 'scrubDone',
          id: preview.id,
          frame: deck.frame,
          playing: deck.playing,
          error: this.scrubError,
        })
      } else if (!preview.waiting && preview.streamed && preview.speed && currentFrame >= this.nextFeed)
        this.position()
    } else if (!this.waiting) {
      if (deck.recording && !this.printBus) this.capture(input?.[0], input?.[1], deck.count, n, input)
      const cl = outputs[1]?.[0],
        cr = outputs[1]?.[1],
        second = deck.hasCueB ? outputs[2] : undefined,
        bl = second?.[0],
        br = second?.[1]
      deck.render(l, r, cl, cr, bl, br)
      if (cl && cr) {
        for (let i = 0; i < n; i++) {
          this.cueL = Math.max(this.cueL, Math.abs(cl[i]))
          this.cueR = Math.max(this.cueR, Math.abs(cr[i]))
        }
      }
      if (bl && br)
        for (let i = 0; i < n; i++) {
          this.cueBL = Math.max(this.cueBL, Math.abs(bl[i]))
          this.cueBR = Math.max(this.cueBR, Math.abs(br[i]))
        }
      if (this.scheduledCapture && deck.frame >= this.finishAt - 1e-8) this.done()
      if (deck.playing && this.revision && currentFrame >= this.nextFeed) this.position()
    } else deck.buffer(l, r, outputs[1]?.[0], outputs[1]?.[1], outputs[2]?.[0], outputs[2]?.[1])
    for (let c = 0; c < width; c++) {
      const plane = input[c]
      if (!plane) continue
      let peak = this.inputPeaks[c]
      for (let i = 0; i < n; i++) {
        const x = plane[i]
        if (!Number.isFinite(x)) continue
        peak = Math.max(peak, Math.abs(x))
      }
      this.inputPeaks[c] = peak
    }
    // Capture and bus taps above read the unmodified input/graph. The
    // optional pitch path is restricted to the headphone monitor.
    if (preview) {
      this.inputMonitor.reset()
      if (this.inputWidth) this.tuned?.clear()
      this.inputWidth = 0
    } else if (this.tuned && this.monitor) {
      let processed: Float32Array[] | undefined
      try {
        if (width) {
          if (this.inputWidth && this.inputWidth !== width) this.inputMonitor.handoff()
          this.inputWidth = width
          processed = this.tuned.run(input, n, this.monitorMask(deck, monitorAt))
          if (!processed) this.monitorFailure()
        } else if (this.inputWidth) {
          this.tuned.clear()
          this.inputWidth = 0
        }
      } catch {
        this.monitorFailure()
      }
      this.inputMonitor.mix(processed, l, r, !!processed)
    } else this.inputMonitor.mix(input, l, r, this.monitor)
    this.lastLeft = l[n - 1]
    this.lastRight = r[n - 1]
    if (currentFrame >= this.next) {
      const meters = deck.meters()
      const scrub = this.scrubber
      if (scrub) {
        meters.scrub = [scrub.peakL, scrub.peakR]
        meters[deck.renderer.song.master.id] = meters.scrub
        scrub.peakL = scrub.peakR = 0
      }
      meters.input = [this.inputPeaks[0], this.inputPeaks[width === 1 ? 0 : 1]]
      if (this.tuned && this.inputWidth && !preview) {
        const v = this.tuned.kernel
        meters['vocalInput'] = [v.hz, v.cents]
        meters['vocalConfidence'] = [v.confidence, this.tuned.mask]
      }
      meters.cue = [this.cueL, this.cueR]
      this.cueL = this.cueR = 0
      if (deck.hasCueB || this.cueBL || this.cueBR) meters.cueB = [this.cueBL, this.cueBR]
      this.cueBL = this.cueBR = 0
      this.send({
        op: 'clock',
        frame: deck.frame,
        at: currentFrame + n,
        gen: this.gen,
        meters,
        quantum: n,
        faults: deck.renderer.faults,
        gaps: this.gaps,
        countingIn: deck.count > 0,
        free: this.ring?.free ?? this.pool.length,
        waiting: this.waiting,
        stream: deck.pages.stats,
        inputChannels: this.inputCount,
        inputPeaks: this.inputPeaks,
        latency: deck.renderer.latency,
        wraps: deck.wraps,
        epoch: this.epoch,
        steady: this.steady,
        inputSteady: this.inputSteady,
        midiOverflows: deck.renderer.midiOverflows,
        scrub: scrub
          ? { id: scrub.id, frame: scrub.frame, speed: scrub.speed, waiting: scrub.waiting, move: scrub.move }
          : undefined,
      })
      this.inputPeaks.fill(0)
      this.next = currentFrame + this.meterInterval
    }
    // The outgoing graph still reads its own media during a short fade.
    // Reclaim in a subsequent port message, outside the process callback.
    if (this.retired.size && !deck.transitioning && !this.reclaimRequested) {
      this.reclaimRequested = true
      this.send({ op: 'retired' })
    }
    if (this.referenceToken && (!this.referenceStarted || deck.referenceSettled)) {
      this.send({ op: 'reference', token: this.referenceToken, waiting: !deck.referenceSettled })
      this.referenceStarted = true
      if (deck.referenceSettled) this.referenceToken = 0
    }
    if (deck.ended) {
      deck.ended = false
      this.send({ op: 'ended', frame: deck.frame, gen: this.gen })
    }
    return true
  }
}
registerProcessor(PROCESSOR, Engine)
