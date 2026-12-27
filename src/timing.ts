import { RATE, type Tempo, type Meter, type Song } from './model'
import { retime } from './domain'
import { MeterMap, TempoMap } from './engine/time'

export function putAtTick<T extends { tick: number }>(nodes: T[], node: T) {
  const i = nodes.findIndex((v) => v.tick >= node.tick)
  if (i < 0) nodes.push(node)
  else nodes.splice(i, nodes[i].tick === node.tick ? 1 : 0, node)
}
export function setTempo(song: Song, t: Tempo) {
  putAtTick(song.tempo, t)
  retime(song)
}
export function setMeter(song: Song, m: Meter) {
  putAtTick(song.meters, m)
}
export const signatures = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯']
export const minorKeys = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯']
export const rateChoices = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60]
export const fpsActual = (fps: number) =>
  fps === 23.976 ? 24000 / 1001 : fps === 29.97 ? 30000 / 1001 : fps === 59.94 ? 60000 / 1001 : fps
export function smpte(frame: number, fps = 30) {
  const base = Math.round(fps),
    pictures = Math.floor((frame * fpsActual(fps)) / RATE)
  const s = Math.floor(pictures / base)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, pictures % base]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
export function parsePosition(
  value: string,
  unit: 'clock' | 'bars' | 'smpte' | 'frames',
  map: TempoMap,
  meter: MeterMap,
  fps = 30,
) {
  const bad = () => {
    throw Error(
      'Enter ' +
        {
          clock: 'minutes:seconds.milliseconds',
          bars: 'bar.beat.tick',
          smpte: 'hours:minutes:seconds:frames',
          frames: 'a whole sample frame',
        }[unit] +
        '.',
    )
  }
  if (unit === 'frames') {
    const raw = value.replaceAll(',', '').trim()
    if (!/^\d+$/.test(raw) || Number(raw) > 1e12) bad()
    return Number(raw)
  }
  if (unit === 'bars') {
    const m = value.trim().split(/[.|]/).map(Number)
    if (!m[0] || m.length > 3 || m.some((v) => !Number.isInteger(v) || v < 0) || m[1] === 0) bad()
    const f = map.tickToFrame(meter.tickAt(m[0], m[1], m[2]))
    if (f > 1e12) bad()
    return f
  }
  const parts = value.trim().split(':').map(Number)
  if (parts.some((v) => !Number.isFinite(v) || v < 0)) bad()
  if (unit === 'smpte') {
    if (
      parts.length !== 4 ||
      parts.some((v) => !Number.isInteger(v)) ||
      parts[1] >= 60 ||
      parts[2] >= 60 ||
      parts[3] >= Math.round(fps)
    )
      bad()
    return Math.ceil(
      (((parts[0] * 3600 + parts[1] * 60 + parts[2]) * Math.round(fps) + parts[3]) * RATE) / fpsActual(fps),
    )
  }
  if (parts.length > 3 || !value.trim()) bad()
  let seconds = 0
  for (const n of parts) seconds = seconds * 60 + n
  if (seconds * RATE > 1e12) bad()
  return Math.round(seconds * RATE)
}
export class TapTempo {
  private times: number[] = []
  tap(now: number) {
    if (this.times.length && now - this.times.at(-1)! > 3000) this.times = []
    this.times.push(now)
    this.times = this.times.slice(-9)
    if (this.times.length < 2) return
    const intervals = this.times
      .slice(1)
      .map((v, i) => v - this.times[i])
      .sort((a, b) => a - b)
    const middle = intervals[intervals.length >> 1]
    const kept = intervals.filter((v) => v >= middle * 0.7 && v <= middle * 1.3)
    const tempo = (60000 * kept.length) / kept.reduce((a, b) => a + b, 0)
    if (tempo >= 20 && tempo <= 400) return Math.round(tempo * 100) / 100
  }
}
