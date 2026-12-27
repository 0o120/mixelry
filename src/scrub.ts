import type { Studio } from './studio'
import { clamp, findClip } from './domain'
import { RATE } from './model'
import type { ScrubOptions } from './engine/live'

/** The worklet owns the audible cursor. Pointer samples describe only a
 * target position and velocity. No AudioBufferSource is created per move. */
export class ScrubController {
  enabled = false
  selectedOnly = false
  gainDb = -12
  kind?: 'drag' | 'jog'
  private generation = 0
  private timer = 0
  private lastFrame = 0
  private lastTime = 0
  private rate = 0
  private closing = false
  constructor(readonly u: Studio) {}
  get active() {
    return !!this.kind
  }
  get busy() {
    const u = this.u
    return (
      u.booting ||
      !!u.job ||
      u.capture.busy ||
      u.midi.recording ||
      u.live.open ||
      u.writer.armed !== undefined ||
      !!u.audition ||
      u.comparisonStarting ||
      (u.playing && !u.transport.playing)
    )
  }
  get available() {
    return (
      !!globalThis.AudioContext &&
      this.u.song.tracks.some((t) =>
        t.clips.some((c) => c.kind === 'audio' && !c.muted && this.u.sources[c.assetId]),
      )
    )
  }
  toggle = () => {
    if (this.active) void this.end()
    this.enabled = !this.enabled
    if (this.enabled)
      this.u.alert(
        'Drag the ruler to scrub dry audio. Release to seek. Escape returns to your starting point.',
      )
    this.u.notify()
  }
  private settings(): ScrubOptions | undefined {
    if (this.busy || this.active) {
      this.u.warn('Finish recording, automation writing, preview or live performance before scrubbing.')
      return
    }
    if (!this.available) {
      this.u.warn(
        'Audible scrubbing needs Web Audio and an unmuted audio clip. Click the clock for exact positioning.',
      )
      return
    }
    const clipIds = this.selectedOnly
      ? this.u.selected.filter((id) => findClip(this.u.song, id)?.clip.kind === 'audio')
      : undefined
    if (clipIds && !clipIds.length) {
      this.u.warn('Select an audio clip or turn off selected-only scrubbing in the position dialog.')
      return
    }
    return { gainDb: this.gainDb, clipIds }
  }
  private start(kind: 'drag' | 'jog') {
    const u = this.u
    u.commitPreview()
    this.kind = kind
    this.closing = false
    u.midi.stopOutput()
    u.notify()
    return ++this.generation
  }
  private complete(token: number, frame?: number, stop = false) {
    if (this.generation !== token || !this.active) return
    const u = this.u
    window.clearTimeout(this.timer)
    this.kind = undefined
    this.closing = false
    this.rate = 0
    if (frame !== undefined) {
      u.position = frame
      if (frame < u.origin || frame >= u.origin + (u.width * RATE) / u.pps)
        u.scroll(frame - (0.18 * u.width * RATE) / u.pps)
    }
    if (stop) u.stop()
    else if (u.transport.playing) u.midi.startOutput()
    else u.levels.current = {}
    u.notify()
  }
  begin = (frame: number, time: number) => {
    const options = this.settings()
    if (!options) return false
    const token = this.start('drag')
    this.lastFrame = frame
    this.lastTime = time
    this.rate = 0
    void this.u.transport.beginScrub(frame, 0, options).catch((error) => {
      if (token !== this.generation) return
      this.complete(token)
      this.u.warn(error)
    })
    return true
  }
  move = (frame: number, time: number) => {
    if (this.kind !== 'drag' || this.closing) return
    const d = frame - this.lastFrame
    if (!d) return
    const elapsed = Math.max(6, time - this.lastTime)
    const instantaneous = clamp((d * 1000) / (elapsed * RATE), -4, 4)
    const smoothing = this.rate * instantaneous > 0 && elapsed < 60 ? 0.42 : 0
    this.rate = this.rate * smoothing + instantaneous * (1 - smoothing)
    this.lastFrame = frame
    this.lastTime = time
    this.u.transport.scrub(frame, this.rate)
    window.clearTimeout(this.timer)
    const token = this.generation
    this.timer = window.setTimeout(() => {
      if (token !== this.generation || this.kind !== 'drag' || this.closing) return
      this.rate = 0
      this.u.transport.scrub(this.lastFrame, 0)
    }, 76)
  }
  end = async (frame?: number, stop = false) => {
    if (!this.active || this.closing) return
    this.closing = true
    window.clearTimeout(this.timer)
    const token = this.generation
    try {
      const at = await this.u.transport.endScrub(frame)
      this.complete(token, at, stop)
    } catch (error) {
      this.complete(token, undefined, stop)
      this.u.warn(error)
    }
  }
  jog = async (delta: number) => {
    if (this.kind === 'jog') await this.end(this.u.cursor())
    if (this.active || this.busy) return
    const start = this.u.cursor()
    if (!this.available) {
      this.u.seekVisible(start + delta)
      return
    }
    const options = this.settings()
    if (!options) return
    const token = this.start('jog')
    try {
      const at = await this.u.transport.jog(start, delta, options)
      if (!this.closing) this.complete(token, at)
    } catch (error) {
      this.complete(token)
      this.u.warn(error)
    }
  }
}
