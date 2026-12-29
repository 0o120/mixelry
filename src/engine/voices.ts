import type { Instrument, MidiClip, Track } from '../model'
import { runtimeState } from '../processor-state'
import type { SourceMap } from './pages'
import type { Stereo } from './effects'
import { bound, clipFade, envelope, type Envelope, gain, octaveRatio, SegmentList } from './math'
import type { TempoMap } from './time'
import { Expression, ExpressionLane, playsNote } from './controllers'
import { drum, Ladder, Tone } from './oscillator'
import { readZone, SampleMap, type Region } from './sampler'
import { isModal, modalHost, ModalSynth } from './modal'

function ownRelease(inst?: Instrument) {
  if (inst && isModal(inst.type)) return bound(inst.params.release ?? modalHost[inst.type].release, 0.001, 10)
  return inst?.type === 'drums'
    ? bound(inst.params.decay ?? 1, 0.25, 3)
    : bound(inst?.params.release ?? 0.12, 0.001, 10)
}
type TailContext = { track: Track; sources: SourceMap; time: TempoMap; rate: number }
export function hasOneShot(inst?: Instrument, depth = 0): boolean {
  if (depth > 8) throw new Error('Instrument layers exceed the supported depth')
  return (
    !!inst &&
    ((inst.type === 'sampler' && inst.params.oneShot === 1) ||
      !!inst.layers?.some((layer) => hasOneShot(layer, depth + 1)))
  )
}
function shotTail(inst: Instrument, { track, sources, time, rate }: TailContext) {
  const map = new SampleMap(inst, sources, rate, bound(inst.params.tune ?? 0, -2400, 2400))
  const variants = new Uint32Array(128)
  const bend = bound(inst.params.bendRange ?? 2, 0, 96)
  let maximum = 0
  for (const clip of track.clips) {
    if (clip.kind !== 'midi' || clip.muted) continue
    const lanes: ExpressionLane[] = []
    for (const note of clip.notes) {
      if (note.tick >= clip.lengthTicks || !playsNote(note)) continue
      const zone = map.pick(note.pitch, note.velocity, variants[note.pitch]++)
      if (!zone || zone.loopEnd > zone.loop) {
        maximum = Math.max(maximum, ownRelease(inst))
        continue
      }
      const channel = note.channel ?? 0
      const lane = (lanes[channel] ??= new ExpressionLane(clip, channel, time, bend))
      const onset = time.tickToFrame(clip.startTick + note.tick)
      const duration = lane.travel(onset, ((zone.end - zone.start) * rate) / zone.speed)
      maximum = Math.max(maximum, duration / rate)
    }
  }
  return maximum
}
export function releaseSeconds(inst?: Instrument, depth = 0, context?: TailContext) {
  if (depth > 8) throw new Error('Instrument layers exceed the supported depth')
  const current = inst && runtimeState(inst)
  let tail = inst && !current ? 0 : ownRelease(current)
  if (context && current?.type === 'sampler' && current.params.oneShot === 1)
    tail = shotTail(current, context)
  for (const layer of inst?.layers ?? []) tail = Math.max(tail, releaseSeconds(layer, depth + 1, context))
  return tail
}

class Voice {
  noteId?: string
  start = 0
  release = 0
  end = -1
  choke = Infinity
  pitch = 0
  channel = 0
  level = 0
  velocity = 0
  hz = 0
  glideHz = 0
  variant = 0
  group = 0
  pitchOrigin = 0
  vibratoOrigin = 0
  startCos = 0
  startSin = 0
  addedDepth = NaN
  addedPhase = 0
  pedal = false
  low = 0
  lastTime = -1
  clip?: MidiClip
  volume?: Envelope
  lane?: ExpressionLane
  zone?: Region
  oneShot = false
  ladder?: Ladder

