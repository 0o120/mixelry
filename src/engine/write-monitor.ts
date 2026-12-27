import type { Lane, Song, Track } from '../model'
import type { Rack } from './rack'

/** UI values are absolute lane units, except for an additive trim. The
 * interval always uses project frames, including clip-local targets. */
export type WriteMonitorEntry = {
  trackId: string
  clipId?: string
  param: string
  value: number
  trim: boolean
  start: number
  end: number
  min: number
  max: number
  pass?: number
}
export const MONITOR = Symbol('mixelry.write-monitor')
export type MonitoredLane = Lane & { [MONITOR]?: WriteControl }

export function validateWrite(entries: WriteMonitorEntry[]) {
  for (const e of entries) {
    if (
      !e.trackId ||
      !e.param ||
      !Number.isSafeInteger(e.start) ||
      !Number.isSafeInteger(e.end) ||
      e.start < 0 ||
      e.end <= e.start ||
      !Number.isFinite(e.value) ||
      !Number.isFinite(e.min) ||
      !Number.isFinite(e.max) ||
      e.max < e.min ||
      (e.pass !== undefined && (!Number.isSafeInteger(e.pass) || e.pass < 0))
    ) {
      throw new RangeError('Invalid automation monitoring target or frame range.')
    }
  }
}

export function sameTargets(prior: WriteMonitorEntry[], next: WriteMonitorEntry[]) {
  if (prior.length !== next.length) return false
  for (let i = 0; i < prior.length; i++) {
    const a = prior[i],
      b = next[i]
    if (
      a.trackId !== b.trackId ||
      a.clipId !== b.clipId ||
      a.param !== b.param ||
      a.trim !== b.trim ||
      a.start !== b.start ||
      a.end !== b.end ||
      a.min !== b.min ||
      a.max !== b.max ||
      a.pass !== b.pass
    )
      return false
  }
  return true
}

function ease(x: number) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
}
function fade(elapsed: number, span: number) {
  return span ? ease(elapsed / span) : elapsed >= 0 ? 1 : 0
}

/** The slew is a function of absolute time. Several voices and macro
 * bindings can read the same value without advancing a smoothing counter. */
export class WriteControl {
  readonly entry: WriteMonitorEntry
  private readonly session: WriteSession
  readonly param: string
  private first = true
  private fromWeight = 0
  private toWeight = 0
  private fromEnabled = 0
  private toEnabled = 0
  private from = 0
  private to = 0
  private at = 0
  private lag = 0
  private offset = 0
  private readonly slew: number
  constructor(session: WriteSession, entry: WriteMonitorEntry) {
    this.session = session
    this.entry = entry
    this.param = entry.clipId ? 'gainDb' : entry.param
    this.slew = Math.min(session.slew, Math.floor((entry.end - entry.start) / 3))
  }
  align(offset: number, latency: number, step: number) {
    this.offset = offset * step
    this.lag = (latency - offset) * step
  }
  move(value: number, frame: number, releasing = false) {
    const position = Math.max(this.entry.start, frame + this.lag)
    const fraction = fade(position - this.at, this.slew)
    this.fromWeight += (this.toWeight - this.fromWeight) * fraction
    this.fromEnabled += (this.toEnabled - this.fromEnabled) * fraction
    this.toEnabled = !releasing && value > 0 ? 1 : 0
    this.from = this.first ? value : this.from + (this.to - this.from) * fraction
    this.to = releasing ? this.from : value
    this.toWeight = releasing ? 0 : 1
    this.at = position
    this.first = false
  }
  available(frame: number) {
    const state = this.session,
      e = this.entry
    return (
      state.active &&
      frame >= e.start &&
      frame < e.end &&
      state.sourceFrame - this.offset < state.loopEnd - 1e-8 &&
      (this.toWeight > 0 || (frame >= this.at && frame < this.at + this.slew))
    )
  }
  participation(frame: number) {
    if (!this.available(frame)) return 0
    const f = fade(frame - this.at, this.slew)
    return (
      (this.fromEnabled + f * (this.toEnabled - this.fromEnabled)) * fade(this.entry.end - frame, this.slew)
    )
  }
  apply(frame: number, base: number) {
    if (!this.available(frame)) return base
    const e = this.entry
    const f = fade(frame - this.at, this.slew)
    const weight = (this.fromWeight + f * (this.toWeight - this.fromWeight)) * fade(e.end - frame, this.slew)
    const amount = this.from + f * (this.to - this.from)
    const target = Math.min(e.max, Math.max(e.min, e.trim ? base + amount : amount))
    return base + (target - base) * weight
  }
}

