import type { CueMix, Song } from '../model'
import { PageCache, type SourceMap } from './pages'
import { bound, gain } from './math'
import { BLOCK, Renderer, endFrame, type Meters, type TapSink } from './render'
import type { Audition, CueBus } from './protocol'
import type { ChannelWindow } from './observe'
import type { MixerMove } from './edits'
import { FadeHistory } from './transition'
import { WriteSession, type WriteMonitorEntry } from './write-monitor'

type Launch = {
  token: number
  renderer: Renderer
  frame: number
  ready: boolean
  prepareAt: number
  following: boolean
  end: number
  previous: Renderer
  previousEnd: number
  previousCue?: CueMix
  previousCueB?: CueMix
  previousWraps: number
}
type PendingReference = { renderer: Renderer; mode: Audition; db: number; end: number; same: boolean }

class ClickGate {
  enabled = false
  private value = 0
  private remaining = 0
  get active() {
    return this.enabled || this.remaining > 0
  }
  set(enabled: boolean, fade: number) {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.remaining = fade
    if (!fade) this.reset()
  }
  reset() {
    this.value = this.enabled ? 1 : 0
    this.remaining = 0
  }
  next() {
    if (this.remaining) this.value += ((this.enabled ? 1 : 0) - this.value) / this.remaining--
    return this.value
  }
}

class CueControl {
  readonly click = new ClickGate()
  mix?: CueMix
  level = 0
  goal = 0
  ramp = 0
  retiring = false
  lastL = 0
  lastR = 0
  outgoingL = 0
  outgoingR = 0
  constructor(readonly bus: CueBus) {}
  set(mix?: CueMix, ramp = 0) {
    const goal = mix ? gain(bound(mix.gainDb, -120, 12)) : 0
    // A graph replacement or send rename can arrive during a fader move.
    // Its nominal level is already the target. Preserve the active slope.
    if (mix && this.mix && !this.retiring && goal === this.goal) {
      this.mix = mix
      return
    }
    this.goal = goal
    this.ramp = ramp
    this.retiring = !!(!mix && this.mix && ramp)
    if (this.retiring) return
    this.mix = mix
    if (!ramp) this.level = this.goal
  }
  settle(renderer: Renderer) {
    this.ramp = 0
    this.level = this.goal
    if (this.retiring) {
      this.retiring = false
      this.mix = undefined
      renderer.configureCue(undefined, 0, this.bus)
    }
  }
  countIn(
    renderer: Renderer,
    click: Float32Array,
    l: Float32Array | undefined,
    r: Float32Array | undefined,
    n: number,
  ) {
    if (!this.mix || !l || !r) return
    if (this.click.active) for (let i = 0; i < n; i++) l[i] = r[i] = click[i] * this.click.next()
    this.fader(renderer, l, r, 0, n)
  }
  fader(
    renderer: Renderer,
    l: Float32Array | undefined,
    r: Float32Array | undefined,
    offset: number,
    n: number,
  ) {
    if (!this.mix || !l || !r) return
    for (let i = offset; i < offset + n; i++) {
      if (this.ramp) this.level += (this.goal - this.level) / this.ramp--
      l[i] = Number.isFinite(l[i]) ? l[i] * this.level : 0
      r[i] = Number.isFinite(r[i]) ? r[i] * this.level : 0
    }
    if (this.retiring && !this.ramp) this.settle(renderer)
  }
  hold() {
    this.outgoingL = this.lastL
    this.outgoingR = this.lastR
    return !!(this.lastL || this.lastR)
  }
  clear() {
    this.lastL = this.lastR = this.outgoingL = this.outgoingR = 0
  }
}

/** Sample-clock transport shared with the variable-quantum test harness.
 * Both buses advance together during A/B. Previews and count-in clicks are
 * mixed after the tap and are never passed to the offline render worker.
 */