  configure(
    pitch: number,
    velocity: number,
    channel: number,
    start: number,
    release: number,
    tail: number,
    tune: number,
    variant: number,
    group: number,
    zone?: Region,
    clip?: MidiClip,
    lane?: ExpressionLane,
  ) {
    this.start = start
    this.release = release
    this.end = release + tail
    this.choke = Infinity
    this.pitch = pitch
    this.channel = channel
    this.hz = 440 * 2 ** ((pitch - 69 + tune / 100) / 12)
    this.glideHz = 0
    this.level = (velocity / 127) * (clip ? gain(clip.gainDb) : 1) * (zone?.gain ?? 1)
    this.velocity = velocity / 127
    this.clip = clip
    this.lane = lane
    this.pedal = false
    this.pitchOrigin = lane ? lane.values[lane.index(start)].at(start) : start
    this.addedDepth = NaN
    this.addedPhase = 0
    this.variant = variant
    this.group = group
    this.zone = zone
    this.oneShot = false
    this.low = 0
    this.lastTime = -1
    this.ladder?.reset()
  }
  alignVibrato(state: Expression, baseCents: number, radians: number) {
    this.startCos = Math.cos(this.start * radians)
    this.startSin = Math.sin(this.start * radians)
    this.vibratoOrigin =
      state.pitch * (baseCents + 50 * state.modulation) -
      state.vibratoCos * this.startCos -
      state.vibratoSin * this.startSin
  }
  shorten(frame: number, fade: number) {
    this.choke = Math.min(this.choke, frame)
    this.end = Math.min(this.end, frame <= this.start ? frame : frame + fade)
  }
  matches(prior?: Voice) {
    return (
      !!prior &&
      prior.noteId === this.noteId &&
      prior.clip?.id === this.clip?.id &&
      prior.start === this.start &&
      prior.pitch === this.pitch &&
      prior.channel === this.channel
    )
  }
}

type Target = Stereo & { muted: boolean; audible: boolean; receivesVoice: boolean }
type PressureCurve = { gain: Float64Array; brightness: number }

/** Build only for an explicit patch mapping. All layers on the instrument
 * share one table. No allocation or dB conversion in a render quantum. */
function pressureCurve(track: Track): PressureCurve | undefined {
  const shape = track.patch?.pressure
  if (!shape) return
  const level = bound(shape.gainDb, -36, 12)
  return {
    gain: Float64Array.from({ length: 128 }, (_, value) => gain((level * value) / 127)),
    brightness: bound(shape.brightness, -1, 1),
  }
}
function pressureLevel(state: Expression, pitch: number, shape?: PressureCurve) {
  const key = state.aftertouch?.[pitch] ?? 0
  return shape
    ? (1 + 0.25 * state.pressure) * shape.gain[Math.round(127 * key)]
    : 1 + 0.25 * (state.pressure + key)
}

function chokeGroup(drums: boolean, pitch: number) {
  return drums && (pitch === 42 || pitch === 44 || pitch === 46 || pitch === 64) ? 1 : 0
}

/** One prepared instrument and its optional layers. Sequenced voices are
 * indexed by time. Live voices run against a separate sample count while the
 * transport is parked, so keyboard preview never moves the playhead. */
export class VoiceBank {
  private readonly type: string
  private readonly rate: number
  private readonly outputRate: number
  private readonly attack: number
  private readonly decay: number
  private readonly sustain: number
  private readonly release: number
  private readonly choke: number
  private readonly tune: number
  private readonly detune: number
  private readonly bendRange: number
  private readonly level: number
  private readonly tone: Tone
  private readonly modal?: ModalSynth
  private readonly vibratoStep: number
  private readonly vibratoScale: number
  private readonly cutoff: number
  private readonly dynamicLevel?: Envelope
  private readonly dynamicCutoff?: Envelope
  private readonly dynamicBrightness?: Envelope
  private readonly dynamicVibrato?: Envelope
  private readonly dynamicDrive?: Envelope
  private readonly dynamicResonance?: Envelope
  private readonly resonance: number
  private readonly drive: number
  private readonly filterEnv: number
  private readonly filterDecay: number
  private readonly keyTrack: number
  private readonly glide: number
  private readonly samples?: SampleMap
  private readonly oneShot: boolean
  private readonly voices: SegmentList<Voice>
  private readonly tails: Voice[] = []
  private readonly live: Voice[]
  private readonly stolen = new Voice()
  private readonly layers: VoiceBank[]
  private readonly outputs?: Record<string, string>
  private readonly targets: (Target | null | undefined)[] = []
  private readonly expression = Array.from({ length: 16 }, () => new Expression())
  private readonly variants = new Uint32Array(128)
  private clock = 0

