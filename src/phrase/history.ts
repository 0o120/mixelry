import type { InputMessage } from '../controller'
import { RATE, type Range } from '../model'

export const inputs = ['device', 'typing', 'touch'] as const
export type Input = (typeof inputs)[number]
export type Clock = {
  at: number
  playing: boolean
  frame: number
  pass: number
  loop?: Range
}
type Segment = {
  playing: boolean
  loop?: Range
  firstPass: number
  origin: number
  clock: number
  last: number
  stamp: number
  end?: number
  attacks: number
  truncated: boolean
}
export type Hit = {
  track: string
  source: Input
  message: InputMessage
  frame: number
  stamp: number
  voice?: number
}
type Entry = Hit & { segment: Segment }
export type Passage = {
  playing: boolean
  loop?: Range
  origin: number
  end: number
  truncated: boolean
  events: Hit[]
}

export const HISTORY_MS = 5 * 60 * 1000
export const HISTORY_EVENTS = 32_768
const attack = (m: InputMessage) => m.kind === 'note' && m.velocity > 0
const elapsed = (ms: number) => Math.round((ms * RATE) / 1000)
const sameLoop = (a?: Range, b?: Range) => a?.start === b?.start && a?.end === b?.end
function project(s: Segment, clock: Clock) {
  if (!s.playing) return s.origin + elapsed(clock.at - s.clock)
  if (!clock.playing || !sameLoop(s.loop, clock.loop)) return s.last
  return clock.frame + (clock.pass - s.firstPass) * (s.loop ? s.loop.end - s.loop.start : 0)
}

/** The ring owns only copied MIDI scalars, an instrument track key and a
 * timing segment. It deliberately has no project, device or audio reference. */
export class PhraseHistory {
  private rows: Array<Entry | undefined> = []
  private first = 0
  private count = 0
  private attacks = 0
  private active?: Segment
  private serial = 0
  private held = new Map<string, number[]>()
  private pending = 0
  constructor(
    private capacity = HISTORY_EVENTS,
    private lifetime = HISTORY_MS,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isFinite(lifetime) || lifetime <= 0)
      throw Error('Invalid phrase history limits.')
  }
  get available() {
    return this.attacks > 0
  }
  get size() {
    return this.count
  }
  get expires() {
    return this.count ? this.rows[this.first]!.stamp + this.lifetime : undefined
  }
  clear() {
    this.rows = []
    this.first = this.count = this.attacks = 0
    this.active = undefined
    this.held.clear()
    this.pending = 0
  }
  private drop() {
    const row = this.rows[this.first]!
    if (attack(row.message)) {
      this.attacks--
      row.segment.attacks--
    }
    row.segment.truncated = true
    this.rows[this.first] = undefined
    this.first = (this.first + 1) % this.capacity
    this.count--
  }
  expire(now: number) {
    while (this.count && this.rows[this.first]!.stamp <= now - this.lifetime) this.drop()
    if (!this.count && this.active) this.clear()
  }
  boundary(clock: Clock) {
    const s = this.active
    if (!s) return
    s.end = Math.max(s.last, project(s, clock))
    this.active = undefined
    this.held.clear()
    this.pending = 0
  }
  add(track: string, source: Input, m: InputMessage, clock: Clock) {
    this.expire(clock.at)
    let s = this.active
    if (s) {
      const f = project(s, clock)
      const drift = f - s.last - elapsed(clock.at - s.stamp)
      // Explicit seek and stop callbacks normally split the history.
      // Also detect a clock jump after a suspended tab or remote transport.
      if (
        s.playing !== clock.playing ||
        !sameLoop(s.loop, clock.loop) ||
        (!clock.playing && clock.frame !== s.origin) ||
        (clock.playing && Math.abs(drift) > RATE * 0.35)
      ) {
        s.end = s.last
        s = undefined
      }
    }
    if (!s) {
      this.held.clear()
      this.pending = 0
      this.active = undefined
      if (m.kind === 'note' && !m.velocity) return
      this.active = s = {
        origin: clock.frame,
        clock: clock.at,
        playing: clock.playing,
        firstPass: clock.pass,
        loop: clock.loop && { start: clock.loop.start, end: clock.loop.end },
        last: clock.frame,
        stamp: clock.at,
        attacks: 0,
        truncated: false,
      }
    }
    const frame = Math.max(s.last, project(s, clock))
    s.last = frame
    s.stamp = Math.max(s.stamp, clock.at)
    let voice: number | undefined
    if (m.kind === 'note') {
      const id = source + ':' + m.channel + ':' + m.pitch + ':' + track
      const queue = this.held.get(id)
      if (m.velocity) {
        // Preserve the owner of each release through overlapping equal
        // pitches, including when the oldest attack falls out of the ring.
        if (this.pending >= 4096 || (queue?.length ?? 0) >= 128) {
          s.truncated = true
          this.boundary(clock)
          return
        }
        voice = ++this.serial
        if (queue) queue.push(voice)
        else this.held.set(id, [voice])
        this.pending++
      } else {
        if (!queue?.length) return
        voice = queue.shift()
        this.pending--
        if (!queue.length) this.held.delete(id)
      }
    } else if ((m.cc === 120 || m.cc === 123) && this.pending) {
      for (const origin of inputs)
        for (let pitch = 0; pitch < 128; pitch++) {
          const id = origin + ':' + m.channel + ':' + pitch + ':' + track
          const queue = this.held.get(id)
          if (queue) {
            this.pending -= queue.length
            this.held.delete(id)
          }
        }
    }
    if (this.count === this.capacity) this.drop()
    const message: InputMessage =
      m.kind === 'note'
        ? {
            kind: 'note',
            channel: m.channel,
            pitch: m.pitch,
            velocity: m.velocity,
            ...(m.releaseVelocity !== undefined ? { releaseVelocity: m.releaseVelocity } : {}),
          }
        : { kind: 'control', channel: m.channel, cc: m.cc, value: m.value }
    if (attack(message)) {
      this.attacks++
      s.attacks++
    }
    this.rows[(this.first + this.count) % this.capacity] = {
      track,
      source,
      message,
      frame,
      stamp: s.stamp,
      segment: s,
      voice,
    }
    this.count++
  }
  /** Freeze a view at a requested moment. The caller chooses if or when
   * to turn it into project events. A later release cannot alter this view. */
  snapshot(clock: Clock): Passage | undefined {
    this.expire(clock.at)
    let current: Segment | undefined
    const events: Hit[] = []
    for (let i = this.count - 1; i >= 0; i--) {
      const row = this.rows[(this.first + i) % this.capacity]!
      if (!current) {
        if (!row.segment.attacks) continue
        current = row.segment
      }
      if (row.segment !== current) break
      const { track, source, message, frame, stamp, voice } = row
      events.push({ track, source, message, frame, stamp, voice })
    }
    if (!current) return
    return {
      events: events.reverse(),
      playing: current.playing,
      loop: current.loop,
      origin: current.origin,
      end: current.end ?? Math.max(current.last, project(current, clock)),
      truncated: current.truncated,
    }
  }
}