export class Deck {
  renderer: Renderer
  playing = false
  recording = false
  continuous = false
  wraps = 0
  private readonly directClick = new ClickGate()
  private readonly cueA = new CueControl('a')
  private readonly cueB = new CueControl('b')
  get click() {
    return this.directClick.enabled
  }
  set click(value: boolean) {
    this.directClick.set(value, this.clickFade())
  }
  count = 0
  ended = false
  private readonly left = new Float32Array(BLOCK)
  private readonly right = new Float32Array(BLOCK)
  private readonly rate: number
  private readonly transition: number
  private readonly history: FadeHistory
  private before?: Renderer
  private pendingStretch?: { renderer: Renderer; end: number; cue?: CueMix; cueB?: CueMix }
  private writing?: WriteSession
  private fade = 0
  private wait = 0
  private fill = 0
  private compare?: Renderer
  private pendingReference?: PendingReference
  private outgoing?: Renderer
  private outgoingGain = 0
  private readonly olderL = new Float32Array(BLOCK)
  private readonly olderR = new Float32Array(BLOCK)
  private detaching = false
  private referenceEnd = 0
  private observer?: ChannelWindow
  private peakL = 0
  private peakR = 0
  private a = 1
  private b = 0
  private targetA = 1
  private targetB = 0
  private glide = 0
  private limit = 0
  private tap?: { id: string; sink: TapSink }
  private launch?: Launch
  private unconfirmed?: Launch
  onlaunch?: (token: number, frame: number, error?: string) => void
  onstop?: (token: number, frame: number) => void
  private stopAt = Infinity
  private stopToken = 0
  private bounded = false
  private clickTick = 0
  private clickFrame = 0
  private clickAge = Infinity
  private clickFreq = 0
  private clickGain = 0
  private subdivisions = 1
  private countTotal = 0
  private countBeats = 0
  private nextCount = 0
  private pulses = new Float64Array(0)
  private countSubdivision = 1
  private held = 0
  private preview = 0
  private lastL = 0
  private lastR = 0
  private transitionL = 0
  private transitionR = 0
  private resumeBuffered = false
  private enteredAtLoop = false
  private ramp = 0
  private guardB = 0
  readonly pages = new PageCache()
  constructor(song: Song, sources: SourceMap, rate: number, stretchPreview?: ReadonlySet<string>) {
    this.rate = rate
    this.transition = Math.max(1, Math.round(rate * 0.006))
    this.history = new FadeHistory(this.transition)
    this.renderer = new Renderer(song, sources, rate, this.pages, undefined, stretchPreview)
    this.renderer.setLoop(song.loopEnabled ? song.loop : undefined)
    this.setCue(song.cue)
    if (song.cueB) this.setCue(song.cueB, 'b')
    this.limit = endFrame(song, sources, this.rate)
  }
  get frame() {
    return this.renderer.frame
  }
  mix(moves: MixerMove[], end?: number) {
    this.renderer.mix(moves, this.playing || this.held > 0 || this.preview > 0)
    if (this.pendingStretch) {
      this.pendingStretch.renderer.mix(moves, false)
      if (end !== undefined) this.pendingStretch.end = end
    }
    if (end !== undefined) this.limit = end
  }
  observe(observer?: ChannelWindow) {
    this.observer = observer
    this.renderer.observe(observer)
  }
  mixReference(moves: MixerMove[], mode: Audition, db: number) {
    const target = this.pendingReference?.renderer ?? this.compare
    if (!target) return
    target.mix(moves, this.playing)
    this.switch(mode, db)
  }
  get referenceWaiting() {
    return !!this.pendingReference
  }
  get referenceSettled() {
    return !this.pendingReference && !this.outgoing && !this.detaching
  }
  get transitioning() {
    return !!this.before || !!this.outgoing || this.detaching || !!this.pendingStretch
  }
  meters(): Meters {
    const values = this.renderer.meters()
    this.renderer.vocalMeters(values)
    this.compare?.vocalMeters(values)
    values[this.renderer.song.master.id] = [this.peakL, this.peakR]
    this.peakL = this.peakR = 0
    return values
  }
  private measure(l: Float32Array, r: Float32Array, offset: number, count: number) {
    let a = this.peakL,
      b = this.peakR
    for (let i = offset; i < offset + count; i++) {
      a = Math.max(a, Math.abs(l[i]))
      b = Math.max(b, Math.abs(r[i]))
    }
    this.peakL = a
    this.peakR = b
  }
  get hasCueB() {
    return !!(this.cueB.mix || this.launch?.renderer.song.cueB)
  }
  setCue(mix?: CueMix, bus: CueBus = 'a') {
    const control = bus === 'a' ? this.cueA : this.cueB
    if (bus === 'b' && mix) this.history.enableB()
    control.click.set(!!mix?.click, this.clickFade(true))
    const ramp = this.playing || this.held || this.preview > 0 ? Math.round(this.rate * 0.005) : 0
    control.set(mix, ramp)
    if (!control.retiring) this.renderer.configureCue(mix, ramp, bus)
    // A pending media handoff is already constructed but may spend many
    // callbacks waiting for pages. Keep it in sync with scalar cue edits.
    if (this.pendingStretch) {
      if (bus === 'a') this.pendingStretch.cue = mix
      else this.pendingStretch.cueB = mix
      this.pendingStretch.renderer.configureCue(mix, 0, bus)
    }
  }
  private prepareCues(renderer: Renderer, song: Song) {
    renderer.configureCue(song.cue)
    if (song.cueB) {
      this.history.enableB()
      renderer.configureCue(song.cueB, 0, 'b')
    }
  }
  get queued() {
    return this.launch?.frame
  }
  get queuedLatency() {
    return this.launch?.renderer.latency ?? 0
  }
  get referenceLatency() {
    return this.pendingReference?.renderer.latency ?? this.compare?.latency ?? 0
  }
  get feedLatency() {
    return Math.max(this.renderer.latency, this.pendingStretch?.renderer.latency ?? 0)
  }
  rejectLaunch(reason: string) {
    const launch = this.launch
    if (!launch) return false
    this.launch = undefined
    this.onlaunch?.(launch.token, launch.frame, reason)
    return true
  }
  scheduleStop(frame: number, token: number) {
    if (!this.playing || !Number.isSafeInteger(frame) || frame < this.frame - 1e-8)
      throw new Error('Choose a future position on the running timeline.')
    const song = this.renderer.song
    if (!this.bounded && song.loopEnabled && frame > song.loop.end)
      throw new Error('Choose a stop position within the active loop.')
    this.stopAt = frame
    this.stopToken = token
  }
  cancelStop() {
    this.stopAt = Infinity
    this.stopToken = 0
    if (this.bounded) {
      this.bounded = false
      const song = this.renderer.song
      this.renderer.setLoop(song.loopEnabled ? song.loop : undefined)
      this.compare?.setLoop(song.loopEnabled ? song.loop : undefined)
    }
  }
  private finishRange() {
    this.endWrite()
    this.onstop?.(this.stopToken, this.stopAt)
    this.cancel()
    this.cancelStop()
    this.playing = false
    this.ended = true
    this.held = this.preview = 0
    this.renderer.panic()
  }
  /** Prepare a complete replacement before its boundary. Audio processing
   * only splits the current quantum and activates the prepared graph. */
  schedule(song: Song, sources: SourceMap, frame: number, token: number) {
    this.checkStretch(true)
    if (!this.playing) throw new Error('Start playback before queuing a scene.')
    if (!Number.isSafeInteger(frame) || frame < this.frame - 1e-8)
      throw new Error('The launch boundary has passed. Choose a later beat.')
    if (this.renderer.song.loopEnabled && frame > this.renderer.song.loop.end)
      throw new Error('Choose a launch within the current loop.')
    if ((this.compare && !this.detaching) || this.pendingReference)
      throw new Error('Stop version comparison before launching a scene.')
    const next = new Renderer(song, sources, this.rate, this.pages)
    this.prepareCues(next, song)
    next.setLoop(!this.bounded && song.loopEnabled ? song.loop : undefined)
    const first =
      this.frame + Math.ceil((frame - this.frame) / this.renderer.step - 1e-8) * this.renderer.step
    next.seek(first, true)
    if (this.tap) next.capture(this.tap.id, this.tap.sink)
    this.cancel()
    const runway = next.latency * next.step
    const canFollow =
      next.latency > 0 &&
      next.latency === this.renderer.latency &&
      first - this.frame > runway + 1e-8 &&
      !this.wait &&
      !this.fill
    this.launch = {
      token,
      renderer: next,
      frame,
      ready: false,
      prepareAt: canFollow ? first - runway : -Infinity,
      following: false,
      end: endFrame(song, sources, this.rate),
      previous: this.renderer,
      previousEnd: this.limit,
      previousCue: this.cueA.mix,
      previousCueB: this.cueB.mix,
      previousWraps: this.wraps,
    }
    this.checkLaunch()
  }
  checkLaunch() {
    this.checkStretch()
    this.checkReference()
    const launch = this.launch
    if (!launch) return
    launch.ready = launch.renderer.need(launch.frame, 4096, true).length === 0
    if (!launch.following && launch.ready && this.frame > launch.prepareAt + 1e-8) {
      launch.prepareAt = -Infinity
      launch.renderer.primeOutput()
    }
  }
  cancel(token?: number) {
    // A UI cancellation may cross the audio callback that activates the
    // scene. Until the UI accepts that launch, retain one rollback graph.
    // Restore it before any subsequent prune can evict the active media.
    const active = this.unconfirmed
    if (active && active.token === token) {
      this.unconfirmed = undefined
      if (active.renderer !== this.renderer) return
      const prior = active.previous
      prior.seek(this.frame)
      if (this.tap) prior.capture(this.tap.id, this.tap.sink)
      this.renderer.capture()
      this.renderer.observe()
      this.before = this.playing ? this.renderer : undefined
      this.fade = this.playing ? this.transition : 0
      this.wait = this.fill = 0
      this.history.reset()
      this.renderer = prior
      prior.observe(this.observer)
      this.wraps = active.previousWraps
      this.limit = active.previousEnd
      this.cueA.set(active.previousCue)
      this.cueB.set(active.previousCueB)
      this.nextClick(true)
      return
    }
    const job = this.launch
    if (!job || (token != null && job.token !== token)) return
    this.launch = undefined
    this.onlaunch?.(job.token, job.frame, 'Launch cancelled.')
  }
  accept(token: number) {
    if (this.unconfirmed?.token === token) this.unconfirmed = undefined
  }
  private activate() {
    const next = this.launch!
    this.launch = undefined
    if (!next.ready) {
      this.onlaunch?.(
        next.token,
        next.frame,
        'The scene was not buffered in time. Launch again on a later beat.',
      )
      return
    }
    next.renderer.seek(this.frame, true)
    this.endWrite()
    // A compatible lookahead graph already inherited these memories one
    // compensation interval earlier and advanced its own replacement clips.
    if (!next.renderer.latency) next.renderer.inherit(this.renderer)
    this.renderer.capture()
    this.renderer.observe()
    this.wraps = 0
    this.unconfirmed = next
    this.renderer = next.renderer
    this.renderer.observe(this.observer)
    this.cueA.set(next.renderer.song.cue)
    this.cueB.set(next.renderer.song.cueB)
    this.limit = next.end
    this.before = undefined
    this.fade = this.wait = this.fill = 0
    this.history.reset()
    this.enteredAtLoop = Math.abs(this.frame - next.renderer.song.loop.start) < 1e-8
    this.nextClick(true)
    this.onlaunch?.(next.token, next.frame)
  }
  writeMonitor(entries: WriteMonitorEntry[], token: number, pass: number, sources: SourceMap, song?: Song) {
    if (!entries.length) {
      if (this.writing?.token === token) this.endWrite(true)
      return
    }
    if (!this.playing || this.recording || this.compare || this.launch || pass !== this.wraps) return
    if (song) {
      const session = new WriteSession(song, entries, token, !this.bounded && song.loopEnabled)
      if (this.frame >= session.end) return
      const target = this.pendingStretch?.renderer ?? this.renderer
      this.update(song, sources, session, target.stretchPreview)
    }
    if (this.writing?.token === token) this.writing.move(entries, this.frame)
  }
  endWrite(release = false) {
    if (release) this.writing?.move([], this.frame)
    else {
      this.renderer.endWrite()
      this.before?.endWrite()
      this.pendingStretch?.renderer.endWrite()
    }
    this.writing = undefined
  }
  writeValue(token: number, value: number | number[]) {
    if (!this.writing || token !== this.writing.token) return
    const controls = this.writing.controls
    const frame = this.frame
    for (let i = 0; i < controls.length; i++) {
      const level = typeof value === 'number' ? value : value[i]
      if (Number.isFinite(level)) controls[i].move(level, frame)
    }
  }
  update(song: Song, sources: SourceMap, writes?: WriteSession, stretchPreview?: ReadonlySet<string>) {
    this.cancel()
    const next = new Renderer(song, sources, this.rate, this.pages, writes, stretchPreview)
    const end = endFrame(song, sources, this.rate)
    this.prepareCues(next, song)
    next.setLoop(!this.bounded && song.loopEnabled ? song.loop : undefined)
    const stretch = stretchPreview || this.renderer.stretchPreview || this.pendingStretch
    this.pendingStretch = undefined
    this.endWrite(true)
    this.writing = writes
    // A moved stream may point well outside the currently resident pages.
    // Keep the outgoing graph advancing until the new reader can actually
    // play at the same cursor. A later plan supersedes this one atomically.
    if (stretch && !this.recording && this.playing && next.need(this.frame, 4096, true).length) {
      this.pendingStretch = { renderer: next, end, cue: song.cue, cueB: song.cueB }
      this.limit = Math.max(this.limit, end)
      return
    }
    this.install(next, end)
  }
  private checkStretch(force = false) {
    const pending = this.pendingStretch
    if (!pending || (!force && pending.renderer.need(this.frame, 4096, true).length)) return
    this.pendingStretch = undefined
    this.install(pending.renderer, pending.end, pending)
  }
  private install(next: Renderer, end: number, cues: Pick<Song, 'cue' | 'cueB'> = next.song) {
    const song = next.song
    this.compare?.setLoop(!this.bounded && song.loopEnabled ? song.loop : undefined)
    next.seek(this.frame, true)
    if (this.tap) next.capture(this.tap.id, this.tap.sink)
    const previousRenderer = (this.wait || this.fill) && this.before ? this.before : this.renderer
    const previewing = !this.playing && (this.held > 0 || this.preview > 0 || this.renderer.pendingNotes)
    const changed = next.timingChanged(previousRenderer)
    const bridge = this.playing && !this.count && previousRenderer.primed && changed
    const wait = next.inherit(previousRenderer, false, bridge ? 'handoff' : previewing ? 'preview' : 'direct')
    this.renderer.observe()
    next.observe(this.observer)
    const previous = this.renderer.song
    if (this.before && this.fade && !this.wait && !this.fill) {
      const loop = previous.loopEnabled && !this.bounded ? previous.loop : undefined
      this.history.retain(this.before, this.fade, previewing, loop)
    }
    if (
      previous.loopEnabled !== song.loopEnabled ||
      previous.loop.start !== song.loop.start ||
      previous.loop.end !== song.loop.end
    ) {
      this.wraps = 0
      this.enteredAtLoop = Math.abs(this.frame - song.loop.start) < 1e-8
    }
    if (previousRenderer !== this.renderer) this.renderer.capture()
    // The previous graph has consumed sources up to cursor + oldLatency.
    // Move the replacement's source head to the same point without ever
    // processing those samples twice. A new delay line must fill before
    // becoming audible or owning the print tap.
    this.wait = wait
    this.fill = bridge ? previousRenderer.latency - wait : previewing && changed ? next.latency : 0
    if (!changed && (previewing || (previousRenderer.primed && this.playing && !this.count))) {
      this.fill = next.transitionLag(previousRenderer)
    }
    if (!this.wait && !this.fill) previousRenderer.capture()
    this.before = this.playing || previewing ? previousRenderer : undefined
    this.fade = this.before ? this.transition : 0
    this.renderer = next
    this.cueA.set(cues.cue)
    this.cueB.set(cues.cueB)
    this.limit = end
    this.nextClick(true)
  }
  setReference(
    song: Song | null,
    sources: SourceMap,
    mode: Audition,
    db: number,
    same = song === this.renderer.song,
  ) {
    this.pendingReference = undefined
    if (!song) {
      this.detaching = !!this.compare
      this.switch('a', 0)
      if (!this.playing || (!this.b && !this.outgoing)) this.releaseReference()
      return
    }
    const renderer = new Renderer(song, sources, this.rate, this.pages)
    renderer.setLoop(!this.bounded && this.renderer.song.loopEnabled ? this.renderer.song.loop : undefined)
    this.pendingReference = { renderer, mode, db, end: endFrame(song, sources, this.rate), same }
    this.checkReference()
  }
  private checkReference() {
    const pending = this.pendingReference
    if (!pending || pending.renderer.need(this.frame, 4096, true).length) return
    this.pendingReference = undefined
    this.detaching = false
    const other = pending.renderer
    other.seek(this.frame, true)
    if (pending.same) {
      other.inherit(this.renderer, true)
      other.panic()
    }
    other.primeOutput()
    if (this.outgoing && this.playing) this.smoothStop()
    this.outgoing = this.playing && this.b ? this.compare : undefined
    this.outgoingGain = this.outgoing ? this.b : 0
    this.b = 0
    this.compare = other
    this.referenceEnd = pending.end
    this.switch(pending.mode, pending.db)
  }
  private releaseReference() {
    this.compare = this.outgoing = undefined
    this.detaching = false
    this.referenceEnd = 0
    this.a = this.targetA = 1
    this.b = this.targetB = this.outgoingGain = this.glide = 0
  }
  switch(mode: Audition, db: number) {
    if (this.pendingReference) {
      this.pendingReference.mode = mode
      this.pendingReference.db = db
      if (mode !== 'a') return
    }
    this.targetA = this.compare && mode === 'b' ? 0 : 1
    this.targetB =
      !this.compare || mode === 'a' ? 0 : (mode === 'difference' ? -1 : 1) * gain(bound(db, -48, 24))
    if (this.playing) this.glide = this.transition
    else {
      this.a = this.targetA
      this.b = this.targetB
      this.glide = 0
    }
  }
  private clickFade(cue = false) {
    return this.playing && (cue || !this.count) && this.clickAge < this.rate * 0.038
      ? Math.round(this.rate * 0.003)
      : 0
  }
  private nextClick(preservePulse = false) {
    const r = this.renderer
    const tick = r.tempo.frameToTick(r.frame)
    this.subdivisions = Math.round(bound(r.song.clickSettings?.subdivisions ?? 1, 1, 8))
    this.clickTick = r.meter.beatAt(tick, this.subdivisions)
    this.clickFrame = r.tempo.tickToFrame(this.clickTick)
    if (this.clickFrame < r.frame - 1e-7) {
      this.clickTick = r.meter.nextBeat(this.clickTick, this.subdivisions)
      this.clickFrame = r.tempo.tickToFrame(this.clickTick)
    }
    this.cueA.click.set(!!this.cueA.mix?.click && !this.cueA.retiring, this.clickFade(true))
    this.cueB.click.set(!!this.cueB.mix?.click && !this.cueB.retiring, this.clickFade(true))
    if (!preservePulse) {
      this.clickAge = Infinity
      this.directClick.reset()
      this.cueA.click.reset()
      this.cueB.click.reset()
    }
  }
  private smoothStop(force = false) {
    this.transitionL = this.lastL
    this.transitionR = this.lastR
    const a = this.cueA.hold(),
      b = this.cueB.hold()
    this.ramp = force || this.lastL || this.lastR || a ? this.transition : 0
    this.guardB = force || b ? this.transition : 0
  }
  resumeFromScrub(frame?: number) {
    if (frame !== undefined) this.seek(frame)
    this.lastL = this.lastR = this.transitionL = this.transitionR = 0
    this.cueA.clear()
    this.cueB.clear()
    this.resumeBuffered = false
    this.ramp = this.playing ? this.transition : 0
    this.guardB = this.ramp
  }
  /** Exercise the real deck and cue routing once before connecting a cold
   * tuned graph to the hardware clock. The output is discarded, no input is
   * read, and the rehearsal leaves no delay contents, clock or crossfade. */
  warmVocalPath() {
    if (
      this.playing ||
      this.recording ||
      this.compare ||
      this.tap ||
      this.launch ||
      this.held ||
      this.frame !== 0 ||
      this.renderer.latency > 4096 ||
      !this.renderer.latency ||
      this.renderer.pendingNotes
    )
      return
    const mainL = new Float32Array(128),
      mainR = mainL.slice(),
      cueL = mainL.slice(),
      cueR = mainL.slice()
    const auxL = this.cueB.mix ? mainL.slice() : undefined,
      auxR = this.cueB.mix ? mainL.slice() : undefined
    this.renderer.observe(undefined)
    try {
      this.play(0, false, 0, true)
      for (let i = 0; i < 48; i++) this.render(mainL, mainR, cueL, cueR, auxL, auxR)
    } finally {
      this.stop()
      this.resumeFromScrub(0)
      this.ended = false
      this.meters()
      this.renderer.observe(this.observer)
    }
  }
  seek(frame: number) {
    this.checkStretch(true)
    this.endWrite()
    this.cancel()
    this.cancelStop()
    if (this.playing) this.smoothStop(true)
    this.resumeBuffered = false
    this.renderer.seek(frame)
    this.cueA.settle(this.renderer)
    this.cueB.settle(this.renderer)
    if (this.detaching) this.releaseReference()
    this.outgoing = undefined
    this.outgoingGain = 0
    this.compare?.seek(frame)
    this.checkReference()
    this.before = undefined
    this.fade = this.wait = this.fill = 0
    this.history.reset()
    this.count = 0
    this.wraps = 0
    this.enteredAtLoop = Math.abs(frame - this.renderer.song.loop.start) < 1e-8
    this.held = 0
    this.preview = 0
    this.peakL = this.peakR = 0
    this.nextClick()
  }
  play(frame: number, recording = false, beats = 0, continuous = false, until?: number) {
    this.seek(frame)
    this.playing = true
    this.recording = recording
    this.continuous = continuous
    this.ended = false
    if (until !== undefined) {
      this.bounded = true
      this.renderer.setLoop()
      this.compare?.setLoop()
      this.scheduleStop(until, 0)
    }
    if (beats > 0) {
      const r = this.renderer
      const tick = r.tempo.frameToTick(frame)
      this.countBeats = Math.round(bound(beats, 1, 128))
      const beatTicks = r.meter.beatTicks(tick)
      const startTick = tick - beatTicks * this.countBeats
      const startFrame = r.tempo.exactFrame(startTick)
      this.count = this.countTotal = Math.round((frame - startFrame) / r.step)
      this.countSubdivision = this.subdivisions
      this.pulses = new Float64Array(this.countBeats * this.countSubdivision)
      for (let i = 0; i < this.pulses.length; i++) {
        const t = startTick + (beatTicks * i) / this.countSubdivision
        this.pulses[i] = Math.round((r.tempo.exactFrame(t) - startFrame) / r.step)
      }
      this.nextCount = 0
    }
  }
  tapDelay(id: string) {
    let delay = this.renderer.tapDelay(id)
    if (this.before && (this.wait || this.fill)) delay = Math.max(delay, this.before.tapDelay(id))
    if (this.launch?.following) delay = Math.max(delay, this.launch.renderer.tapDelay(id))
    return delay
  }
  capture(id: string, sink: TapSink) {
    this.renderer.capture(id, sink)
    if (this.wait || this.fill) this.before?.capture(id, sink)
    if (this.launch) {
      const pending = this.launch.renderer
      pending.capture(id, sink)
      if (pending.latency && !this.launch.following) {
        pending.seek(pending.frame)
        this.checkLaunch()
      }
    }
    this.tap = { id, sink }
  }
  finishCapture() {
    this.renderer.capture()
    this.before?.capture()
    this.launch?.renderer.capture()
    this.tap = undefined
    this.recording = false
  }
  stop() {
    this.finishCapture()
    this.smoothStop()
    this.playing = this.recording = this.continuous = false
    this.seek(this.frame)
  }
  note(id: string, pitch: number, velocity: number, channel = 0) {
    if (this.tap) return
    this.renderer.note(id, pitch, velocity, channel)
    this.before?.note(id, pitch, velocity, channel)
    if (this.launch?.following) this.launch.renderer.note(id, pitch, velocity, channel)
    this.held = Math.max(0, this.held + (velocity > 0 ? 1 : -1))
    this.preview = 12 * this.rate
  }
  control(id: string, cc: number, value: number, channel = 0) {
    this.renderer.control(id, cc, value, channel)
    this.before?.control(id, cc, value, channel)
    if (this.launch?.following) this.launch.renderer.control(id, cc, value, channel)
    if (cc === 120 || cc === 123) this.held = 0
    this.preview = 12 * this.rate
  }
  panic() {
    this.held = this.preview = 0
    this.renderer.panic()
    this.before?.panic()
    if (this.launch?.following) this.launch.renderer.panic()
    if (!this.playing) this.smoothStop()
  }
  private tick(accent: boolean, subdivision = false) {
    const settings = this.renderer.song.clickSettings
    const hz = accent ? (settings?.highHz ?? 1450) : (settings?.lowHz ?? 890)
    this.clickFreq = (bound(hz, 80, Math.min(10000, this.rate * 0.45)) * Math.PI * 2) / this.rate
    const db = accent ? (settings?.accent ?? -13) : (settings?.level ?? -18)
    this.clickGain = gain(bound(db, -120, 0)) * (subdivision ? 0.5 : 1)
    this.clickAge = 0
  }
  private clickSample() {
    if (this.clickAge >= this.rate * 0.038) return 0
    const i = this.clickAge++
    const tail = bound((this.rate * 0.038 - i) / (this.rate * 0.006), 0, 1)
    return (
      this.clickGain *
      Math.sin(i * this.clickFreq) *
      Math.exp((-i * 170) / this.rate) *
      tail *
      tail *
      (3 - 2 * tail)
    )
  }
  private countIn(l: Float32Array, r: Float32Array, size: number) {
    for (let i = 0; i < size; i++) {
      if (
        this.nextCount < this.pulses.length &&
        this.countTotal - this.count >= this.pulses[this.nextCount]
      ) {
        this.tick(this.nextCount === 0, this.nextCount % this.countSubdivision !== 0)
        this.nextCount++
      }
      this.count--
      l[i] = r[i] = this.clickSample()
    }
    if (!this.count) this.clickAge = Infinity
  }
  private crossfade(
    l: Float32Array,
    r: Float32Array,
    offset: number,
    size: number,
    preview: boolean,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ) {
    if (!this.before || !this.fade) return
    const length = Math.min(size, this.fade + this.fill)
    const history = this.history
    history.read(this.before, length, preview)
    for (let i = 0; i < length; i++) {
      const j = i + offset
      let f = 1
      if (this.fill) this.fill--
      else f = this.fade-- / this.transition
      l[j] += (history.left[i] - l[j]) * f
      r[j] += (history.right[i] - r[j]) * f
      if (this.cueA.mix && cueL && cueR) {
        cueL[j] += (history.cueL[i] - cueL[j]) * f
        cueR[j] += (history.cueR[i] - cueR[j]) * f
      }
      if (this.cueB.mix && cueBL && cueBR && history.cueBL && history.cueBR) {
        cueBL[j] += (history.cueBL[i] - cueBL[j]) * f
        cueBR[j] += (history.cueBR[i] - cueBR[j]) * f
      }
    }
    if (!this.fade) this.before = undefined
  }
  /** A page wait must finish the outgoing edge even though the transport
   * cannot advance. Resume from the last emitted value, including silence.
   * A cold first Play still begins at the exact original PCM sample. */
  buffer(
    l: Float32Array,
    r: Float32Array,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ) {
    l.fill(0)
    r.fill(0)
    cueL?.fill(0)
    cueR?.fill(0)
    cueBL?.fill(0)
    cueBR?.fill(0)
    if (this.ramp && this.playing) this.resumeBuffered = true
    this.guard(l, r, cueL, cueR, cueBL, cueBR)
  }
  render(
    l: Float32Array,
    r: Float32Array,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ) {
    if (this.resumeBuffered) {
      this.smoothStop(true)
      this.resumeBuffered = false
    }
    if (cueL && cueR) {
      cueL.fill(0)
      cueR.fill(0)
    }
    if (cueBL && cueBR) {
      cueBL.fill(0)
      cueBR.fill(0)
    }
    let offset = 0
    if (this.count) {
      offset = Math.min(l.length, this.count)
      this.countIn(l, r, offset)
      this.cueA.countIn(this.renderer, l, cueL, cueR, offset)
      this.cueB.countIn(this.renderer, l, cueBL, cueBR, offset)
    }
    while (offset < l.length) {
      if (this.playing && this.frame >= this.stopAt - 1e-8) this.finishRange()
      if (this.launch && this.frame >= this.launch.frame - 1e-8) this.activate()
      const renderer = this.renderer,
        song = renderer.song
      const looping = !this.bounded && song.loopEnabled && song.loop.end > song.loop.start
      const step = renderer.step
      let size = Math.min(BLOCK, l.length - offset)
      if (!this.playing) {
        if (this.held || this.preview > 0 || renderer.pendingNotes) {
          if (renderer.pendingNotes) this.preview = Math.max(this.preview, this.rate * 12)
          renderer.render(l, r, offset, size, true, false, cueL, cueR, cueBL, cueBR)
          if (this.before) this.crossfade(l, r, offset, size, true, cueL, cueR, cueBL, cueBR)
          this.measure(l, r, offset, size)
          this.cueA.fader(renderer, cueL, cueR, offset, size)
          if (this.cueB.mix) this.cueB.fader(renderer, cueBL, cueBR, offset, size)
          this.preview -= size
        } else {
          l.fill(0, offset, offset + size)
          r.fill(0, offset, offset + size)
        }
        offset += size
        continue
      }
      if (looping && this.frame >= song.loop.end - 1e-8) {
        this.endWrite()
        this.wraps +=
          1 + Math.floor(Math.max(0, this.frame - song.loop.end) / (song.loop.end - song.loop.start))
        const wrap =
          song.loop.start + (Math.max(0, this.frame - song.loop.end) % (song.loop.end - song.loop.start))
        renderer.seek(wrap, true)
        this.compare?.seek(wrap, true)
        this.outgoing?.seek(wrap, true)
        this.before?.seek(wrap, true)
        this.nextClick(true)
      }
      const frame = this.frame
      const limit = Math.max(this.limit, this.referenceEnd, this.pendingReference?.end ?? 0)
      const end = Number.isFinite(this.stopAt)
        ? this.stopAt
        : looping
          ? song.loop.end
          : this.recording || this.continuous || !limit
            ? Infinity
            : limit
      if (frame >= end - 1e-8) {
        this.endWrite()
        this.cancel()
        this.playing = false
        this.ended = true
        continue
      }
      size = Math.min(size, Math.max(1, Math.ceil((end - frame) / step - 1e-8)))
      if (this.before && (this.wait || this.fill)) size = Math.min(size, this.wait || this.fill)
      if (this.wait) size = renderer.compensationSpan(size)
      const launch = this.launch
      if (launch) {
        size = Math.min(size, Math.max(1, Math.ceil((launch.frame - frame) / step - 1e-8)))
        if (launch.ready && !launch.following && Number.isFinite(launch.prepareAt)) {
          if (frame < launch.prepareAt - 1e-8) {
            size = Math.min(size, Math.max(1, Math.ceil((launch.prepareAt - frame) / step - 1e-8)))
          } else {
            // Copy history immediately before the old source would enter
            // the new interval. Run only the compensation span in parallel.
            // The old graph stays audible and cancellable until the boundary.
            launch.renderer.seek(frame, true)
            launch.renderer.inherit(renderer)
            launch.following = true
          }
        }
        if (launch.following) launch.renderer.render(this.left, this.right, 0, size, false, true)
      }
      if (this.before && (this.wait || this.fill)) {
        this.before.render(l, r, offset, size, false, false, cueL, cueR, cueBL, cueBR)
        this.history.mix(l, r, offset, size, cueL, cueR, cueBL, cueBR)
        if (this.wait) {
          this.wait -= size
          renderer.advanceCompensation(size)
        } else {
          this.fill -= size
          renderer.render(this.left, this.right, 0, size, false, true)
        }
        if (!this.wait && !this.fill) this.before.capture()
      } else {
        renderer.render(l, r, offset, size, false, false, cueL, cueR, cueBL, cueBR)
        if (this.before) this.crossfade(l, r, offset, size, false, cueL, cueR, cueBL, cueBR)
      }
      if (this.compare || this.glide) {
        if (this.compare) this.compare.render(this.left, this.right, 0, size)
        if (this.outgoing) this.outgoing.render(this.olderL, this.olderR, 0, Math.min(this.glide, size))
        for (let i = 0; i < size; i++) {
          if (this.glide) {
            this.a += (this.targetA - this.a) / this.glide
            this.b += (this.targetB - this.b) / this.glide
            if (this.outgoing) this.outgoingGain -= this.outgoingGain / this.glide
            this.glide--
          }
          const j = i + offset
          l[j] = this.a * l[j] + (this.compare ? this.b * this.left[i] : 0)
          r[j] = this.a * r[j] + (this.compare ? this.b * this.right[i] : 0)
          if (this.outgoingGain) {
            l[j] += this.outgoingGain * this.olderL[i]
            r[j] += this.outgoingGain * this.olderR[i]
          }
        }
        if (!this.glide) {
          this.outgoing = undefined
          this.outgoingGain = 0
          if (this.detaching) this.releaseReference()
        }
      }
      if (looping && song.loopFade && song.loopFade > 0) {
        const fade = Math.min((song.loop.end - song.loop.start) / 2, song.loopFade)
        for (let i = 0; i < size; i++) {
          const position = frame + i * step
          const distance =
            this.wraps || this.enteredAtLoop
              ? Math.min(position - song.loop.start, song.loop.end - position)
              : song.loop.end - position
          if (distance < 0 || distance >= fade) continue
          const scale = Math.sin((Math.PI * 0.5 * distance) / fade)
          l[offset + i] *= scale
          r[offset + i] *= scale
          if (cueL && cueR) {
            cueL[offset + i] *= scale
            cueR[offset + i] *= scale
          }
          if (cueBL && cueBR) {
            cueBL[offset + i] *= scale
            cueBR[offset + i] *= scale
          }
        }
      }
      this.measure(l, r, offset, size)
      if (this.directClick.active || this.cueA.click.active || this.cueB.click.active) {
        for (let i = 0; i < size; i++) {
          if (frame + i * step >= this.clickFrame - 1e-8) {
            this.tick(
              renderer.meter.downbeat(this.clickTick),
              Math.abs(renderer.meter.beatAt(this.clickTick) - this.clickTick) > 1e-6,
            )
            this.clickTick = renderer.meter.nextBeat(this.clickTick, this.subdivisions)
            this.clickFrame = renderer.tempo.tickToFrame(this.clickTick)
          }
          const sample = this.clickSample()
          if (this.directClick.active) {
            const level = sample * this.directClick.next()
            l[offset + i] += level
            r[offset + i] += level
          }
          if (this.cueA.click.active) {
            const level = sample * this.cueA.click.next()
            if (cueL && cueR) {
              cueL[offset + i] += level
              cueR[offset + i] += level
            }
          }
          if (this.cueB.click.active) {
            const level = sample * this.cueB.click.next()
            if (cueBL && cueBR) {
              cueBL[offset + i] += level
              cueBR[offset + i] += level
            }
          }
        }
        if (!this.directClick.active && !this.cueA.click.active && !this.cueB.click.active)
          this.clickAge = Infinity
      } else if (this.clickFrame < this.frame) this.nextClick()
      this.cueA.fader(renderer, cueL, cueR, offset, size)
      if (this.cueB.mix) this.cueB.fader(renderer, cueBL, cueBR, offset, size)
      offset += size
    }
    if (this.writing && this.frame >= this.writing.end) this.endWrite()
    if (this.playing && this.frame >= this.stopAt - 1e-8) this.finishRange()
    if (!this.playing) {
      if (!this.held && this.preview <= 0 && !this.renderer.pendingNotes) {
        this.before = undefined
        this.wait = this.fill = this.fade = 0
        this.history.reset()
      }
      this.outgoing = undefined
      this.outgoingGain = 0
      if (this.detaching) this.releaseReference()
    }
    this.guard(l, r, cueL, cueR, cueBL, cueBR)
  }
  private guard(
    l: Float32Array,
    r: Float32Array,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ) {
    if (this.ramp) {
      const n = Math.min(l.length, this.ramp)
      for (let i = 0; i < n; i++) {
        const phase = this.ramp-- / this.transition
        const blend = phase * phase * (3 - 2 * phase)
        l[i] += (this.transitionL - l[i]) * blend
        r[i] += (this.transitionR - r[i]) * blend
        if (cueL && cueR) {
          cueL[i] += (this.cueA.outgoingL - cueL[i]) * blend
          cueR[i] += (this.cueA.outgoingR - cueR[i]) * blend
        }
      }
    }
    // A sounding B cue must never start a ramp on the main output.
    if (this.guardB) {
      const n = Math.min(l.length, this.guardB)
      if (cueBL && cueBR)
        for (let i = 0; i < n; i++) {
          const phase = this.guardB-- / this.transition
          const blend = phase * phase * (3 - 2 * phase)
          cueBL[i] += (this.cueB.outgoingL - cueBL[i]) * blend
          cueBR[i] += (this.cueB.outgoingR - cueBR[i]) * blend
        }
      else this.guardB -= n
    }
    if (l.length) {
      this.lastL = l[l.length - 1]
      this.lastR = r[r.length - 1]
      this.cueA.lastL = cueL?.[l.length - 1] ?? 0
      this.cueA.lastR = cueR?.[l.length - 1] ?? 0
      this.cueB.lastL = cueBL?.[l.length - 1] ?? 0
      this.cueB.lastR = cueBR?.[l.length - 1] ?? 0
    }
  }
}