  constructor(
    track: Track,
    sources: SourceMap,
    time: TempoMap,
    rate: number,
    outputRate: number,
    inst: Instrument = track.instrument ?? { type: 'synth', params: {} },
    depth = 0,
    inherited?: Record<string, string>,
    private readonly pressure = pressureCurve(track),
  ) {
    if (depth > 8) throw new Error('Instrument layers exceed the supported depth')
    // Leave the serialized future state untouched. Its children have
    // independent contracts and still receive every scheduled/live event.
    const current = runtimeState(inst)
    const params = current?.params ?? {}
    this.type = current?.type ?? ''
    this.rate = rate
    this.outputRate = outputRate
    const host = isModal(this.type) ? modalHost[this.type] : undefined
    this.attack = rate * bound(params.attack ?? host?.attack ?? (this.type === 'sampler' ? 0 : 0.006), 0, 10)
    this.decay =
      this.type === 'drums'
        ? bound(params.decay ?? 1, 0.25, 3)
        : rate * bound(params.decay ?? 0.25, 0.001, 10)
    this.sustain = bound(params.sustain ?? 1, 0, 1)
    this.release = rate * ownRelease(current)
    this.choke = rate * 0.002
    this.tune = bound(params.tune ?? 0, -2400, 2400)
    this.detune = 2 ** (this.tune / 1200)
    this.bendRange = bound(params.bendRange ?? 2, 0, 96)
    this.level = gain(
      params.gainDb ?? host?.gainDb ?? (this.type === 'drums' ? -5 : this.type === 'sampler' ? -3 : -15),
    )
    this.tone = new Tone(this.type, params, outputRate)
    this.oneShot = this.type === 'sampler' && params.oneShot === 1
    if (isModal(this.type)) this.modal = new ModalSynth(this.type, outputRate, this.tune, params)
    this.vibratoStep = (2 * Math.PI * this.tone.rate) / rate
    this.vibratoScale = Math.LN2 / (1200 * 2 * Math.PI * this.tone.rate)
    this.dynamicLevel = envelope(
      track.automation,
      'instrument:gainDb',
      time,
      params.gainDb ?? 20 * Math.log10(this.level),
    )
    if (this.type === 'synth' || this.type === 'analog')
      this.dynamicCutoff = envelope(track.automation, 'instrument:cutoff', time, this.tone.cutoff)
    this.resonance = bound(params.resonance ?? 0.28, 0, 1)
    this.drive = gain(bound(params.drive ?? 4, 0, 24))
    this.filterEnv = bound(params.filterEnv ?? 18, -48, 60)
    this.filterDecay = bound(params.filterDecay ?? 0.32, 0.01, 5)
    this.keyTrack = bound(params.keyTrack ?? 0.4, 0, 1)
    if (this.type === 'analog') {
      this.dynamicDrive = envelope(track.automation, 'instrument:drive', time, params.drive ?? 4)
      this.dynamicResonance = envelope(track.automation, 'instrument:resonance', time, this.resonance)
    }
    this.dynamicBrightness = envelope(track.automation, 'instrument:brightness', time, this.tone.brightness)
    this.dynamicVibrato = envelope(track.automation, 'instrument:vibrato', time, this.tone.vibrato)
    this.cutoff =
      this.type === 'synth' && this.tone.cutoff < 20000
        ? 1 - Math.exp((-2 * Math.PI * this.tone.cutoff) / outputRate)
        : 1
    if (this.type === 'sampler') this.samples = new SampleMap(inst, sources, outputRate, this.tune)
    this.outputs = inst.outputs ?? inherited
    this.layers = (inst.layers ?? []).map(
      (layer) =>
        new VoiceBank(track, sources, time, rate, outputRate, layer, depth + 1, this.outputs, this.pressure),
    )
    const count = current ? Math.round(bound(params.voices ?? host?.voices ?? 32, 1, 64)) : 0
    this.glide = count === 1 && this.type === 'analog' ? bound(params.glide ?? 0, 0, 1) : 0
    this.live = Array.from({ length: count }, () => new Voice())
    if (this.type === 'analog') {
      for (const v of this.live) v.ladder = new Ladder()
      this.stolen.ladder = new Ladder()
    }
    const voices: Voice[] = []
    for (const clip of current ? track.clips : []) {
      if (clip.kind !== 'midi' || clip.muted) continue
      const lanes: ExpressionLane[] = []
      const volume = clip.automation && envelope(clip.automation, 'gainDb', time, clip.gainDb, clip.start)
      for (const note of clip.notes) {
        if (note.tick >= clip.lengthTicks || !playsNote(note)) continue
        const channel = Math.round(bound(note.channel ?? 0, 0, 15))
        const lane = (lanes[channel] ??= new ExpressionLane(
          clip,
          channel,
          time,
          this.bendRange,
          this.tone.vibrato,
          this.vibratoStep,
        ))
        const start = time.tickToFrame(clip.startTick + note.tick)
        const release =
          this.type === 'drums'
            ? start
            : lane.release(
                time.tickToFrame(clip.startTick + Math.min(clip.lengthTicks, note.tick + note.duration)),
                clip.start + clip.length,
              )
        const variation = this.variants[note.pitch]++
        const zone = this.samples?.pick(note.pitch, note.velocity, variation)
        if (this.samples && !zone) continue
        const group = zone?.group ?? chokeGroup(this.type === 'drums', note.pitch)
        const voice = new Voice()
        voice.noteId = note.id
        if (this.type === 'analog') voice.ladder = new Ladder()
        voice.configure(
          note.pitch,
          note.velocity,
          channel,
          start,
          release,
          this.release,
          this.tune,
          variation,
          group,
          zone,
          clip,
          lane,
        )
        if (lane.motion)
          voice.alignVibrato(lane.values[lane.index(start)], this.tone.vibrato, this.vibratoStep)
        if (this.oneShot && zone && zone.loopEnd === zone.loop) {
          voice.oneShot = true
          voice.end = voice.release =
            start + lane.travel(start, ((zone.end - zone.start) * rate) / zone.speed)
        }
        if (volume) {
          voice.volume = volume
          voice.level = (note.velocity / 127) * (zone?.gain ?? 1)
        }
        voices.push(voice)
      }
    }
    this.variants.fill(0)
    voices.sort((a, b) => a.start - b.start)
    const held: Voice[] = []
    for (const v of voices) {
      if (this.glide && held.length && held[0].release >= v.start) v.glideHz = held[0].hz - v.hz
      for (let i = held.length - 1; i >= 0; i--) {
        const prior = held[i]
        if (v.group && prior.group === v.group) prior.shorten(v.start, this.choke)
        if (prior.end <= v.start || prior.choke < Infinity) held.splice(i, 1)
      }
      if (held.length >= count) held.shift()!.shorten(v.start, this.choke)
      held.push(v)
    }
    this.voices = new SegmentList(voices)
  }

