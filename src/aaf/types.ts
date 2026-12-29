import type { AudioClip, MediaFile, Point } from '../model'
import type { Incoming } from '../transfer/stage'

export type AafMedia = {
  key: string
  name: string
  hint?: string
  rate?: number
  channels?: number
  bits?: number
  frames?: number
  embedded?: Blob
}
export type AafRegion = {
  source: string
  start: number
  length: number
  offsetSeconds: number
  channel?: number
  gainDb: number
  gainPoints?: Point[]
  fadeRange?: AudioClip['fadeRange']
  fadeIn: number
  fadeOut: number
  power?: boolean
}
export type AafTrack = { name: string; slot: number; rate: number; pan?: -1 | 1; regions: AafRegion[] }
export type AafClock = {
  start: number
  fps: number
  rate: number
  drop: boolean
  label: string
  origin: number
}
export type AafIssue = { track: string; frame: number; reason: string }
export type AafSequence = {
  name: string
  tracks: AafTrack[]
  media: AafMedia[]
  clock?: AafClock
  lead: number
  issues: AafIssue[]
}
export type AafIncoming = Incoming & {
  prepared: Map<string, MediaFile>
  report: string
  sequence: AafSequence
  shift: number
}
export type LocalAudio = {
  file: File
  id: string
  rate: number
  frames: number
  channels: number
  bits: number
}
export type AafRequest = { op: 'inspect'; input: Blob } | { op: 'links'; files: File[] }
export type AafReply = { progress: number } | { error: string } | { result: AafSequence | LocalAudio[] }
