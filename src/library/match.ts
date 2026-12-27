import { TempoMap } from '../engine/time'
import { PPQ, RATE, type Asset, type Song, type Entry } from '../model'

export type Matching = { tempo: boolean; key: boolean }
export type MatchPlan = {
  sourceFrames: number
  frames: number
  at: number
  root: number
  bpm: number
  shifted: boolean
  followsTempo: boolean
  options: { length: number; semitones: number; anchors: { frame: number; source: number }[] }
}

/** Compute destination key and tempo at the insertion point. One output
 * frame conversion per anchor keeps mixed-rate imports and ramps aligned. */
export function matchPlan(
  song: Song,
  asset: Asset,
  entry: Entry | undefined,
  at: number,
  settings: Matching,
  preview = false,
): MatchPlan {
  if (!Number.isSafeInteger(at) || at < 0) throw new Error('Choose a valid position in the arrangement.')
  const map = new TempoMap(song.tempo)
  const tick = map.frameToTick(at)
  const signature = song.keys?.findLast((k) => k.tick <= tick + 1e-8)
  const root = signature ? (signature.fifths * 7 + (signature.minor ? 9 : 0) + 120) % 12 : 0
  const semitones = settings.key && entry?.key !== undefined ? ((root - entry.key + 18) % 12) - 6 : 0
  const sourceBpm = settings.tempo ? entry?.bpm : undefined
  const bpm = map.bpmAt(tick)
  const rate = asset.rate
  const perTick = sourceBpm ? (rate * 60) / (sourceBpm * PPQ) : 0
  let sourceFrames = asset.frames
  if (preview) {
    const limit = perTick ? Math.floor((map.frameToTick(at + RATE * 12) - tick) * perTick) : rate * 12
    sourceFrames = Math.min(sourceFrames, rate * 12, Math.max(1, limit))
  }
  const endTick = perTick ? tick + sourceFrames / perTick : tick
  const frames = Math.max(
    1,
    perTick ? map.tickToFrame(endTick) - at : Math.round((sourceFrames * RATE) / rate),
  )
  const length = perTick ? Math.max(1, Math.round((frames * rate) / RATE)) : sourceFrames
  const anchors: { frame: number; source: number }[] = []
  if (perTick) {
    const insert = (x: number) => {
      const frame = Math.round(((map.exactFrame(x) - at) * rate) / RATE)
      if (frame <= 0 || frame >= length || frame === (anchors.at(-1)?.frame ?? 0)) return
      const source = (x - tick) * perTick
      if (source <= 0 || source >= sourceFrames) return
      if (anchors.length >= 8192) throw new Error('Choose a shorter sound or simplify the tempo map.')
      anchors.push({ frame, source })
    }
    const refine = (a: number, b: number, depth = 0) => {
      if (depth > 16) return
      const start = map.exactFrame(a),
        end = map.exactFrame(b)
      const center = (a + b) / 2
      const span = ((end - start) * rate) / RATE
      const offset = (Math.abs(map.exactFrame(center) - (start + end) / 2) * rate) / RATE
      if (offset < 0.5 || span < 256) return
      refine(a, center, depth + 1)
      insert(center)
      refine(center, b, depth + 1)
    }
    let prior = tick
    for (const point of song.tempo) {
      if (point.tick <= tick || point.tick >= endTick) continue
      refine(prior, point.tick)
      insert(point.tick)
      prior = point.tick
    }
    refine(prior, endTick)
  }
  let from = 0,
    to = 0
  for (const point of [...anchors, { frame: length, source: sourceFrames }]) {
    const ratio = (point.source - from) / (point.frame - to)
    if (!Number.isFinite(ratio) || ratio < 1 / 16 || ratio > 16)
      throw new Error('Matching exceeds 1/16× to 16× speed. Check the source BPM or insert the original.')
    from = point.source
    to = point.frame
  }
  if (length === sourceFrames && anchors.every((p) => Math.abs(p.frame - p.source) <= 0.5000001))
    anchors.length = 0
  return {
    at,
    root,
    bpm,
    sourceFrames,
    frames,
    followsTempo: !!sourceBpm,
    shifted: semitones !== 0 || length !== sourceFrames || anchors.length > 0,
    options: { length, semitones, anchors },
  }
}
