import type { Asset, Job, MediaFile, Song, Sources } from '../model'
import type { Incoming } from '../transfer/stage'

export const MiB = 1024 ** 2
export const LIMIT = {
  archive: 2 * 1024 ** 3 - 1,
  entry: 1024 ** 3,
  xml: 8 * MiB,
  manifest: 512 * 1024,
  directory: 8 * MiB,
  members: 2048,
  media: 512,
  tracks: 512,
  clips: 30000,
  events: 165000,
  visits: 400000,
  depth: 32,
  nodes: 230000,
  warnings: 4096,
  frames: 1e12,
} as const
export type ExchangeSource = {
  song: Song
  assets: Record<string, Asset>
  blobs: Map<string, Blob>
  sources: Sources
}
export type ExchangeIncoming = Incoming & { prepared: Map<string, MediaFile>; report: ExchangeReport }
export type ExchangeResult = { blob: Blob; name: string; report: ExchangeReport }
export function requireValid(value: unknown, message: string): asserts value {
  if (!value) throw Error(message)
}
export function step(job: Job, from: number, to: number): Job {
  return {
    signal: job.signal,
    progress: (n) => job.progress?.(from + (to - from) * Math.min(1, Math.max(0, n))),
  }
}

type Loss = { scope: string; reason: string; count: number }
export class ExchangeReport {
  readonly losses: Loss[] = []
  private seen = new Map<string, Loss>()
  tracks = 0
  audioClips = 0
  midiClips = 0
  notes = 0
  controllers = 0
  bytes = 0
  rounded = 0
  maxRounding = 0
  constructor(
    readonly direction: 'Import' | 'Export',
    readonly name: string,
  ) {}
  warn(scope: string, reason: string) {
    const key = scope + '\0' + reason
    const entry = this.seen.get(key)
    if (entry) {
      entry.count++
      return
    }
    requireValid(
      this.losses.length < LIMIT.warnings,
      'Too many distinct unsupported features. Export a smaller arrangement.',
    )
    const loss = { scope, reason, count: 1 }
    this.seen.set(key, loss)
    this.losses.push(loss)
  }
  frame(value: number) {
    requireValid(
      Number.isFinite(value) && Math.abs(value) <= LIMIT.frames,
      'Time is outside the project range.',
    )
    const n = Math.round(value)
    const error = Math.abs(n - value)
    if (error > 1e-6) {
      this.rounded++
      this.maxRounding = Math.max(this.maxRounding, error)
    }
    return n
  }
  get notices() {
    return this.losses.map(
      (item) =>
        item.scope + ' · ' + item.reason + (item.count > 1 ? ' (' + item.count + ' occurrences)' : ''),
    )
  }
  get summary() {
    const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
    return [
      count(this.tracks, 'track'),
      count(this.audioClips, 'audio clip'),
      count(this.midiClips, 'MIDI clip'),
      count(this.notes, 'note'),
      count(this.controllers, 'controller event'),
    ].join(' · ')
  }
  get timing() {
    return this.rounded
      ? this.rounded +
          (this.rounded === 1
            ? ' time value rounded. Largest change '
            : ' time values rounded. Largest change ') +
          this.maxRounding.toFixed(6) +
          ' sample.'
      : 'No fractional frame rounding detected.'
  }
  text() {
    return [
      'DAWproject 1.0 · ' + this.direction + ' · ' + this.name,
      this.summary,
      this.timing,
      '',
      ...(this.notices.length ? this.notices : ['No known losses in the supported subset.']),
      '',
      'Verify the result in the destination workstation. mixelry never loads plug-in code or state from this archive.',
      '',
    ].join('\n')
  }
}
