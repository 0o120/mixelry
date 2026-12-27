import { TempoMap } from './engine/time'
import { PPQ, RATE, type Song, type Tempo } from './model'
import { clamp, retime } from './domain'

export function tempoNodeBounds(tempo: Tempo[], index: number) {
  if (index <= 0) return { min: 0, max: 0 }
  const t = tempo[index].tick,
    prev = tempo[index - 1].tick,
    next = tempo[index + 1]?.tick ?? 1e12
  return { min: prev + Math.min(1, (t - prev) / 2), max: next - Math.min(1, (next - t) / 2) }
}
/** Drag targets are frames. The previous ramp can depend on the new
 * endpoint BPM, so its duration must be inverted with the new slope. */
export function tickForHandle(
  tempo: Tempo[],
  index: number,
  desired: number,
  bpm: number,
  map = new TempoMap(tempo),
) {
  if (!index) return 0
  const before = tempo[index - 1]
  const gap = desired - map.exactFrame(before.tick)
  const delta = before.ramp ? (before.endBpm ?? bpm) - before.bpm : 0
  const period = ((RATE * 60) / PPQ) * (delta ? Math.log1p(delta / before.bpm) / delta : 1 / before.bpm)
  return before.tick + gap / period
}
export function moveTempo(s: Song, i: number, tick: number, bpm: number) {
  const limits = tempoNodeBounds(s.tempo, i)
  const node = s.tempo[i]
  node.tick = clamp(tick, limits.min, limits.max)
  node.bpm = clamp(bpm, 1, 1000)
  retime(s)
}
export function visibleTempo(nodes: Tempo[], map: TempoMap, frame: number) {
  const t = map.frameToTick(frame)
  let a = 0,
    b = nodes.length
  while (b - a > 1) {
    const mid = (a + b) >>> 1
    if (nodes[mid].tick <= t) a = mid
    else b = mid
  }
  return a
}
