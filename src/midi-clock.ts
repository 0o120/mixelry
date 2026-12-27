import { PPQ } from './model'
import type { TempoMap } from './engine/time'

export const PULSE = PPQ / 24
const SIXTEENTH = PPQ / 4

export type ClockCommand =
  | { kind: 'start' | 'continue' | 'stop' | 'position'; tick: number }
  | { kind: 'pulse'; tick: number; launch: boolean }
export interface ClockMeasurement {
  state: 'waiting' | 'acquiring' | 'steady' | 'unstable' | 'lost'
  pulses: number
  bpm?: number
  jitter?: number
}
const median = (a: number[]) => {
  a.sort((x, y) => x - y)
  const i = a.length >> 1
  return a.length & 1 ? a[i] : (a[i - 1] + a[i]) / 2
}

/** Standard realtime messages and Song Position Pointer only. Pulse timing
 * uses browser event timestamps independently of transport and input channel.
 * No sample data, polling timer or engine mutation is involved. */
export class IncomingClock {
  private stamps: number[] = []
  private next = 0
  private armed = false
  running = false
  get position() {
    return this.next * PULSE
  }
  get last() {
    return this.stamps.at(-1)
  }
  reset() {
    this.stamps = []
    this.resetTransport()
  }
  resetTransport() {
    this.running = this.armed = false
    this.next = 0
  }
  message(bytes: ArrayLike<number>, stamp: number): ClockCommand | undefined {
    const code = bytes[0]
    if (!Number.isFinite(stamp) || stamp < 0) return
    if (code === 0xf2 && bytes.length === 3 && !this.running) {
      const lo = bytes[1],
        hi = bytes[2]
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi < 0 || lo > 127 || hi > 127) return
      this.next = (lo + 128 * hi) * 6
      return { kind: 'position', tick: this.position }
    }
    if (bytes.length !== 1) return
    if (code === 0xfa || code === 0xfb) {
      if (code === 0xfa) this.next = 0
      this.running = this.armed = true
      return { kind: code === 0xfa ? 'start' : 'continue', tick: this.position }
    }
    if (code === 0xfc) {
      this.running = this.armed = false
      return { kind: 'stop', tick: this.position }
    }
    if (code !== 0xf8) return
    const prev = this.last
    if (prev !== undefined) {
      if (stamp < prev) return
      // A pause invalidates phase estimates. Do not estimate a tempo across it.
      if (stamp - prev > 280) this.stamps = []
    }
    this.stamps.push(stamp)
    if (this.stamps.length > 73) this.stamps.shift()
    const tick = this.position,
      launch = this.armed
    if (this.running) this.next++
    this.armed = false
    return { kind: 'pulse', tick, launch }
  }
  measure(now: number): ClockMeasurement {
    const s = this.stamps,
      pulses = s.length
    if (!pulses) return { state: 'waiting', pulses }
    if (now - s[pulses - 1] > 600) return { state: 'lost', pulses }
    if (pulses < 25) return { state: 'acquiring', pulses }
    // Use whole-beat spans to reject occasional scheduling outliers. A fit
    // of arrival phases bounds cumulative drift as well as short jitter.
    const spans: number[] = []
    for (let i = 24; i < pulses; i++) spans.push((s[i] - s[i - 24]) / 24)
    const period = median(spans)
    if (period <= 0 || !Number.isFinite(period)) return { state: 'unstable', pulses }
    const bpm = 2500 / period
    const zero = median(s.map((v, i) => v - i * period))
    const residuals = s.map((v, i) => Math.abs(v - zero - i * period)).sort((a, b) => a - b)
    const jitter = residuals[Math.ceil(0.95 * pulses) - 1]
    const badTempo = bpm < 19.99 || bpm > 400.01
    const irregular = jitter > Math.min(4, period * 0.24) || residuals[pulses - 1] > period * 0.75
    if (badTempo || irregular) return { state: 'unstable', pulses, bpm, jitter }
    return { state: 'steady', pulses, bpm: Math.max(20, Math.min(400, bpm)), jitter }
  }
}

/** SPP encodes six clock pulses per unit, low byte first. Never wrap positions
 * above the 14-bit limit back to an apparently valid project location. */
export function transportMessages(tick: number): number[][] | undefined {
  const step = Math.floor(Math.max(0, tick) / SIXTEENTH)
  if (!Number.isSafeInteger(step) || step > 0x3fff) return
  return step === 0 ? [[0xfa]] : [[0xf2, step & 127, step >> 7], [0xfb]]
}

/** Resolve a half-open *frame* range against a tempo map. Inverting a rounded
 * frame near a tick can be just above the tick, so verify the adjacent pulse. */
export function firstClockTick(map: Pick<TempoMap, 'frameToTick' | 'tickToFrame'>, frame: number) {
  let p = Math.max(0, Math.floor(map.frameToTick(frame) / PULSE))
  if (p > 0 && map.tickToFrame((p - 1) * PULSE) >= frame) p--
  if (map.tickToFrame(p * PULSE) < frame) p++
  return p * PULSE
}
