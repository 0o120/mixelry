import type { CueMix, PCM, Song, Sources } from '../model'
import type { Meters } from './render'
import type { VoiceMonitor } from '../vocal/settings'
import type { Kernel } from './sample'
import type { Page, PageKey, SourceMap, StreamStats } from './pages'
import type { MixerMove } from './edits'
import type { StereoKernel } from './convolution'
import type { ScrubReading, ScrubStart } from './scrub'
import type { WriteMonitorEntry } from './write-monitor'

export const PROCESSOR = 'mixelry.engine.1'
export const CHUNK = 4096
export const MAX_INPUT_CHANNELS = 8
export const POOL = 12
export type Audition = 'a' | 'b' | 'difference'
export type CueBus = 'a' | 'b'
type IRBank = { id: string; kernel: StereoKernel }[]

export type Request =
  | {
      op: 'plan'
      song: Song
      stretchPreview?: ReadonlySet<string>
      sources: SourceMap
      remove: string[]
      kernels: Kernel[]
      revision: number
      serial: number
      impulses?: IRBank
    }
  | {
      op: 'compare'
      song: Song | null
      sources: SourceMap
      mode: Audition
      gainDb: number
      kernels: Kernel[]
      revision: number
      impulses?: IRBank
      token: number
      same: boolean
    }
  | { op: 'feeder'; port: MessagePort }
  | { op: 'warm'; vocal?: boolean }
  | { op: 'reclaim' }
  | { op: 'stabilize'; epoch: number }
  | { op: 'meterRate'; hz: 12 | 25 }
  | { op: 'observe'; token: number; id?: string }
  | { op: 'returnWindow'; token: number; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  | { op: 'mix'; moves: MixerMove[]; serial: number; cue?: CueMix | null; cueB?: CueMix | null; end?: number }
  | { op: 'write'; token: number; pass: number; entries: WriteMonitorEntry[]; song?: Song }
  | { op: 'writeValue'; token: number; value: number | number[] }
  | {
      op: 'schedule'
      frame: number
      token: number
      song: Song
      sources: SourceMap
      kernels: Kernel[]
      revision: number
      impulses?: IRBank
    }
  | { op: 'cancel' | 'accept'; token: number }
  | { op: 'continuous'; enabled: boolean }
  | { op: 'scrubStart'; id: number; gen: number; config: ScrubStart; revision: number }
  | { op: 'scrubMove'; id: number; move: number; frame: number; speed: number }
  | { op: 'scrubEnd'; id: number; frame?: number }
  | { op: 'prune'; revision: number; remove: string[]; sources: SourceMap }
  | { op: 'referenceMix'; moves: MixerMove[]; mode: Audition; gainDb: number }
  | { op: 'switch'; mode: Audition; gainDb: number }
  | { op: 'play' | 'seek'; gen: number; frame: number; continuous?: boolean; until?: number }
  | { op: 'stopAt'; token: number; frame: number }
  | { op: 'cancelStop' }
  | { op: 'stop' | 'finish'; gen: number; frame?: number }
  | {
      op: 'record'
      gen: number
      frame: number
      beats: number
      channels: number
      memory?: SharedArrayBuffer
      busId?: string
      quantized?: boolean
      preRoll?: number
    }
  | { op: 'recycle'; channels: Float32Array[] }
  | { op: 'click'; enabled: boolean }
  | { op: 'monitor'; enabled: boolean; voice?: VoiceMonitor; token?: number }
  | { op: 'panic' }
  | { op: 'note'; trackId: string; pitch: number; velocity: number; channel: number }
  | { op: 'control'; trackId: string; cc: number; value: number; channel: number }

export type Report =
  | { op: 'retired' }
  | { op: 'monitorFailed'; token: number }
  | { op: 'applied'; serial: number; ok: boolean }
  | { op: 'ready' }
  | { op: 'reference'; token: number; waiting: boolean }
  | { op: 'window'; token: number; left: Float32Array; right: Float32Array }
  | {
      op: 'clock'
      frame: number
      at: number
      gen: number
      meters: Meters
      quantum: number
      faults: number
      gaps: number
      countingIn: boolean
      free: number
      stream: StreamStats
      waiting: boolean
      inputChannels: number
      inputPeaks: Float32Array
      latency: number
      wraps: number
      epoch: number
      steady: number
      inputSteady: number
      midiOverflows: number
      scrub?: ScrubReading
    }
  | { op: 'scrubReady'; id: number; frame: number; error?: string }
  | { op: 'scrubDone'; id: number; frame: number; playing: boolean; error?: string }
  | { op: 'ended'; frame: number; gen: number }
  | { op: 'launch'; frame: number; token: number; error?: string }
  | { op: 'stopped'; frame: number; token: number; error?: string; gen?: number }
  | { op: 'armed'; gen: number; error?: string }
  | { op: 'inputLayout'; expected: number; observed: number }
  | { op: 'error'; message: string; media?: boolean }
  | { op: 'interrupted'; skipped: number; affected: boolean; delta: number; at: number; corrected?: true }
  | { op: 'chunk'; channels: Float32Array[]; length: number; offset: number; index: number }
  | { op: 'shared'; length: number; offset: number; index: number }
  | { op: 'done'; frames: number; gaps: number; frame: number; gen: number; late?: boolean }

export type Recorded = {
  start: number
  channelCount: number
  pcm: PCM
  gaps: number
  frames: number
  streamed: boolean
  interrupted?: boolean
  /** Last RAM packets pending durability at drain time. A later journal
   * flush may already include some or all of them. Deduplicate by offset. */
  uncommitted?: { offset: number; channels: Float32Array[] }[]
}

export type FeederControl =
  | { op: 'connect'; port: MessagePort }
  | {
      op: 'plan'
      song: Song
      stretchPreview?: ReadonlySet<string>
      reference: Song | null
      sources: Sources
      rate: number
      revision: number
      launch?: { song: Song; frame: number }
      scrubClips?: string[]
    }

export type Refill =
  | {
      op: 'position'
      frame: number
      token: number
      revision: number
      scrubRate?: number
      cachePressure?: boolean
      latency: number
      referenceLatency: number
      launchLatency: number
    }
  | { op: 'recycle'; page: Page }

export type FeederReport =
  | { op: 'block'; page: Page; revision: number }
  | { op: 'retain'; pages: PageKey[]; token: number; revision: number }
  | { op: 'ready'; token: number; revision: number }
  | { op: 'error'; message: string; revision: number; launch?: boolean }
