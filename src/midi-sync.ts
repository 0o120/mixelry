import { extent, retime } from './domain'
import { IncomingClock } from './midi-clock'
import { RATE } from './model'
import type { Studio } from './studio'

/** A remote transport can own only the ordinary playback that it started.
 * Local play, project switches, writing, preview and recording take priority.
 * Never move a project tempo node in response to a MIDI event. */
export class MidiSync {
  readonly input = new IncomingClock()
  follow = false
  private generation?: number
  private timer?: number
  private armedAt?: number
  offsetMs?: number
  notice = ''
  constructor(private u: Studio) {}
  get canMatch() {
    const u = this.u
    return (
      !u.timingLocked && !u.audition && !u.playing && !u.job && !u.files.readOnly && u.song.tempo.length === 1
    )
  }
  match() {
    const sample = this.input.measure(performance.now())
    if (!this.canMatch || sample.state !== 'steady' || !sample.bpm) return
    const value = Math.round(sample.bpm * 100) / 100
    this.u.edit('Match MIDI clock', (s) => {
      s.tempo[0].bpm = value
      retime(s)
    })
  }
  private get locked() {
    const u = this.u
    return (
      u.booting ||
      !!u.job ||
      u.timingLocked ||
      !!u.audition ||
      !!u.writer.armed ||
      u.live.open ||
      !!u.pairOwner ||
      u.editing
    )
  }
  private get owns() {
    return this.generation !== undefined && this.u.playGeneration === this.generation && this.u.playing
  }
  private release(stop: boolean) {
    const owned = this.owns
    window.clearInterval(this.timer)
    this.generation = this.timer = undefined
    this.offsetMs = undefined
    this.armedAt = undefined
    if (stop && owned && !this.locked) this.u.stop()
  }
  reset() {
    this.release(true)
    this.follow = false
    this.input.reset()
    this.notice = ''
  }
  setFollow(active: boolean) {
    this.release(true)
    this.input.resetTransport()
    this.follow = active && !this.u.midi.clock && this.u.midi.inputConnected
    this.notice = ''
    this.u.notify()
  }
  private start(tick: number) {
    const u = this.u
    if (this.locked || (u.playing && !this.owns)) {
      this.notice = 'Local playback, preview or recording has priority.'
      return
    }
    let frame = u.map.tickToFrame(tick)
    const { loopEnabled, loop } = u.song
    if (loopEnabled && frame >= loop.end)
      frame = loop.start + ((frame - loop.start) % (loop.end - loop.start))
    if (!loopEnabled && frame >= extent(u.song) && extent(u.song) > 0) {
      this.notice = 'The requested position is past the end of the song.'
      return
    }
    this.notice = ''
    const running = this.owns
    this.release(false)
    u.seekVisible(frame)
    if (!running) void u.play()
    this.generation = u.playGeneration
    this.timer = window.setInterval(() => {
      if (!this.owns || this.locked) {
        this.release(false)
        return
      }
      if (this.input.measure(performance.now()).state === 'lost') this.lost()
    }, 125)
  }
  private lost() {
    this.release(true)
    this.input.resetTransport()
    this.notice = 'MIDI clock lost. Waiting for a new Start or Continue.'
    this.u.notify()
  }
  receive(data: ArrayLike<number>, stamp: number) {
    const event = this.input.message(data, stamp)
    if (!event || !this.follow) return
    if (event.kind === 'stop') {
      this.release(true)
      this.notice = ''
      return
    }
    if (event.kind === 'start' || event.kind === 'continue') {
      this.armedAt = stamp
      return
    }
    if (event.kind !== 'pulse') return
    if (event.launch) {
      if (this.armedAt === undefined || stamp - this.armedAt > 600 || performance.now() - stamp > 600) {
        this.lost()
        return
      }
      this.start(event.tick)
    } else if (this.owns && !this.locked && this.u.transport.playing) {
      const song = this.u.song
      let frame = this.u.map.tickToFrame(event.tick)
      if (song.loopEnabled && frame >= song.loop.end) {
        const loop = song.loop
        frame = loop.start + ((frame - loop.start) % (loop.end - loop.start))
      }
      let delta = this.u.transport.frameAt(stamp) - frame
      if (song.loopEnabled && frame >= song.loop.start) {
        const span = song.loop.end - song.loop.start
        delta -= Math.round(delta / span) * span
      }
      this.offsetMs = (delta * 1000) / RATE
    }
  }
}
