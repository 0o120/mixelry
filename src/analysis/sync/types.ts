import type { Range } from '../../model'

export type Anchor = { at: number; lag: number }
export type Probe = Anchor & {
  score: number
  runnerUp: number
  residual: number
  accepted: boolean
  localSlope?: number
  reason?: string
}
export type Alignment = {
  probes: Probe[]
  offset: number
  slope: number
  polarity: number
  score: number
  match: boolean
  reason: string
  gainDb: number
  nullDb: number
  anchors?: Anchor[]
  checks?: Probe[]
  coverage?: Range
  peakError?: number
  rmsError?: number
  rawNullDb?: number
  inspectedFrames?: number
  channel?: number
  samples?: { at: number; left: Float32Array; right: Float32Array }[]
}

export function median(values: number[]) {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5
}
