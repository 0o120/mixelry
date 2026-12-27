import { clamp, findTrack, lane, findClip } from './domain'
import { targets, thin, type Target } from './automation'
import { envelopeSlice, replaceEnvelope } from './envelope-edit'
import { Envelope } from './engine/math'
import { RATE, type Point, type Range } from './model'
import type { Studio } from './studio'

export type WriteMode = 'read' | 'off' | 'touch' | 'latch' | 'write' | 'trim'
export interface Armed {
  trackId: string
  target: Target
  mode: Exclude<WriteMode, 'read' | 'off'>
  clipId?: string
}
type SourceLane = { trackId: string; base: Point[]; target: Target }

function trimmed(original: Point[], edits: Point[], info: Target, start: number, stop: number) {
  const base = new Envelope(original),
    trim = new Envelope(edits)
  const clampValue = (value: number) => clamp(value, info.min, info.max)
  const result: Point[] = []
  const list = envelopeSlice(
    original,
    start,
    stop,
    0,
    edits.map((p) => p.frame),
  )
  const tolerance = info.step * 0.1
  const sum = (frame: number) => base.at(frame) + trim.at(frame)
  // Between neighboring knots, raw = shifted power curve + straight line.
  // It is convex or concave. Twice the middle error bounds the secant
  // error, and possible clipping of the secant is checked at both limits.
  function insert(a: number, b: number, lo: number, hi: number) {
    const middle = (a + b) / 2
    let error = 2 * Math.abs(sum(middle) - (lo + hi) * 0.5)
    if (hi !== lo) {
      for (const limit of [info.min, info.max]) {
        const ratio = (limit - lo) / (hi - lo)
        if (ratio > 0 && ratio < 1)
          error += Math.abs(limit - (clampValue(lo) * (1 - ratio) + clampValue(hi) * ratio))
      }
    }
    if (b - a > 1 && error > tolerance) {
      const mid = Math.floor(middle),
        value = sum(mid)
      insert(a, mid, lo, value)
      insert(mid, b, value, hi)
    } else result.push({ frame: a, value: clampValue(lo), curve: 0 })
  }
  for (let i = 0; i + 1 < list.length; i++) {
    const p = list[i],
      q = list[i + 1]
    const d = trim.at(p.frame),
      e = trim.at(q.frame)
    const lo = p.value + d,
      hi = q.value + e
    if (d === e && lo === clampValue(lo) && hi === clampValue(hi)) result.push({ ...p, value: lo })
    else if (d === e && clampValue(lo) === clampValue(hi))
      result.push({ frame: p.frame, value: clampValue(lo), curve: 0 })
    else insert(p.frame, q.frame, lo, hi)
  }
  result.push({ frame: stop, value: clampValue(sum(stop)), curve: 0 })
  return result
}

/** Only replace the gesture interval and its release. A protected range
 * prevents the release from overwriting any sample outside the punch. */
export function written(
  points: Point[],
  edits: Point[],
  mode: WriteMode,
  info: Target,
  end: number,
  until = 1e12,
) {
  if (!edits.length || mode === 'off' || mode === 'read') return points
  const start = edits[0].frame
  if (until <= start) return points
  const stop = clamp(Math.floor(end), start, until - 1)
  const events = edits.filter((p) => p.frame <= stop).map((p) => ({ ...p }))
  const original = points.length ? points : [{ frame: 0, value: info.value, curve: 0 }]
  const tail = mode === 'touch' || mode === 'trim' ? Math.round(RATE * 0.03) : 1
  const returnAt = Math.min(until, stop + tail)
  if (events.at(-1)!.frame !== stop) events.push({ frame: stop, value: events.at(-1)!.value, curve: 0 })
  const change =
    mode === 'trim' ? trimmed(original, events, info, start, stop) : thin(events, info.step * 0.4)
  return replaceEnvelope(original, { start, end: returnAt }, change)
}

