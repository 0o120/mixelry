import type { InputMessage } from '../controller'
import { findTrack } from '../domain'
import { preference, remember } from '../preferences'
import type { Studio } from '../studio'
import { inputs, PhraseHistory, type Clock, type Input } from './history'

type Options = Record<Input | 'enabled', boolean>
const key = 'phrase-inputs'
const defaults: Options = { enabled: true, device: true, typing: true, touch: true }

export class PhraseCapture {
  private readonly history = new PhraseHistory()
  private project = ''
  private timer?: number
  private options = preference<Options>(key, defaults, (v) =>
    Object.keys(defaults).every((k) => typeof v[k as keyof Options] === 'boolean'),
  )
  generation = 0
  constructor(private readonly u: Studio) {}
  get enabled() {
    return this.options.enabled
  }
  selected(input: Input) {
    return this.options[input]
  }
  get available() {
    return this.project === this.u.project.id && this.history.available
  }
  get participating() {
    return this.enabled && inputs.some((i) => this.selected(i))
  }
  private now(at = performance.now(), position?: { frame: number; pass: number }): Clock {
    const { transport, song, position: cursor } = this.u
    if (!transport.playing || transport.countingIn || transport.buffering)
      return { at, playing: false, frame: cursor, pass: 0 }
    const { frame, pass } = position ?? transport.recordPosition(at)
    return { at, playing: true, frame, pass, loop: song.loopEnabled ? song.loop : undefined }
  }
  private expiry() {
    if (this.timer !== undefined || !this.history.size) return
    this.timer = window.setTimeout(
      () => {
        this.timer = undefined
        const changed = this.history.available
        this.history.expire(performance.now())
        if (this.u.panel === 'phrase') this.generation++
        if (changed !== this.history.available || this.u.panel === 'phrase') this.u.notify()
        this.expiry()
      },
      Math.max(250, this.history.expires! - performance.now() + 1),
    )
  }
  receive(
    input: Input,
    track: string,
    m: InputMessage,
    stamp: number,
    position?: { frame: number; pass: number },
  ) {
    const u = this.u
    if (
      !this.enabled ||
      !this.selected(input) ||
      u.booting ||
      u.audition ||
      u.capture.calibration ||
      u.scrub.active ||
      u.midi.recording ||
      u.live.recording ||
      u.transport.countingIn ||
      u.transport.buffering ||
      findTrack(u.song, track)?.kind !== 'instrument'
    )
      return
    if (this.project !== u.project.id) {
      if (this.project) this.clear()
      this.project = u.project.id
    }
    const prior = this.history.available
    this.history.add(track, input, m, this.now(stamp, position))
    if (prior !== this.history.available) u.notify()
    this.expiry()
  }
  boundary = () => {
    if (this.history.size) this.history.boundary(this.now())
  }
  snapshot() {
    if (this.project !== this.u.project.id) return
    return this.history.snapshot(this.now())
  }
  open = () => this.u.open('phrase')
  clear = () => {
    this.generation++
    this.history.clear()
    this.project = ''
    window.clearTimeout(this.timer)
    this.timer = undefined
    this.u.endAudition('phrase')
    this.u.notify()
  }
  configure = (name: keyof Options, value: boolean) => {
    this.options = { ...this.options, [name]: value }
    this.clear()
    const saved = remember(key, this.options)
    if (!saved) this.u.warn('MIDI history settings apply to this tab. Browser preferences are unavailable.')
    return saved
  }
  disable = () => {
    if (this.configure('enabled', false)) this.u.alert('MIDI history is off. Recent events cleared.')
    else
      this.u.warn(
        'MIDI history is off in this tab. Recent events cleared. Browser preferences are unavailable.',
      )
  }
}