  connect(all: Map<string, Target>, allowed?: Set<string>, audible = true) {
    if (this.outputs) {
      for (const [key, target] of Object.entries(this.outputs)) {
        const pitch = Number(key)
        if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127)
          throw new Error('Invalid instrument output pitch')
        const bus = all.get(target)
        if (!bus) throw new Error('Missing instrument output track')
        bus.receivesVoice = true
        this.targets[pitch] =
          bus.muted || (!audible && bus.audible) || (allowed && !allowed.has(target)) ? null : bus
      }
    }
    for (const layer of this.layers) layer.connect(all, allowed, audible)
  }
  excludeOutput(bus: Target) {
    for (let i = 0; i < this.targets.length; i++) if (this.targets[i] === bus) this.targets[i] = null
    for (const layer of this.layers) layer.excludeOutput(bus)
  }
  inherit(previous: VoiceBank, sourceFrame: number) {
    if (previous.type !== this.type) return
    this.clock = previous.clock
    this.variants.set(previous.variants)
    if (this.type === 'analog' || this.cutoff < 1 || this.dynamicCutoff || this.dynamicVibrato) {
      // A mixer edit does not release held sequenced notes. Copy only
      // active controller/filter memories, matching stable note identities
      // if editing an earlier clip changed the ordering of the index.
      const voices = this.voices.items,
        old = previous.voices.items
      for (
        let i = this.voices.first(sourceFrame);
        i < voices.length && voices[i].start < sourceFrame;
        i = this.voices.next(sourceFrame, i + 1)
      ) {
        const v = voices[i]
        let prior = old[i]
        if (!v.matches(prior)) {
          let j = previous.voices.first(sourceFrame)
          while (j < old.length && old[j].start < sourceFrame && !v.matches(old[j]))
            j = previous.voices.next(sourceFrame, j + 1)
          if (j >= old.length || !v.matches(old[j])) continue
          prior = old[j]
        }
        v.low = prior.low
        v.lastTime = prior.lastTime
        v.addedDepth = prior.addedDepth
        v.addedPhase = prior.addedPhase
        if (v.ladder && prior.ladder) Object.assign(v.ladder, prior.ladder)
      }
    }
    for (let i = 0; i < this.live.length && i < previous.live.length; i++) {
      const ladder = this.live[i].ladder
      Object.assign(this.live[i], previous.live[i])
      if (ladder) this.live[i].ladder = Object.assign(ladder, previous.live[i].ladder)
    }
    for (let i = 0; i < this.expression.length; i++) {
      Object.assign(this.expression[i], previous.expression[i])
      // A comparison can release all its live notes while A is still
      // playing. Per-key pressure belongs to the individual graph.
      this.expression[i].aftertouch = previous.expression[i].aftertouch?.slice()
    }
    for (let i = 0; i < this.layers.length && i < previous.layers.length; i++)
      this.layers[i].inherit(previous.layers[i], sourceFrame)
  }
  private noteOff(v: Voice) {
    v.release = Math.max(this.clock, v.start + this.rate * 0.005)
    v.end = v.release + this.release
    v.pedal = false
  }
  note(pitch: number, velocity: number, channel = 0) {
    for (let i = 0; i < this.layers.length; i++) this.layers[i].note(pitch, velocity, channel)
    if (!this.live.length) return
    if (velocity > 0) {
      const variant = this.variants[pitch]++
      const zone = this.samples?.pick(pitch, velocity, variant)
      if (this.samples && !zone) return
      const group = zone?.group ?? chokeGroup(this.type === 'drums', pitch)
      let free = this.live[0]
      for (let i = 0; i < this.live.length; i++) {
        const v = this.live[i]
        if (v.group && v.group === group) v.shorten(this.clock, this.choke)
        if (v.end <= this.clock || (free.end > this.clock && v.start < free.start)) free = v
      }
      const overlap = this.glide && free.release >= this.clock && free.end > this.clock ? free.hz : 0
      if (free.end > this.clock && free.start < this.clock) {
        const ladder = this.stolen.ladder
        Object.assign(this.stolen, free)
        if (ladder) this.stolen.ladder = Object.assign(ladder, free.ladder)
        this.stolen.shorten(this.clock, this.choke)
      }
      free.configure(
        pitch,
        velocity,
        channel,
        this.clock,
        this.type === 'drums' ? this.clock : Infinity,
        this.release,
        this.tune,
        variant,
        group,
        zone,
      )
      if (overlap) free.glideHz = overlap - free.hz
      free.pitchOrigin = this.expression[channel].at(this.clock)
      free.alignVibrato(this.expression[channel], this.tone.vibrato, this.vibratoStep)
      if (this.oneShot && zone && zone.loopEnd === zone.loop) {
        free.oneShot = true
        free.end = free.release =
          this.clock + ((zone.end - zone.start) * this.rate) / (zone.speed * this.expression[channel].pitch)
      }
    } else {
      let first: Voice | undefined
      for (let i = 0; i < this.live.length; i++) {
        const v = this.live[i]
        if (
          v.channel === channel &&
          v.pitch === pitch &&
          v.release === Infinity &&
          !v.pedal &&
          (!first || first.start > v.start)
        )
          first = v
      }
      if (first) {
        if (this.expression[channel].sustained) first.pedal = true
        else this.noteOff(first)
      }
    }
  }
  control(cc: number, value: number, channel = 0) {
    const state = this.expression[channel]
    if (!state) return
    const oldPitch = state.pitch
    state.apply(this.clock, cc, value, this.bendRange, this.tone.vibrato, this.vibratoStep)
    for (let i = 0; i < this.live.length; i++) {
      const v = this.live[i]
      if (v.channel !== channel || v.end <= this.clock) continue
      if (cc === 120) v.shorten(this.clock, this.choke)
      else if (v.oneShot && v.zone && oldPitch !== state.pitch && !Number.isFinite(v.choke)) {
        const remaining =
          ((v.zone.end - v.zone.start) * this.rate) / v.zone.speed - (state.at(this.clock) - v.pitchOrigin)
        v.end = v.release = this.clock + Math.max(0, remaining / state.pitch)
      } else if ((v.pedal && !state.sustained) || (cc === 123 && v.release === Infinity)) this.noteOff(v)
    }
    for (let i = 0; i < this.layers.length; i++) this.layers[i].control(cc, value, channel)
  }
  get pendingShot(): boolean {
    if (this.oneShot)
      for (let i = 0; i < this.live.length; i++) {
        const v = this.live[i]
        if (v.oneShot && v.end > this.clock) return true
      }
    for (let i = 0; i < this.layers.length; i++) if (this.layers[i].pendingShot) return true
    return false
  }
  panic() {
    this.stolen.end = -1
    for (let i = 0; i < this.live.length; i++) this.live[i].end = -1
    for (let i = 0; i < this.expression.length; i++) {
      this.expression[i].apply(this.clock, 121, 0)
      this.expression[i].vibratoCos = this.expression[i].vibratoSin = 0
    }
    for (let i = 0; i < this.layers.length; i++) this.layers[i].panic()
  }
  /** Keep only voices sounding at the explicit export boundary. A later
   * key in the same choke group was excluded, so it must not cut a tail. */
  releaseSources(frame: number) {
    this.tails.length = 0
    const voices = this.voices.items
    for (
      let i = this.voices.first(frame);
      i < voices.length && voices[i].start < frame;
      i = this.voices.next(frame, i + 1)
    ) {
      this.tails.push(voices[i])
    }
    for (const layer of this.layers) layer.releaseSources(frame)
  }
  mix(
    l: Float64Array,
    r: Float64Array,
    frame: number,
    step: number,
    size: number,
    preview: boolean,
    releaseAt: number,
  ) {
    if (!preview && frame >= releaseAt) {
      for (let i = 0; i < this.tails.length; i++)
        this.renderVoice(this.tails[i], l, r, frame, step, size, releaseAt)
    } else if (!preview) {
      const voices = this.voices.items,
        end = Math.min(frame + step * size, releaseAt)
      for (
        let i = this.voices.first(frame);
        i < voices.length && voices[i].start < end;
        i = this.voices.next(frame, i + 1)
      ) {
        this.renderVoice(voices[i], l, r, frame, step, size, releaseAt)
      }
    }
    for (let i = 0; i < this.live.length; i++) {
      const v = this.live[i]
      if (this.clock < v.end)
        this.renderVoice(v, l, r, this.clock, step, size, Infinity, preview ? this.clock : frame)
    }
    if (this.clock < this.stolen.end)
      this.renderVoice(this.stolen, l, r, this.clock, step, size, Infinity, preview ? this.clock : frame)
    for (let i = 0; i < this.layers.length; i++)
      this.layers[i].mix(l, r, frame, step, size, preview, releaseAt)
    this.clock += step * size
  }
  private envelope(age: number) {
    if (this.attack > 0 && age < this.attack) return Math.max(0, age / this.attack)
    if (this.sustain === 1 || age >= this.attack + this.decay) return this.sustain
    const x = 1 - (age - this.attack) / this.decay
    return this.sustain + (1 - this.sustain) * x * x
  }
  private renderVoice(
    v: Voice,
    l: Float64Array,
    r: Float64Array,
    frame: number,
    step: number,
    size: number,
    releaseAt = Infinity,
    automationFrame = frame,
  ) {
    const output = this.targets[v.pitch]
    if (output === null) return
    if (output) {
      l = output.l
      r = output.r
    }
    const release = v.oneShot ? v.release : Math.min(v.release, releaseAt)
    const excluded = Number.isFinite(v.choke) && v.choke >= releaseAt
    const end = excluded
      ? v.oneShot
        ? v.release
        : release + this.release
      : Math.min(v.end, release + this.release)
    if (frame >= end) return
    const from = Math.max(0, Math.ceil((v.start - frame) / step - 1e-8))
    const to = Math.min(size, Math.ceil((end - frame) / step - 1e-8))
    const amp = v.level * this.level
    const clip = v.clip
    const lane = v.lane
    let point = lane?.index(frame + from * step) ?? 0
    let state = lane ? lane.values[point] : this.expression[v.channel]
    let expressionGain = pressureLevel(state, v.pitch, this.pressure)
    let expressionColor = (this.pressure?.brightness ?? 0) * (state.aftertouch?.[v.pitch] ?? 0)
    const releaseAmp = this.envelope(release - v.start)
    let modalPitch = 0
    if (
      (this.cutoff < 1 || this.dynamicCutoff || v.ladder || this.dynamicVibrato) &&
      Math.abs(v.lastTime - frame - from * step) > Math.max(1e-7, Number.EPSILON * Math.abs(frame) * 8)
    ) {
      v.low = 0
      v.addedDepth = NaN
      v.addedPhase = 0
      v.ladder?.reset()
    }
    for (let i = from; i < to; i++) {
      const t = frame + i * step
      if (lane) {
        while (point + 1 < lane.values.length && lane.values[point + 1].frame <= t) {
          state = lane.values[++point]
          expressionGain = pressureLevel(state, v.pitch, this.pressure)
          expressionColor = (this.pressure?.brightness ?? 0) * (state.aftertouch?.[v.pitch] ?? 0)
        }
      }
      const parameterFrame = automationFrame === frame ? t : automationFrame + i * step
      const age = t - v.start
      const time = (state.at(t) - v.pitchOrigin) / this.rate
      let a =
        (this.dynamicLevel ? v.level * gain(this.dynamicLevel.at(parameterFrame)) : amp) *
        state.expression *
        state.volume *
        expressionGain
      if (v.volume && clip) a *= gain(v.volume.at(t - clip.start))
      if (clip && (clip.fadeIn || clip.fadeOut)) a *= clipFade(clip, t - clip.start)
      if (!excluded && t >= v.choke) a *= Math.max(0, 1 - (t - v.choke) / this.choke)
      if (this.type === 'drums') {
        const value = a * drum(v.pitch, time * this.detune, this.decay * this.detune, v.variant)
        l[i] += value * state.panL
        r[i] += value * state.panR
        continue
      }
      a *= t >= release ? releaseAmp * ((release + this.release - t) / this.release) ** 3 : this.envelope(age)
      if (this.modal) {
        if (modalPitch !== state.pitch) {
          this.modal.begin(v.pitch, v.velocity, state.pitch, time, age / this.rate)
          modalPitch = state.pitch
        }
        const brightness = this.dynamicBrightness?.at(parameterFrame) ?? this.tone.brightness
        this.modal.step(brightness + state.timbre - 0.5 + state.modulation * 0.18 + expressionColor)
        l[i] += this.modal.left * a * state.panL
        r[i] += this.modal.right * a * state.panR
      } else if (v.zone) {
        readZone(
          v.zone,
          time,
          (v.zone.speed * state.pitch) / this.outputRate,
          l,
          r,
          i,
          a * state.panL,
          a * state.panR,
        )
      } else {
        const tint = this.dynamicBrightness
          ? this.dynamicBrightness.at(parameterFrame) - this.tone.brightness
          : 0
        const vibrato = this.dynamicVibrato
          ? (bound(this.dynamicVibrato.at(parameterFrame), 0, 100) - this.tone.vibrato) / 50
          : 0
        let phase = time * v.hz,
          width = (v.hz * state.pitch) / this.outputRate
        if (!lane || lane.motion) {
          const target = state.pitch * (this.tone.vibrato + 50 * state.modulation)
          const projected = state.vibratoCos * v.startCos + state.vibratoSin * v.startSin
          phase += (v.vibratoOrigin + projected - target) * v.hz * this.vibratoScale
        }
        if (this.dynamicVibrato) {
          const current = vibrato * 50 * state.pitch
          if (current !== v.addedDepth) {
            if (Number.isFinite(v.addedDepth)) {
              v.addedPhase += (v.addedDepth - current) * (1 - Math.cos(this.vibratoStep * age))
            }
            v.addedDepth = current
          }
          phase += v.addedPhase * v.hz * this.vibratoScale
        }
        if (this.glide && v.glideHz) {
          const residual = Math.exp(-time / this.glide)
          phase += v.glideHz * this.glide * (1 - residual)
          width += (v.glideHz * residual * state.pitch) / this.outputRate
        }
        const elapsed = age / this.rate,
          depth = state.modulation + vibrato,
          color = state.timbre - 0.5 + tint + expressionColor
        let value = this.tone.value(phase, width, elapsed, depth, color)
        if (v.ladder) {
          const mod =
            (v.pitch - 60) * this.keyTrack +
            this.filterEnv * Math.exp(-elapsed / this.filterDecay) +
            color * 36
          const base = this.dynamicCutoff
            ? bound(this.dynamicCutoff.at(parameterFrame), 30, 20000)
            : this.tone.cutoff
          const cutoff = bound(base * octaveRatio(mod / 12), 20, 20000)
          const drive = this.dynamicDrive
            ? gain(bound(this.dynamicDrive.at(parameterFrame), 0, 24))
            : this.drive
          const resonance = this.dynamicResonance
            ? bound(this.dynamicResonance.at(parameterFrame), 0, 1)
            : this.resonance
          const next = this.tone.value(
            phase + width * 0.5,
            width,
            elapsed + 0.5 / this.outputRate,
            depth,
            color,
          )
          value = v.ladder.sample(value, next, cutoff, resonance, drive, this.outputRate)
        } else {
          const cutoff = this.dynamicCutoff?.activeAt(parameterFrame)
            ? 1 -
              Math.exp(
                (-2 * Math.PI * bound(this.dynamicCutoff.at(parameterFrame), 30, 20000)) / this.outputRate,
              )
            : this.cutoff
          if (cutoff < 1) value = v.low += cutoff * (value - v.low)
          else if (this.dynamicCutoff) v.low = value
        }
        l[i] += value * a * state.panL
        r[i] += value * a * state.panR
      }
    }
    v.lastTime = frame + to * step
  }
}
