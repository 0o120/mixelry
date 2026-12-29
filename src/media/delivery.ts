import { cleanName, extent } from '../domain'
import { sha256 } from '@noble/hashes/sha2.js'
import { gameManifest, MANIFEST } from './batch/game'
import { bytesToHex } from '@noble/hashes/utils.js'
import { extraSamples, printSong } from './window'
import type { Instrument, Job, Range, Song, Sources } from '../model'
import {
  mediaTask,
  mixdownToHandle,
  mixdownToWriter,
  mixdownWithReport,
  printSources,
  saveMediaToHandle,
} from './index'
import type { MarkerRequest, MarkerResult } from './markers'
import { reportBlob } from './receipt'
export { reportBlob }
import { portion, type ExportOptions, type ExportReport } from './types'
import { seekableMember, streamMember } from './member'
import type { OutputWriter } from './encode'
import { broadcastSample, validateBroadcast, type BroadcastFields } from './broadcast'

export type Format = ExportOptions['format']
export const formats: Record<Format, string> = {
  wav: 'WAV',
  flac: 'FLAC',
  mp3: 'MP3',
  aiff: 'AIFF',
  ogg: 'Ogg · Opus',
  vorbis: 'Ogg · Vorbis',
  webm: 'WebM · Opus',
  m4a: 'M4A · AAC',
}
export const modes = {
  mix: 'Full mix',
  tracks: 'Selected tracks',
  stems: 'Track stems',
  buses: 'Master inputs',
  dry: 'Dry stems',
  markers: 'Split at markers',
}
export type Mode = keyof typeof modes
export const isStem = (mode: Mode | 'matrix') => mode === 'stems' || mode === 'dry' || mode === 'buses'
export const extension = (format: Format) => (format === 'vorbis' ? 'ogg' : format)
export const isPCM = (format: Format) => format === 'wav' || format === 'flac' || format === 'aiff'
export function rates(format: Format) {
  if (format === 'webm' || format === 'ogg') return [48000]
  if (format === 'mp3' || format === 'm4a') return [44100, 48000]
  return [44100, 48000, 88200, 96000]
}
export function bitrates(format: Format) {
  if (format === 'mp3') return [128, 160, 192, 224, 256, 320]
  if (format === 'm4a') return [128, 160, 192]
  return [128, 160, 192, 224, 256]
}

export type Settings = {
  format: Format
  bits: 16 | 24 | 32
  channels: 1 | 2
  rate: number
  bitrate: number
  quality: number
  dither: boolean
  bwf: boolean
  level: 'off' | 'peak' | 'loudness'
  normalizeDb: number
  loudnessLufs: number
  ceiling: boolean
  ceilingDb: number
  peakMode: 'gain' | 'limit'
  releaseMs: number
  inserts: boolean
  automation: boolean
  pan: boolean
  unity: boolean
  sends: boolean
  master: boolean
  clipGain: boolean
}
export const defaults: Settings = {
  format: 'wav',
  rate: 48000,
  bits: 24,
  channels: 2,
  bitrate: 192,
  quality: 6,
  dither: false,
  bwf: false,
  level: 'off',
  normalizeDb: -1,
  loudnessLufs: -14,
  ceiling: false,
  ceilingDb: -1,
  peakMode: 'gain',
  releaseMs: 120,
  inserts: true,
  automation: true,
  pan: true,
  unity: false,
  sends: true,
  master: true,
  clipGain: true,
}
export type Delivery = {
  mode: Mode
  span: 'full' | 'selection' | 'loop'
  range: Range
  ids: string[]
  name: string
  title: string
  artist: string
  cue: boolean
  tails: boolean
  album?: string
  trackNumber?: number
  artwork?: File
  bwfOrigin?: number
  broadcast?: BroadcastFields
  embedMarkers?: boolean
}
export type Print = {
  matrix?: import('./batch/state').MatrixEntry
  name: string
  start: number
  end: number
  options: ExportOptions
  frames: number
  estimate: number
}
export type Plan = {
  files: Print[]
  name: string
  zip: boolean
  bytes: number
  cue?: string
  mode: Mode | 'matrix'
  deltaFrom?: string
}
export type Printed = {
  name: string
  start: number
  end: number
  report: ExportReport
  bytes: number
  matrix?: Print['matrix']
  sha256?: string
}
export type Receipt = {
  batchVersion?: 1
  gameManifest?: string
  name: string
  mode: Plan['mode']
  deltaFrom?: string
  format: Format
  revision: string
  files: Printed[]
  elapsedMs: number
  saved: boolean
  settings: Settings
}

