import { controllerBytes } from './smf'
import { PhraseCapture } from './phrase/capture'
import type { Input } from './phrase/history'
import { MidiJournal } from './midi-journal'
import type { Destination } from './scenes'
import { MidiSync } from './midi-sync'
import { firstClockTick, PULSE, transportMessages } from './midi-clock'
import { RATE, type Song } from './model'
import { clamp, findTrack } from './domain'
import {
  MidiTake,
  HeldNotes,
  parseEvent,
  outputEvents,
  chase,
  studioEight,
  type Assignment,
  type InputMessage,
  type MappedAction,
  type MidiOut,
} from './controller'
import { preference, remember } from './preferences'
import type { Studio } from './studio'

/** Port choices are never inferred from a project. A user gesture is needed
 * for access, and external output requires a second explicit destination. */
export class Midi {
  access?: MIDIAccess
  input = ''
  output = ''
  target = ''
  channel = -1
  thru = false
  clock = false
  adapter = false
  feedback = false
  bank = 0
  error = ''
  learning?: MappedAction
  mapping = preference<Assignment[]>('controller-assignments', [])
  take?: MidiTake
  readonly sync: MidiSync
  readonly phrase: PhraseCapture
  private held = new HeldNotes()
  private clockSent = false
  private cueClock = false
  private requesting = 0
  pending = false
  get inputConnected() {
    return this.source?.state === 'connected'
  }
  private timer = 0
  private queue: MidiOut[] = []
  private queuedThrough = -1
  private lastFrame = -1
  private lastPass = 0
  private outputTrack = ''
  private lastSong?: Song
  private source?: MIDIInput
  private portGeneration = 0
  private outgoing?: MIDIOutput & { clear?: () => void }
  private mappedOutput?: { project: string; port: MIDIOutput }
  private switchKeys = new Map<number, number>()
  get techniquesEnabled() {
    return (
      !!this.mappedOutput &&
      this.mappedOutput.project === this.u.project.id &&
      this.mappedOutput.port === this.outgoing &&
      this.outgoing.state === 'connected'
    )
  }
  get canSendTechniques() {
    return this.outgoing?.state === 'connected' && typeof this.outgoing.clear === 'function'
  }
  resetTechniques() {
    if (this.mappedOutput || this.switchKeys.size) {
      this.clearFuture()
      this.mappedOutput = undefined
      this.lastSong = undefined
      this.queuedThrough = -1
    }
  }
  setTechniques(active: boolean) {
    this.resetTechniques()
    if (active && this.canSendTechniques && this.outgoing) {
      this.mappedOutput = { project: this.u.project.id, port: this.outgoing }
      this.lastSong = undefined
      this.queuedThrough = -1
    }
    this.u.notify()
  }
  constructor(private u: Studio) {
    this.sync = new MidiSync(u)
    this.phrase = new PhraseCapture(u)
    this.mapping = this.mapping.filter(
      (m) =>
        m &&
        Number.isInteger(m.channel) &&
        m.channel >= 0 &&
        m.channel <= 15 &&
        Number.isInteger(m.cc) &&
        m.cc >= 0 &&
        m.cc <= 127 &&
        [
          'play',
          'stop',
          'record',
          'loop',
          'panic',
          'gain',
          'pan',
          'mute',
          'solo',
          'bankLeft',
          'bankRight',
        ].includes(m.action),
    )
    window.addEventListener('blur', () => this.panic())
    window.addEventListener('pagehide', () => {
      this.phrase.clear()
      this.disconnect()
    })
  }
  get recording() {
    return !!this.take
  }
  get recoveryText() {
    const journal = (this.take ?? this.u.live.midi?.take)?.journal
    switch (journal?.checkpoint) {
      case 'waiting':
        return 'Waiting for MIDI input'
      case 'pending':
        return 'Saving first recovery checkpoint…'
      case 'ready':
        return 'First recovery checkpoint saved'
      default:
        return 'MIDI recovery unavailable'
    }
  }
  private send(data: number[], at?: number) {
    if (!this.outgoing || this.outgoing.state !== 'connected') return
    try {
      this.outgoing.send(data, at)
    } catch (e) {
      this.error = (e as Error).message
      this.outgoing = undefined
      this.u.notify()
    }
  }
  private clearFuture() {
    try {
      this.outgoing?.clear?.()
    } catch {
      this.error = 'MIDI output disconnected before the scheduled messages could be cleared.'
      this.outgoing = undefined
      this.u.notify()
    }
    const now = performance.now()
    for (const [key, until] of this.switchKeys) if (until >= now) this.send([0x80 | (key >> 7), key & 127, 0])
    this.switchKeys.clear()
  }
  setClock(active: boolean) {
    if (active === this.clock || (active && this.sync.follow)) return
    this.clock = active
    if (this.timer) {
      this.clearFuture()
      if (!active && this.clockSent) this.send([0xfc])
      this.cueClock = active
      this.clockSent = false
      this.queuedThrough = -1
      this.fill()
    }
    this.u.notify()
  }
  panic = () => {
    this.phrase.boundary()
    this.u.live.releasePads()
    const position = this.u.transport.recordPosition()
    this.take?.release(position.frame, position.pass)
    const live = this.u.live.midi
    if (live && position.frame >= live.start)
      live.take.release(Math.min(position.frame, live.end ?? Infinity), 0)
    this.held.clear()
    this.u.transport.panic()
    if (this.outgoing?.state === 'connected') {
      this.clearFuture()
      for (let c = 0; c < 16; c++) {
        this.send([0xb0 | c, 64, 0])
        this.send([0xb0 | c, 123, 0])
        this.send([0xb0 | c, 120, 0])
      }
    }
  }
  disconnect = () => {
    this.resetTechniques()
    ++this.portGeneration
    ++this.requesting
    this.pending = false
    this.learning = undefined
    this.sync.reset()
    this.stopOutput()
    this.thru = this.clock = this.feedback = false
    this.panic()
    if (this.source) {
      this.source.onmidimessage = null
      void this.source.close().catch(() => undefined)
    }
    if (this.outgoing) void this.outgoing.close().catch(() => undefined)
    if (this.access) this.access.onstatechange = null
    this.access = this.source = this.outgoing = undefined
    this.input = this.output = ''
    this.u.notify()
  }
  enable = async () => {
    if (this.pending || this.access) return
    const request = ++this.requesting
    this.pending = true
    this.u.notify()
    try {
      this.error = ''
      if (!navigator.requestMIDIAccess) throw Error('No Web MIDI here. Use typing keys or the piano roll.')
      await this.u.transport.resume()
      if (request !== this.requesting) return
      const access = await navigator.requestMIDIAccess({ sysex: false })
      if (request !== this.requesting) return
      this.access = access
      this.access.onstatechange = () => {
        void this.connect()
      }
      await this.connect()
    } catch (e) {
      if (request === this.requesting)
        this.error = (e as Error).message + '. Use typing keys or the piano roll.'
    } finally {
      if (request === this.requesting) {
        this.pending = false
        this.u.notify()
      }
    }
  }
  async connect() {
    const token = ++this.portGeneration
    try {
      this.error = ''
      const input = this.access?.inputs.get(this.input)
      const out = this.access?.outputs.get(this.output)
      if (input !== this.source || input?.state === 'disconnected') {
        this.sync.reset()
        if (this.source) {
          this.source.onmidimessage = null
          void this.source.close().catch(() => undefined)
          this.panic()
        }
        this.learning = undefined
        this.source = input?.state === 'connected' ? input : undefined
        if (this.source) {
          this.source.onmidimessage = (e) => {
            if (e.data && e.data[0] >= 0xf0) {
              if (this.u.panel === 'show') return
              this.sync.receive(e.data, e.timeStamp)
              return
            }
            const parsed = e.data && parseEvent(e.data)
            if (parsed && (this.channel < 0 || this.channel === parsed.channel))
              this.receive(parsed, e.timeStamp)
          }
          await this.source.open()
          if (token !== this.portGeneration) return
        }
      }
      if (out !== this.outgoing || out?.state === 'disconnected') {
        this.resetTechniques()
        this.stopOutput()
        this.panic()
        if (this.outgoing) void this.outgoing.close().catch(() => undefined)
        this.outgoing = out?.state === 'connected' ? out : undefined
        if (this.outgoing) {
          await this.outgoing.open()
          if (token !== this.portGeneration) return
          this.lights()
          if (this.u.playing) this.startOutput()
        }
      }
    } catch (e) {
      this.error = (e as Error).message
    }
    this.u.notify()
  }
  lights() {
    if (this.adapter && this.feedback && this.outgoing)
      for (const data of studioEight.feedback(this.u.song, this.bank)) this.send(data)
  }
  private act(action: MappedAction, value: number, index?: number) {
    const u = this.u
    const t = index !== undefined ? u.song.tracks[index] : u.track
    if (
      t &&
      (action === 'gain' || action === 'pan') &&
      u.writer.accepts(t.id, action === 'gain' ? 'gainDb' : 'pan')
    ) {
      const level = action === 'gain' ? Number((-60 + (value * 72) / 127).toFixed(2)) : value / 63.5 - 1
      u.writer.ride(level, true)
      return
    }
    if (action === 'pan' && t)
      u.trackEdit(t.id, 'MIDI pan', (d) => {
        d.pan = value / 63.5 - 1
      })
    if (action === 'gain' && t) u.gain(t.id, Number((-60 + (value * 72) / 127).toFixed(2)))
    if (value < 64) return
    switch (action) {
      case 'play':
        void u.play()
        break
      case 'stop':
        u.stop()
        break
      case 'record':
        void this.toggle()
        break
      case 'loop':
        u.toggleLoop()
        break
      case 'panic':
        this.panic()
        break
      case 'bankLeft':
        this.bank = Math.max(0, this.bank - 8)
        break
      case 'bankRight':
        this.bank = clamp(this.bank + 8, 0, Math.floor(Math.max(0, u.song.tracks.length - 1) / 8) * 8)
        break
      case 'mute':
      case 'solo':
        if (t) {
          const key = action === 'mute' ? 'muted' : 'solo'
          u.trackEdit(t.id, 'Controller ' + key, (d) => {
            d[key] = !d[key]
          })
        }
        break
    }
    this.lights()
    u.notify()
  }
  receive(m: InputMessage, timestamp = performance.now()) {
    // A stage cue can only address its own opt-in local rack. It cannot
    // remap another command, forward hardware messages or arm a recorder.
    if (this.u.panel === 'show') {
      const id = this.u.showInput
      if (id && this.u.pairOwner === 'show') {
        if (m.kind === 'note') this.u.transport.note(id, m.pitch, m.velocity, m.channel)
        else this.u.transport.control(id, m.cc, m.value, m.channel)
      }
      return
    }
    if (this.u.capture.calibration) return
    if (this.u.live.map(m)) return
    if (m.kind === 'control' && m.cc >= 0 && m.cc < 128) {
      if (this.learning) {
        this.mapping = [
          ...this.mapping.filter((v) => v.cc !== m.cc || v.channel !== m.channel),
          { cc: m.cc, channel: m.channel, action: this.learning },
        ]
        remember('controller-assignments', this.mapping)
        this.learning = undefined
        this.u.notify()
        return
      }
      const map = this.mapping.find((a) => m.channel === a.channel && a.cc === m.cc)
      if (map) {
        this.act(map.action, m.value)
        return
      }
      if (this.adapter) {
        const match = studioEight.decode(m, this.bank)
        if (match) {
          this.act(match.action, m.value, match.index)
          return
        }
      }
    }
    const u = this.u
    let track = u.live.midi?.target.trackId || this.take?.trackId || this.target || u.trackId
    if (m.kind === 'note' && !m.velocity) {
      track = this.held.release(m.channel, m.pitch) ?? track
    }
    if (findTrack(u.song, track)?.kind !== 'instrument') return
    const now = performance.now()
    const stamp = Number.isFinite(timestamp) ? clamp(timestamp, now - 250, now) : now
    const { frame: f, pass } = u.transport.recordPosition(stamp)
    this.take?.add(m, f, pass)
    u.live.receive(m, f)
    if (m.kind === 'note') {
      if (m.velocity && !this.held.press(m.channel, m.pitch, track)) {
        this.panic()
        u.warn('Too many overlapping MIDI notes. Released all held keys.')
        return
      }
      this.phrase.receive('device', track, m, stamp, { frame: f, pass })
      u.transport.note(track, m.pitch, m.velocity, m.channel)
      if (this.thru)
        this.send([(m.velocity ? 0x90 : 0x80) | m.channel, m.pitch, m.velocity || m.releaseVelocity || 0])
    } else {
      this.phrase.receive('device', track, m, stamp, { frame: f, pass })
      u.transport.control(track, m.cc, m.value, m.channel)
      if (this.thru) this.send(controllerBytes({ ...m, tick: 0 }))
    }
  }
  keyboard(
    trackId: string,
    pitch: number,
    velocity: number,
    channel = 0,
    source: Input | 'preview' = 'typing',
  ) {
    if (source !== 'preview')
      this.phrase.receive(source, trackId, { kind: 'note', pitch, velocity, channel }, performance.now())
    this.u.transport.note(trackId, pitch, velocity, channel)
    if (this.take?.trackId === trackId) {
      const { frame, pass } = this.u.transport.recordPosition()
      this.take.add({ kind: 'note', pitch, velocity, channel }, frame, pass)
    }
    if (this.u.live.midi?.target.trackId === trackId)
      this.u.live.receive({ kind: 'note', pitch, velocity, channel }, this.u.cursor())
    if (this.thru) this.send([(velocity ? 0x90 : 0x80) | channel, pitch, velocity])
  }
  createTake(trackId: string, start: number, song: Song, target?: Destination) {
    this.phrase.boundary()
    const u = this.u
    let journal: MidiJournal | undefined
    try {
      journal = new MidiJournal({
        projectId: u.project.id,
        trackId,
        start,
        song,
        target,
        cursor: () => (u.transport.playing ? u.cursor() : start),
        pass: () => (target || !u.transport.playing ? 0 : u.transport.loopPass),
        position: () => {
          if (!u.transport.playing) return { frame: start, pass: 0 }
          const position = u.transport.recordPosition()
          if (!target) return position
          return { frame: clamp(position.frame, start, u.live.midi?.end ?? 1e12), pass: 0 }
        },
        warn: u.warn,
        checkpointChanged: u.notify,
      })
    } catch (error) {
      u.warn(
        'MIDI recovery is unavailable for this take. Save a portable project after recording. ' +
          (error as Error).message,
      )
    }
    return new MidiTake(trackId, start, song, journal)
  }
  toggle = async () => {
    const u = this.u
    if (this.take) {
      u.stop()
      return
    }
    if (u.stretches.busy) return u.alert('Finish or cancel the stretch before recording MIDI.')
    if (u.capture.busy || u.job || !u.writable()) return
    if (u.playing) u.stop()
    let track = findTrack(u.song, this.target || u.trackId)
    if (!track || track.kind !== 'instrument') {
      const next = u.addTrack('instrument')
      if (!next) return
      track = findTrack(u.song, next)!
    }
    if (track.locked) {
      u.warn('Unlock the instrument before recording.')
      return
    }
    const start = u.song.loopEnabled && u.position >= u.song.loop.end ? u.song.loop.start : u.position
    u.paused = false
    const recording = (this.take = this.createTake(track.id, start, u.song))
    const generation = ++u.playGeneration
    u.dock = 'piano'
    u.select(track.id, track.clips.find((c) => c.kind === 'midi')?.id)
    u.open()
    try {
      await u.transport.play(start, { continuous: true })
      if (recording !== this.take || generation !== u.playGeneration) {
        if (!this.take && u.playGeneration === generation + 1) u.transport.stop()
        return
      }
      this.startOutput()
    } catch (e) {
      if (this.take === recording) {
        this.take = undefined
        const draft = recording.finish(u.song, start, 0)
        void u.files.finishMidi(recording.journal, start, 0, draft ? undefined : 'empty')
      }
      u.warn(e)
    }
    u.notify()
  }
  finish(frame: number, pass = 0) {
    const take = this.take
    if (!take) return
    this.take = undefined
    const c = take.finish(this.u.song, frame, pass)
    this.panic()
    if (!c) {
      void this.u.files.finishMidi(take.journal, frame, pass, 'empty')
      this.u.alert('No MIDI input received. Enable typing keys or select a device.')
      return
    }
    const previous = this.u.project.head
    this.u.trackEdit(take.trackId, 'Record MIDI', (t) => {
      t.clips.push(c)
    })
    const revision = this.u.project.head === previous ? undefined : this.u.project.head
    void this.u.files.finishMidi(take.journal, frame, pass, revision)
    if (!revision) return
    this.u.select(take.trackId, c.id)
    this.u.position = c.start
    this.u.alert(
      'MIDI take · ' +
        c.notes.length +
        (c.notes.length === 1 ? ' note' : ' notes') +
        ' · ' +
        c.controllers.length +
        (c.controllers.length === 1 ? ' controller' : ' controllers'),
    )
  }
  startOutput() {
    this.stopOutput()
    if (!this.outgoing || this.u.audition || this.u.scrub.active) return
    this.outputTrack = this.take?.trackId || this.target || this.u.trackId
    this.lastSong = undefined
    this.lastFrame = this.queuedThrough = -1
    this.lastPass = 0
    this.cueClock = this.clock
    this.timer = window.setInterval(() => this.fill(), 20)
    this.fill()
  }
  stopOutput() {
    if (!this.timer) return
    window.clearInterval(this.timer)
    this.timer = 0
    this.panic()
    if (this.clockSent) this.send([0xfc])
    this.cueClock = this.clockSent = false
  }
  resync() {
    this.cueClock = this.clock
    this.queuedThrough = -1
  }
  private fill() {
    if (
      !this.u.transport.playing ||
      !this.outgoing ||
      this.u.transport.countingIn ||
      this.u.transport.buffering
    )
      return
    const { frame, pass } = this.u.transport.recordPosition(),
      s = this.u.song
    const now = performance.now()
    const last = this.lastSong
    const affected =
      !last ||
      last.tempo !== s.tempo ||
      last.grooves !== s.grooves ||
      last.chords !== s.chords ||
      last.loop !== s.loop ||
      last.loopEnabled !== s.loopEnabled ||
      last.tracks.length !== s.tracks.length ||
      s.tracks.some((t, i) => {
        const before = last.tracks[i]
        return (
          t.id !== before.id ||
          t.clips !== before.clips ||
          t.instrument?.techniques !== before.instrument?.techniques ||
          t.midiInput !== before.midiInput ||
          t.muted !== before.muted
        )
      })
    const wrap = frame < this.lastFrame - 512 || (this.lastFrame >= 0 && pass > this.lastPass)
    this.lastPass = pass
    if (affected || wrap || frame > this.queuedThrough + 240 || this.queuedThrough < 0) {
      this.clearFuture()
      if (this.clock && (this.cueClock || wrap)) {
        this.cueClock = false
        if (this.clockSent) this.send([0xfc])
        const commands = transportMessages(this.u.map.frameToTick(frame))
        if (commands) {
          for (const bytes of commands) this.send(bytes)
          this.clockSent = true
        } else {
          this.clock = this.clockSent = false
          this.u.warn('MIDI clock stopped. The playhead is beyond the song position range.')
        }
      }
      if (this.lastFrame >= 0)
        for (let ch = 0; ch < 16; ch++) {
          this.send([0xb0 | ch, 64, 0])
          this.send([0xb0 | ch, 123, 0])
        }
      this.lastSong = s
      try {
        this.queue = outputEvents(s, this.outputTrack, this.techniquesEnabled)
      } catch (error) {
        this.stopOutput()
        this.resetTechniques()
        this.u.warn('MIDI output stopped. ' + (error as Error).message)
        return
      }
      for (const event of chase(this.queue, frame)) this.send(event, now)
      this.queuedThrough = frame
    }
    const end = Math.min(frame + Math.round(0.08 * RATE), s.loopEnabled ? s.loop.end : Infinity)
    if (end <= this.queuedThrough) return
    let lo = 0,
      hi = this.queue.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.queue[mid].frame < this.queuedThrough) lo = mid + 1
      else hi = mid
    }
    let sent = 0
    for (let i = lo; i < this.queue.length && this.queue[i].frame < end; i++) {
      if (++sent > 2048) {
        this.stopOutput()
        this.u.warn('MIDI output stopped. Too many simultaneous messages.')
        return
      }
      const event = this.queue[i]
      const due = now + (Math.max(0, event.frame - frame) * 1000) / RATE
      if (event.switchKey) {
        if (!this.techniquesEnabled) continue
        const [status, pitch] = event.data
        const key = (status & 15) * 128 + pitch
        if (status >> 4 === 9) this.switchKeys.set(key, Infinity)
        else if (this.switchKeys.has(key)) this.switchKeys.set(key, due)
        else continue
      }
      this.send(event.data, due)
    }
    if (this.clock) {
      const map = this.u.map
      let tick = firstClockTick(map, this.queuedThrough)
      while (map.tickToFrame(tick) < end) {
        this.send([0xf8], now + (Math.max(0, map.tickToFrame(tick) - frame) * 1000) / RATE)
        tick += PULSE
      }
    }
    this.lastFrame = frame
    this.queuedThrough = end
  }
}