function attach(lanes: Lane[] | undefined, control: WriteControl): Lane[] {
  const out: MonitoredLane[] = lanes ? lanes.slice() : []
  const pos = out.findIndex((l) => l.param === control.param)
  const lane = pos < 0 ? { param: control.param, points: [] } : out[pos]
  out[pos < 0 ? out.length : pos] = { ...lane, disabled: false, [MONITOR]: control }
  return out
}

/** Only the real-time graph receives the transient lane marker. No point,
 * temporary control or callback is serialized into a project or print. */
export class WriteSession {
  readonly controls: WriteControl[]
  readonly token: number
  readonly slew: number
  readonly end: number
  readonly loopEnd: number
  sourceFrame = 0
  active = true
  private readonly tracks = new Map<string, WriteControl[]>()
  constructor(song: Song, entries: WriteMonitorEntry[], token: number, loop: boolean) {
    validateWrite(entries)
    this.token = token
    this.slew = Math.max(1, Math.round(song.rate * 0.005))
    this.loopEnd = loop ? song.loop.end : Infinity
    let end = 0
    this.controls = entries.map((entry) => {
      end = Math.max(end, entry.end)
      const item = new WriteControl(this, entry)
      const list = this.tracks.get(entry.trackId) ?? []
      list.push(item)
      this.tracks.set(entry.trackId, list)
      return item
    })
    this.end = end
  }
  bind(song: Song): Song {
    const channel = (t: Track) => {
      const controls = this.tracks.get(t.id)
      if (!controls) return t
      const copy = { ...t }
      for (const control of controls) {
        const { clipId } = control.entry
        if (clipId)
          copy.clips = copy.clips.map((c) =>
            c.id === clipId ? { ...c, automation: attach(c.automation, control) } : c,
          )
        else copy.automation = attach(copy.automation, control)
      }
      return copy
    }
    return { ...song, tracks: song.tracks.map(channel), master: channel(song.master) }
  }
  align(track: Track, rack: Rack, total: number, step: number) {
    const controls = this.tracks.get(track.id)
    if (!controls) return
    function offset(param: string): number {
      if (param.startsWith('instrument:')) return 0
      if (param === 'trimDb') return rack.input
      if (param.startsWith('fx:')) {
        const split = param.lastIndexOf(':')
        const branch = rack.members.get(param.slice(3, split))
        if (branch) return branch.offset + (param.slice(split + 1) === 'wet' ? branch.dsp.latency : 0)
      }
      return rack.input + rack.latency
    }
    for (const control of controls) {
      let point = control.entry.clipId ? 0 : offset(control.param)
      if (control.param.startsWith('macro:')) {
        const macro = track.macros?.find((m) => m.id === control.param.slice(6))
        for (const target of macro?.targets ?? []) point = Math.min(point, offset(target.param))
      }
      control.align(point, total, step)
    }
  }
  move(entries: WriteMonitorEntry[], frame: number) {
    if (entries.length && entries.length !== this.controls.length) return
    for (let i = 0; i < this.controls.length; i++) {
      this.controls[i].move(entries[i]?.value ?? 0, frame, !entries.length)
    }
  }
}
