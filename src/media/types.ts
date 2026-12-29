import type { Job, MediaFile, PCM, Range, Song, Sources } from '../model'
import type { PcmLayout } from './pcm'
import type { VerifiedMediaId } from '../storage'
import type { IndexedFlac } from './flac'
import type { Movie, MovieRequest, MovieReport, VideoProbe, VideoChoice } from './video/jobs'
import type { BankSummary, Pack, PackRequest } from './packs/types'
import type { MarkerRequest, MarkerResult } from './markers'

/** Runtime only. Rebuild from the immutable asset when opening a project. */
export type StreamSource = {
  id: string
  frames: number
  channels: number
  blockSize: number
  blob: Blob
  layout: PcmLayout | IndexedFlac
  /** Native frames per [min, max] pair in each PCM.channels preview plane. */
  previewStride: number
  /** Optional disposable cache. Originals always live in MediaFile.blob. */
  backing?: 'opfs' | 'blob'
}

export type ExportOptions = {
  format: 'wav' | 'flac' | 'mp3' | 'aiff' | 'ogg' | 'webm' | 'm4a' | 'vorbis'
  rate?: number
  bits?: 16 | 24 | 32
  channels?: 1 | 2
  /** Kilobits per second, for lossy encoders only. */
  bitrate?: number
  /** Vorbis VBR quality between -1 and 10. */
  quality?: number
  /** Half-open arrangement range at the project rate. */
  range?: Range
  /** Complete marker delivery, used to keep lookahead and TPDF continuous. */
  continuousRange?: Range
  tail?: boolean
  dither?: boolean
  normalizeDb?: number
  loudnessLufs?: number
  /** Fixed program gain by default, or a stereo-linked lookahead limiter. */
  ceilingDb?: number
  peakMode?: 'gain' | 'limit'
  releaseMs?: number
  /** Print selected tracks through the graph. */
  trackIds?: string[]
  /** Capture a single post-fader track or bus without changing routing or solo. */
  tap?: string
  /** An individual strip's audible contribution to the master summing point. */
  masterInput?: string
  dry?: boolean
  master?: boolean
  inserts?: boolean
  automation?: boolean
  pan?: boolean
  unity?: boolean
  sends?: boolean
  clipGain?: boolean
  bwf?: boolean
  /** Project origin relative to midnight in 48 kHz project frames. */
  bwfOrigin?: number
  broadcast?: import('./broadcast').BroadcastFields
  embedMarkers?: boolean
  /** Optional WAVE sampler loop in file-local output frames, end exclusive. */
  sampleLoop?: Range
  title?: string
  artist?: string
  album?: string
  trackNumber?: number
  artwork?: Blob
  /** Optional engine PCM cache budget for low-memory offline jobs. */
  cacheBytes?: number
}
export type ExportReport = {
  frames: number
  rate: number
  channels: number
  peakDb: number
  truePeakDb: number
  rmsDb: number
  lufs: number
  clipped: number
  gainDb: number
  momentaryLufs: number
  shortTermLufs: number
  maxMomentaryLufs: number
  maxShortTermLufs: number
  rangeLu: number
  correlation: number
  limiter?: { reductionDb: number; safetyTrimDb: number; delayFrames: number }
  stream?: { maxCacheBytes: number; evictions: number; missingFrames: number }
}
export type Mixdown = { blob: Blob; report: ExportReport }
export type CodecState = { format: ExportOptions['format']; ok: boolean; error?: string }
export type CodecProfile = Pick<
  ExportOptions,
  'format' | 'rate' | 'channels' | 'bits' | 'quality' | 'bitrate'
>
export type DecodeResult = {
  pcm: PCM
  codec: string
  bits?: number
  metadata?: Record<string, string>
}
export type Request =
  | import('../portable-print/types').PrintRequest
  | { op: 'batchInputs'; song: Song; files: import('./delivery').Print[] }
  | { op: 'batchVerify'; files: File[] }
  | { op: 'batchHash'; file: Blob }
  | MarkerRequest
  | PackRequest
  | { op: 'videoCapabilities'; config?: VideoProbe }
  | MovieRequest
  | { op: 'capabilities'; config?: CodecProfile }
  | { op: 'decode'; file: Blob; name: string; temporary?: boolean; verifiedId?: VerifiedMediaId }
  | { op: 'recording'; pcm: PCM; name: string }
  | { op: 'mixdown'; song: Song; sources: Sources; options: ExportOptions }
  | { op: 'measure'; song: Song; sources: Sources; options: ExportOptions }
  | { op: 'write'; song: Song; sources: Sources; options: ExportOptions; port: MessagePort }
export type Result =
  | import('../portable-print/types').Rendered
  | import('./batch/compare').Reference
  | string[]
  | string
  | Mixdown
  | MediaFile
  | ExportReport
  | CodecState[]
  | Movie
  | MovieReport
  | VideoChoice[]
  | BankSummary
  | Pack
  | Blob
  | MarkerResult
export type WriteChunk = { position: number; bytes: Uint8Array<ArrayBuffer> }
export type WorkerMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'error'; name: string; message: string }
  | { type: 'result'; value: Result }

export function portion(job: Job, start: number, end: number): Job {
  return {
    signal: job.signal,
    progress: (fraction) => job.progress?.(start + (end - start) * Math.max(0, Math.min(1, fraction))),
  }
}