export class AutomationWriter {
  armed?: Armed
  value = 0
  restrict = false
  groupTrim = false
  private points: Point[] = []
  private sources: SourceLane[] = []
  private bounds?: Range
  private origin = 0
  private timer = 0
  private pendingStart = false
  private waitingForRange = false
  private heard?: number
  private controllerRelease = 0
  private reference?: Envelope
  private last = 0
  private pass = 0
  private label = ''
  constructor(private u: Studio) {}
  get active() {
    return !!this.points.length
  }
  get waiting() {
    return this.pendingStart || this.waitingForRange
  }
  arm(trackId: string, target: Target, mode: WriteMode, clipId?: string) {
    this.disarm()
    this.armed = mode === 'read' || mode === 'off' ? undefined : { trackId, target, mode, clipId }
    const clip = clipId ? findClip(this.u.song, clipId)?.clip : undefined
    const source = clip ? clip.automation : findTrack(this.u.song, trackId)?.automation
    const points = source?.find((l) => l.param === (clip ? 'gainDb' : target.param))?.points
    this.reference = points?.length ? new Envelope(points) : undefined
    const now = this.reference?.at(this.u.cursor() - (clip?.start ?? 0)) ?? target.value
    this.value = mode === 'trim' ? 0 : clamp(now, target.min, target.max)
    if (mode === 'write' && this.u.playing) this.begin()
    this.u.notify()
  }
  disarm() {
    this.done()
    this.armed = undefined
    this.reference = undefined
    this.groupTrim = false
    this.restrict = false
    this.u.notify()
  }
  startPlayback() {
    const requested = this.pendingStart
    this.pendingStart = false
    if (this.armed?.mode === 'write' || requested) this.begin()
  }
  private limit(a: Armed, now: number): Range {
    const u = this.u,
      selected = a.clipId ? findClip(u.song, a.clipId)?.clip : undefined
    if (a.clipId && !selected) throw Error('Select the original clip before writing.')
    let start = selected?.start ?? 0,
      end = selected ? selected.start + selected.length : 1e12
    this.origin = selected?.start ?? 0
    if (u.song.loopEnabled) {
      end = Math.min(end, u.song.loop.end)
      if (now >= u.song.loop.start) start = Math.max(start, u.song.loop.start)
    }
    if (this.restrict) {
      if (!u.range) throw Error('Choose a time selection for the automation punch.')
      start = Math.max(start, u.range.start)
      end = Math.min(end, u.range.end)
    }
    if (end <= start) throw Error('The loop, clip and automation ranges do not overlap.')
    return { start, end }
  }
  begin() {
    const u = this.u,
      a = this.armed
    if (
      !a ||
      this.active ||
      !u.playing ||
      u.audition ||
      u.midi.recording ||
      u.capture.busy ||
      u.files.readOnly ||
      u.scrub.active
    )
      return
    if (!u.transport.playing) {
      this.pendingStart = true
      u.notify()
      return
    }
    this.pendingStart = false
    u.commitPreview()
    const track = findTrack(u.song, a.trackId)
    if (!track || track.locked) return
    const { frame: now, pass } = u.transport.recordPosition()
    try {
      this.bounds = this.limit(a, now)
    } catch (e) {
      this.disarm()
      u.warn(e)
      return
    }
    if (now < this.bounds.start && a.mode !== 'write') return
    if (now >= this.bounds.end) {
      this.disarm()
      u.alert('Automation stayed outside the protected range.')
      return
    }
    if (u.live.open) {
      this.disarm()
      u.warn('Return to the arrangement before writing its automation. Use Layer gain for a live cell.')
      return
    }
    const clip = a.clipId ? findClip(u.song, a.clipId)?.clip : undefined
    const frame = Math.max(this.bounds.start, now) - this.origin
    this.waitingForRange = now < this.bounds.start
    const getBase = (key: string) => {
      const channels = clip ? clip.automation : findTrack(u.song, key)?.automation
      return channels?.find((l) => l.param === (clip ? 'gainDb' : a.target.param))?.points ?? []
    }
    this.sources = [{ trackId: a.trackId, target: a.target, base: getBase(a.trackId) }]
    if (this.groupTrim && a.mode === 'trim' && track.group && !clip) {
      for (const other of u.song.tracks) {
        if (track.group !== other.group || track.id === other.id) continue
        if (other.locked) {
          this.disarm()
          u.warn('Unlock ' + other.name + ' before trimming its edit group.')
          return
        }
        const target = targets(other).find((t) => t.param === a.target.param)
        if (!target || other.automation.find((l) => l.param === target.param)?.disabled) {
          this.disarm()
          u.warn('Enable a matching lane on ' + other.name + ' before trimming the group.')
          return
        }
        this.sources.push({ trackId: other.id, target, base: getBase(other.id) })
      }
    }
    this.pass = pass
    this.label = 'Write ' + a.target.name + ' · ' + a.mode
    this.last = frame
    this.points = [{ frame, value: this.value, curve: 0 }]
    if (!this.monitor()) return
    u.notify()
    this.timer = window.setInterval(() => {
      if (!this.active || !u.transport.playing) {
        this.done()
        return
      }
      const f = this.writeFrame()
      if (f !== undefined && f - this.last >= RATE * 0.04) {
        this.last = f
        if (u.dock === 'automation') u.notify()
      }
    }, 25)
  }
  /** Sample the frame and pass together. Speaker latency updates can
   * move the estimated cursor backward without a seek. An explicit seek
   * disarms in Studio.seek. Only a later pass or the real upper bound
   * finishes a running write, never a clock correction. */
  private writeFrame() {
    const bounds = this.bounds
    if (!this.active || !bounds) return
    const position = this.u.transport.recordPosition()
    const { frame, pass } = position
    if (pass < this.pass) return this.waitingForRange ? undefined : this.last
    if (pass === this.pass && frame < bounds.end) {
      if (this.waitingForRange && frame < bounds.start) return
      this.waitingForRange = false
      return Math.max(this.last, frame - this.origin)
    }
    this.done(position)
    this.armed = undefined
    this.reference = undefined
    this.groupTrim = false
    this.restrict = false
    this.u.alert(
      pass > this.pass
        ? 'Automation pass saved at the loop boundary.'
        : 'Automation stopped at the protected boundary.',
    )
  }
  /** Monitor one moving value in the worklet, independent of the delayed
   * visual playhead. Only a completed gesture publishes an edited song. */
  private monitor() {
    const a = this.armed
    if (!a || !this.points.length || !this.bounds) return false
    if (this.heard === this.value) return true
    try {
      const start = this.origin + this.points[0].frame,
        end = this.bounds.end
      this.u.transport.writeMonitor(
        this.sources.map((s) => ({
          trackId: s.trackId,
          clipId: a.clipId,
          param: a.clipId ? 'gainDb' : s.target.param,
          start,
          end,
          min: s.target.min,
          max: s.target.max,
          pass: this.pass,
          value: this.value,
          trim: a.mode === 'trim',
        })),
      )
      this.heard = this.value
      return true
    } catch (error) {
      this.cancel()
      this.armed = undefined
      this.u.warn(error)
      return false
    }
  }
  /** A physical control can write only its explicitly armed target. All
   * other controls keep the ordinary edit path. A trim ride is relative to
   * the existing lane, even when that underlying curve changes with time. */
  accepts(trackId: string, param: string) {
    const a = this.armed
    return (
      !!a &&
      !a.clipId &&
      a.trackId === trackId &&
      a.target.param === param &&
      this.u.playing &&
      !this.u.timingLocked &&
      !this.u.live.open &&
      !this.u.audition &&
      !this.u.files.readOnly
    )
  }
  private surfaceBase() {
    if (!this.reference) return this.armed?.target.value ?? 0
    if (!this.active) return this.reference.at(this.u.cursor())
    const { frame, pass } = this.u.transport.recordPosition()
    return this.reference.at(pass === this.pass ? Math.max(this.last, frame) : this.last)
  }
  controlValue() {
    const a = this.armed
    if (!a) return 0
    // Let a wheel gesture accumulate while the first playback graph is
    // loading. No points are written until startPlayback has a clock.
    const v =
      this.active || this.pendingStart
        ? a.mode === 'trim'
          ? this.surfaceBase() + this.value
          : this.value
        : this.surfaceBase()
    return clamp(v, a.target.min, a.target.max)
  }
  ride(value: number, device = false) {
    const a = this.armed
    if (!a) return
    const width = (a.target.max - a.target.min) * 0.5
    this.move(
      a.mode === 'trim'
        ? clamp(value - this.surfaceBase(), -width, width)
        : clamp(value, a.target.min, a.target.max),
    )
    if (device && this.active && (a.mode === 'touch' || a.mode === 'trim')) {
      this.controllerRelease = window.setTimeout(() => {
        this.controllerRelease = 0
        if (this.armed === a) this.release()
      }, 240)
    }
  }
  move(value: number) {
    clearTimeout(this.controllerRelease)
    this.controllerRelease = 0
    this.value = value
    if (!this.active) this.begin()
    const p = this.points.at(-1)
    if (!p) return
    const f = this.writeFrame()
    if (f === undefined) {
      if (!this.waitingForRange) return
      p.value = value
    } else {
      if (f === p.frame) p.value = value
      else this.points.push({ frame: f, value, curve: 0 })
      this.last = f
    }
    this.monitor()
    this.u.notify()
  }
  release() {
    if (this.armed?.mode === 'touch' || this.armed?.mode === 'trim') this.done()
  }
  /** Draw only the time span actually written. Binary lookup bounds the
   * cost per screen column regardless of the length of a continuous pass. */
  trace(trackId: string, param: string, clipId?: string) {
    const a = this.armed
    if (
      !a ||
      !this.active ||
      this.waitingForRange ||
      a.trackId !== trackId ||
      a.target.param !== param ||
      a.clipId !== clipId
    )
      return
    const points = this.points,
      start = points[0].frame,
      end = this.last
    return (f: number, base: number) => {
      if (f < start || f > end) return
      let lo = 0,
        hi = points.length
      while (lo + 1 < hi) {
        const m = (lo + hi) >>> 1
        if (points[m].frame <= f) lo = m
        else hi = m
      }
      const left = points[lo],
        right = points[hi]
      const v = right
        ? left.value + ((right.value - left.value) * (f - left.frame)) / (right.frame - left.frame)
        : left.value
      return a.mode === 'trim' ? clamp(base + v, a.target.min, a.target.max) : v
    }
  }
  private clear() {
    clearTimeout(this.controllerRelease)
    this.controllerRelease = 0
    clearInterval(this.timer)
    this.timer = 0
    this.pendingStart = this.waitingForRange = false
    if (this.heard !== undefined) {
      this.heard = undefined
      this.u.transport.writeMonitor([])
    }
  }
  cancel() {
    this.clear()
    const changed = this.active
    const source = this.sources[0]
    if (changed && source) {
      this.value =
        this.armed?.mode === 'trim'
          ? 0
          : clamp(
              source.base.length
                ? new Envelope(source.base).at(this.u.cursor() - this.origin)
                : source.target.value,
              source.target.min,
              source.target.max,
            )
    }
    this.points = []
    this.sources = []
    if (changed) this.u.transport.update(this.u.live.plan(this.u.song), this.u.sources)
    this.u.notify()
  }
  done(position?: { frame: number; pass: number }) {
    const u = this.u,
      a = this.armed,
      bounds = this.bounds
    const pending = this.waitingForRange
    this.clear()
    if (!this.active || !a || !bounds) return
    const points = this.points,
      sources = this.sources
    this.points = []
    this.sources = []
    const { frame: at, pass } = position ?? u.transport.recordPosition()
    const wrapped = pass > this.pass
    if (pending && (pass < this.pass || (!wrapped && at < bounds.start))) {
      u.transport.update(u.live.plan(u.song), u.sources)
      u.notify()
      return
    }
    const until = bounds.end - this.origin
    const stop = wrapped ? until - 1 : pass < this.pass ? this.last : Math.max(this.last, at - this.origin)
    u.edit(this.label, (s) => {
      for (const item of sources) {
        const t = findTrack(s, item.trackId)
        if (!t) throw Error('The automation target is unavailable.')
        const changes = written(item.base, points, a.mode, item.target, stop, until)
        if (a.clipId) {
          const clip = t.clips.find((c) => c.id === a.clipId)
          if (!clip) throw Error('The clip was removed before the automation pass finished.')
          const lanes = (clip.automation ??= [])
          let l = lanes.find((v) => v.param === 'gainDb')
          if (!l) {
            l = { param: 'gainDb', points: [] }
            lanes.push(l)
          }
          l.disabled = false
          l.points = changes
        } else {
          const env = lane(t, a.target.param)
          env.disabled = false
          env.points = changes
        }
      }
    })
    u.notify()
  }
}