export function safeName(value: string) {
  let name =
    cleanName(value)
      .replace(/^[. ]+/, '')
      .trim() || 'Untitled'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) name = '_' + name
  return Array.from(name).slice(0, 90).join('')
}

function cueQuote(text: string) {
  return '"' + safeName(text).replace(/"/g, "'") + '"'
}

function chapters(song: Song, range: Range) {
  const marks = [...song.markers].sort((a, b) => a.frame - b.frame)
  const items = new Map<number, string>()
  items.set(range.start, song.name)
  for (const marker of marks) {
    if (marker.frame >= range.start && marker.frame < range.end) items.set(marker.frame, marker.name)
  }
  const starts = [...items.keys()]
  return [...items].map(([start, name], i) => ({ name, start, end: starts[i + 1] ?? range.end }))
}

/** A CUE position is in 1/75 s increments. Audio files keep sample timing. */
export function cueSheet(song: Song, file: string, range: Range, title: string, artist: string) {
  const lines = [
    artist && 'PERFORMER ' + cueQuote(artist),
    'TITLE ' + cueQuote(title || song.name),
    'FILE "' + cleanName(file) + '" WAVE',
  ].filter(Boolean)
  const pad = (n: number) => String(n).padStart(2, '0')
  let previous = -1
  for (const [i, item] of chapters(song, range).entries()) {
    if (i >= 99) throw new Error('A CUE sheet supports up to 99 tracks. Choose a shorter range.')
    const time = Math.round(((item.start - range.start) * 75) / song.rate)
    if (time <= previous)
      throw new Error('Two markers share a CUE position. Move them at least 1/75 second apart.')
    previous = time
    const position = [Math.floor(time / 4500), Math.floor(time / 75) % 60, time % 75].map(pad).join(':')
    lines.push(
      '  TRACK ' + pad(i + 1) + ' AUDIO',
      '    TITLE ' + cueQuote(item.name),
      '    INDEX 01 ' + position,
    )
  }
  return lines.join('\r\n') + '\r\n'
}

export function estimate(frames: number, config: Settings) {
  const samples = frames * config.channels
  if (isPCM(config.format)) return Math.ceil((samples * config.bits) / 8) + 4096
  const kbps = config.format === 'vorbis' ? 192 : config.bitrate
  return Math.ceil((frames / config.rate) * kbps * 125) + 4096
}

function numbered(i: number, text: string, ext: string) {
  return String(i + 1).padStart(2, '0') + ' - ' + safeName(text) + '.' + ext
}

export function feedsMaster(song: Song, t: Song['tracks'][number], sends: boolean) {
  function directInstrument(source?: Instrument): boolean {
    return (
      !!source &&
      (Object.values(source.outputs ?? {}).includes(song.master.id) ||
        !!source.layers?.some(directInstrument))
    )
  }
  return (
    !t.output ||
    t.output === song.master.id ||
    directInstrument(t.instrument) ||
    (sends && t.sends.some((path) => path.to === song.master.id))
  )
}

export function planDelivery(song: Song, task: Delivery, config: Settings, sources?: Sources): Plan {
  const { mode, ids, span } = task
  const last = extent(song)
  if (!last) throw new Error('Add an audio or instrument clip before rendering.')
  const range = span === 'full' ? { start: 0, end: last } : span === 'loop' ? song.loop : task.range
  if (range.start < 0 || range.start >= range.end)
    throw new Error('End frame must come after the start frame.')
  const selected = song.tracks.filter((t) => ids.includes(t.id))
  if (mode === 'tracks' && !selected.length) throw new Error('Select at least one track or bus.')
  if (!task.name.trim()) throw new Error('Enter a file name.')
  const ext = extension(config.format)
  const base = safeName(task.name.replace(/\.(wav|flac|aiff|mp3|ogg|webm|m4a|zip)$/i, ''))
  const name = base + '.' + ext
  const grouped = isStem(mode) || mode === 'markers'
  const normalized = !isStem(mode)
  if (config.format === 'wav' && config.bwf) {
    validateBroadcast(task.broadcast)
    broadcastSample(range.start, task.bwfOrigin ?? 0, config.rate, song.rate)
  }
  const common: ExportOptions = {
    format: config.format,
    bits: config.bits,
    channels: config.channels,
    rate: config.rate,
    bitrate: config.bitrate,
    quality: config.quality,
    dither: config.dither && config.bits < 32,
    bwf: config.format === 'wav' && config.bwf,
    bwfOrigin: config.format === 'wav' && config.bwf ? task.bwfOrigin : undefined,
    broadcast: config.format === 'wav' && config.bwf ? task.broadcast : undefined,
    embedMarkers: task.embedMarkers,
    title: task.title,
    artist: task.artist,
    tail: task.tails,
    range,
    album: config.format === 'aiff' ? undefined : task.album,
    trackNumber: config.format === 'aiff' ? undefined : task.trackNumber,
    artwork: ['mp3', 'flac', 'm4a'].includes(config.format) ? task.artwork : undefined,
    trackIds: mode === 'tracks' ? selected.map((t) => t.id) : undefined,
    normalizeDb: normalized && config.level === 'peak' ? config.normalizeDb : undefined,
    loudnessLufs: normalized && config.level === 'loudness' ? config.loudnessLufs : undefined,
    ceilingDb: normalized && config.ceiling ? config.ceilingDb : undefined,
    peakMode: config.peakMode,
    releaseMs: config.releaseMs,
    dry: mode === 'dry',
    master: config.master && !isStem(mode),
    inserts: config.inserts,
    automation: config.automation,
    pan: config.pan,
    unity: config.unity,
    sends: config.sends,
    clipGain: config.clipGain,
  }
  const tail = task.tails ? extraSamples(printSong(song, common), config.rate, range.end, sources) : 0
  const files: Print[] = []
  const add = (filename: string, options: ExportOptions, segment = range) => {
    const { start, end } = segment
    const frames =
      Math.round((end * config.rate) / song.rate) -
      Math.round((start * config.rate) / song.rate) +
      (options.tail ? tail : 0)
    if (!frames) throw new Error('An interval is shorter than one output sample.')
    const bytes = estimate(frames, config) + (options.artwork?.size ?? 0)
    if (config.format === 'aiff' && bytes >= 2 ** 32)
      throw new Error('AIFF exceeds 4 GiB. Choose WAV or a shorter range.')
    files.push({
      name: filename,
      start,
      end,
      options: { ...options, range: segment },
      frames,
      estimate: bytes,
    })
  }
  if (isStem(mode)) {
    const outputs = song.tracks.filter((t) =>
      mode === 'buses'
        ? feedsMaster(song, t, config.sends)
        : t.kind !== 'bus' && (t.kind !== 'return' || (mode === 'stems' && config.sends)),
    )
    if (!outputs.length) throw new Error('No source tracks found for stems.')
    for (const [i, t] of outputs.entries()) {
      add(numbered(i, t.name, ext), {
        ...common,
        ...(mode === 'buses' ? { masterInput: t.id } : { tap: t.id }),
        title: t.name,
        trackNumber: config.format === 'aiff' ? undefined : i + 1,
      })
    }
  } else if (mode === 'markers') {
    const parts = chapters(song, range)
    if (parts.length < 2) throw new Error('Add a marker inside this range to split the mix.')
    for (const [i, part] of parts.entries()) {
      add(
        numbered(i, part.name, ext),
        {
          ...common,
          title: part.name,
          continuousRange: range,
          trackNumber: config.format === 'aiff' ? undefined : i + 1,
          tail: task.tails && i === parts.length - 1,
        },
        part,
      )
    }
  } else add(name, common)
  const cue =
    !grouped && config.format === 'wav' && task.cue
      ? cueSheet(song, name, range, task.title, task.artist)
      : undefined
  const zip = grouped || !!cue
  const suffix = mode === 'markers' ? ' - sections' : isStem(mode) ? ' - stems' : ''
  return {
    mode,
    name: zip ? base + suffix + '.zip' : name,
    files,
    zip,
    cue,
    bytes: files.reduce((s, f) => s + f.estimate, 0),
  }
}

const DOWNLOAD_GUARD = 1536 * 1024 * 1024
export function requiresPicker(plan: Plan) {
  return plan.bytes > DOWNLOAD_GUARD
}

/** Resolve the initial project and revision once, even for sequential stems. */
export async function deliver(
  plan: Plan,
  song: Song,
  sources: Sources,
  revision: string,
  settings: Settings,
  job: Job,
  handle?: FileSystemFileHandle,
) {
  job.signal?.throwIfAborted()
  // All archive entries belong to one frozen revision, including later
  // stems rendered after a destination starts applying backpressure.
  if (plan.zip) {
    song = structuredClone(song)
    plan = structuredClone(plan)
    sources = printSources(song, sources)
  }
  settings = { ...settings }
  const start = performance.now()
  const receipt: Receipt = {
    name: plan.name,
    mode: plan.mode,
    format: settings.format,
    revision,
    files: [],
    elapsedMs: 0,
    saved: !!handle,
    settings,
  }
  if (!handle && requiresPicker(plan))
    throw new Error('This download may exceed browser memory. Use Save as or choose a shorter range.')
  if (plan.mode === 'matrix') {
    receipt.batchVersion = 1
    receipt.deltaFrom = plan.deltaFrom
    const hashes = await mediaTask<string[]>(
      { op: 'batchInputs', song, files: plan.files },
      { signal: job.signal },
    )
    for (const [i, file] of plan.files.entries()) {
      if (!file.matrix || !hashes[i] || (file.matrix.inputs && file.matrix.inputs !== hashes[i]))
        throw Error('This revision changed during review. Check the export queue again.')
      file.matrix.inputs = hashes[i]
    }
  }
  if (
    plan.mode === 'markers' &&
    settings.level === 'off' &&
    !settings.ceiling &&
    ['wav', 'aiff'].includes(settings.format)
  ) {
    const request: MarkerRequest = { op: 'markers', song, sources, plan, receipt }
    return handle
      ? saveMediaToHandle<MarkerResult>(handle, (port) => ({ ...request, port }), job)
      : mediaTask<MarkerResult>(request, job)
  }
  let blob: Blob | undefined
  if (!plan.zip) {
    const file = plan.files[0]
    let report: ExportReport
    if (handle) report = await mixdownToHandle(song, sources, file.options, handle, job)
    else {
      const mix = await mixdownWithReport(song, sources, file.options, job)
      report = mix.report
      blob = mix.blob
    }
    receipt.files.push({
      name: file.name,
      start: file.start,
      end: file.end,
      report,
      bytes: blob?.size ?? (await handle!.getFile()).size,
    })
  } else {
    const { ZipWriter, BlobReader, TextReader } = await import('@zip.js/zip.js/lib/zip-core-native.js')
    job.signal?.throwIfAborted()
    const destination = await handle?.createWritable()
    const parts: Blob[] = []
    let archived = 0
    let aborting: Promise<void> | undefined
    const abort = () => {
      if (destination) aborting ??= destination.abort().catch(() => {})
    }
    job.signal?.addEventListener('abort', abort, { once: true })
    try {
      job.signal?.throwIfAborted()
      const output = new WritableStream<Uint8Array<ArrayBuffer>>({
        async write(chunk) {
          job.signal?.throwIfAborted()
          archived += chunk.length
          if (destination) await destination.write(chunk)
          else {
            if (archived > DOWNLOAD_GUARD)
              throw new Error('ZIP exceeds the download budget. Use Save as or choose a shorter range.')
            parts.push(new Blob([chunk]))
          }
        },
      })
      const zip = new ZipWriter(output, { level: 0, useWebWorkers: false, bufferedWrite: false })
      const { signal, progress } = job
      const append = async (file: Print, part: Job) => {
        const produce = (write: OutputWriter, stage: Job) =>
          mixdownToWriter(song, sources, file.options, write, stage)
        if (['wav', 'aiff', 'vorbis'].includes(file.options.format)) {
          const hash = file.matrix ? sha256.create() : undefined
          const streamed = await streamMember(
            (write, stage) =>
              produce(async (data, position) => {
                hash?.update(data)
                await write(data, position)
              }, stage),
            async (readable, signal) => {
              await zip.add(file.name, readable, { signal, uncompressedSize: file.estimate })
            },
            part,
          )
          return { ...streamed, sha256: hash && bytesToHex(hash.digest()) }
        }
        let digest: string | undefined
        const store = async (blob: Blob, stage: Job) => {
          // Seekable encoders patch headers. Hash only after their final write.
          if (file.matrix) {
            digest = await mediaTask<string>({ op: 'batchHash', file: blob }, portion(stage, 0, 0.45))
            stage = portion(stage, 0.45, 1)
          }
          await zip.add(file.name, new BlobReader(blob), {
            signal: stage.signal,
            onprogress: (read, total) => {
              if (total) stage.progress?.(read / total)
            },
          })
        }
        if (destination) {
          const saved = await seekableMember(produce, store, part, file.estimate)
          if (saved) return { ...saved, sha256: digest }
        }
        if (file.estimate > DOWNLOAD_GUARD)
          throw new Error(
            'This format needs more temporary space for a ZIP entry. Choose WAV or AIFF, or export tracks separately.',
          )
        const mix = await mixdownWithReport(song, sources, file.options, portion(part, 0, 0.9))
        await store(mix.blob, portion(part, 0.9, 1))
        return { report: mix.report, bytes: mix.blob.size, sha256: digest }
      }
      for (const [i, file] of plan.files.entries()) {
        signal?.throwIfAborted()
        const result = await append(
          file,
          portion(job, (0.98 * i) / plan.files.length, (0.98 * (i + 1)) / plan.files.length),
        )
        if (file.matrix && (file.frames !== result.report.frames || !result.sha256))
          throw Error('The file length or digest could not be confirmed for ' + file.name + '.')
        receipt.files.push({
          name: file.name,
          start: file.start,
          end: file.end,
          report: result.report,
          bytes: result.bytes,
          matrix: file.matrix,
          sha256: result.sha256,
        })
        progress?.((0.98 * (i + 1)) / plan.files.length)
      }
      if (plan.cue) await zip.add(plan.name.slice(0, -4) + '.cue', new TextReader(plan.cue), { signal })
      if (plan.mode === 'matrix') {
        const manifest = gameManifest(receipt)
        if (manifest) {
          receipt.gameManifest = await mediaTask<string>({ op: 'batchHash', file: manifest }, { signal })
          await zip.add(MANIFEST, new BlobReader(manifest), { signal })
        }
      }
      receipt.elapsedMs = Math.round(performance.now() - start)
      await zip.add('Render report.json', new BlobReader(reportBlob(receipt)), { signal })
      await zip.close()
      signal?.throwIfAborted()
      if (destination) await destination.close()
      else blob = new Blob(parts, { type: 'application/zip' })
      progress?.(1)
    } catch (error) {
      abort()
      await aborting
      throw job.signal?.reason ?? error
    } finally {
      job.signal?.removeEventListener('abort', abort)
    }
  }
  receipt.elapsedMs = Math.round(performance.now() - start)
  return { receipt, blob }
}
