import { stereoClip } from '../channels'
import { cleanName, newTrack, songTemplate } from '../domain'
import { mixdownWithReport } from '../media'
import { waveHeader } from '../media/pcm'
import { readWindow } from '../media/stream'
import { windowFor } from '../media/window'
import { PPQ, RATE, type Job } from '../model'
import { writeMidi } from '../smf'
import { PackageWriter } from './archive'
import { type ExchangeResult, type ExchangeSource, LIMIT, MiB, requireValid, step } from './types'
import { planExport, type Attached, type ExportPlan } from './write'

export { readDawproject } from './read'
export { planExport } from './write'
export type { ExchangeIncoming, ExchangeResult, ExchangeSource, ExchangeReport } from './types'

/** Create a region print when a source transform has no portable equivalent.
 * Preserve clip-local effects in isolation, without printing channel faders twice. */
async function material(data: ExchangeSource, item: Attached, job: Job) {
  if (item.blob) return item.blob
  const { source, print } = item
  if (print) {
    const original = songTemplate()
    original.tempo = data.song.tempo
    original.meters = data.song.meters
    const track = newTrack('audio', print.name)
    track.clips.push({ ...print, muted: false, picture: undefined, take: undefined })
    original.tracks.push(track)
    const render = await mixdownWithReport(
      original,
      data.sources,
      {
        format: 'wav',
        rate: RATE,
        bits: 32,
        channels: stereoClip(print, source.channels) ? 2 : 1,
        range: { start: print.start, end: print.start + print.length },
      },
      job,
    )
    requireValid(render.report.frames === print.length, 'A region print changed duration.')
    return render.blob
  }
  const pcm = data.sources[source.id]
  const { rate, channels, frames } = source
  const header = waveHeader({ rate, channels, frames, bits: 32 })
  const parts: Blob[] = [new Blob([header])]
  const count = Math.floor(MiB / (channels * 4))
  for (let i = 0; i < frames; i += count) {
    job.signal?.throwIfAborted()
    const end = Math.min(frames, i + count)
    const planes = pcm.stream
      ? await readWindow(pcm.stream, i, end)
      : pcm.channels.map((ch) => ch.subarray(i, end))
    requireValid(
      planes.length === channels && planes.every((p) => p.length === end - i),
      'Missing original media samples.',
    )
    const bytes = new ArrayBuffer((end - i) * channels * 4)
    const view = new DataView(bytes)
    let pos = 0
    for (let n = 0; n < end - i; n++)
      for (let channel = 0; channel < channels; channel++) {
        const sample = planes[channel][n]
        requireValid(Number.isFinite(sample), 'Invalid sample in source audio.')
        view.setFloat32(pos, sample, true)
        pos += 4
      }
    parts.push(new Blob([bytes]))
    job.progress?.(end / frames)
  }
  return new Blob(parts, { type: 'audio/wav' })
}

async function editable(data: ExchangeSource, plan: ExportPlan, job: Job) {
  const zip = new PackageWriter(job)
  const { media } = plan
  await zip.add('project.xml', plan.document, step(job, 0, 0.02))
  await zip.add('metadata.xml', plan.metadata, step(job, 0.02, 0.03))
  for (const [i, item] of media.entries()) {
    job.signal?.throwIfAborted()
    const unit = 0.96 / media.length
    const begin = 0.03 + i * unit
    const audio = await material(data, item, step(job, begin, begin + unit * 0.7))
    requireValid(audio.size === item.size, 'A DAWproject audio file changed size during export.')
    await zip.add(item.path, audio, step(job, begin + unit * 0.7, begin + unit))
  }
  const result = await zip.finish()
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return result
}

function stems({ song }: ExchangeSource) {
  return song.tracks.filter((t) => t.kind === 'return' || t.kind === 'bus' || t.clips.length || t.midiInput)
}
const leaf = (name: string) => cleanName(name).replace(/[?#%]/g, '_')
const settings = { format: 'wav', bits: 32, rate: RATE, channels: 2, tail: true } as const

export function fallbackSize(data: ExchangeSource, plan: ExportPlan) {
  const count = stems(data).length + 1
  const duration = windowFor(data.song, settings, data.sources)
  const wavBytes = duration.frames * 8 + 56
  const total = wavBytes * count + plan.report.bytes + plan.document.size + plan.metadata.size
  return { count, total, wavBytes }
}

/** A separate delivery ZIP helps a recipient whose DAW ignores devices.
 * All stems are aligned from zero and retain the current mute and solo states. */
export async function exportDawproject(
  data: ExchangeSource,
  options: { fallbacks?: boolean } = {},
  job: Job = {},
): Promise<ExchangeResult> {
  job.signal?.throwIfAborted()
  const plan = planExport(data)
  const { report } = plan
  const name = cleanName(data.song.name)
  if (!options.fallbacks) {
    return { blob: await editable(data, plan, job), name: name + '.dawproject', report }
  }
  const { count, total, wavBytes } = fallbackSize(data, plan)
  requireValid(
    total < LIMIT.archive && wavBytes <= LIMIT.entry,
    'The WAV backup exceeds the transfer limits. Export only the editable project and use Export stems separately.',
  )
  const selected = stems(data)
  const zip = new PackageWriter(job)
  const project = await editable(data, plan, step(job, 0, 0.18))
  await zip.add(leaf(name) + '.dawproject', project, step(job, 0.18, 0.22))
  if (report.midiClips) {
    job.signal?.throwIfAborted()
    await zip.add('Arrangement.mid', writeMidi(data.song, 1, PPQ), step(job, 0.22, 0.24))
  }
  let frames: number | undefined
  for (let i = 0; i < count; i++) {
    job.signal?.throwIfAborted()
    const track = selected[i - 1]
    const start = 0.24 + (i * 0.74) / count
    const end = 0.24 + ((i + 1) * 0.74) / count
    const render = await mixdownWithReport(
      data.song,
      data.sources,
      { ...settings, tap: track?.id },
      step(job, start, start + (end - start) * 0.9),
    )
    frames ??= render.report.frames
    requireValid(render.report.frames === frames, 'An aligned print changed duration.')
    const member = track
      ? 'Tracks/' + String(i).padStart(3, '0') + ' ' + leaf(track.name) + '.wav'
      : 'Mix.wav'
    await zip.add(member, render.blob, step(job, start + (end - start) * 0.9, end))
  }
  const note =
    'All stereo Float32 WAV files begin at frame zero and use 48 kHz. Tracks are post-fader, including channel processing and return tracks. Current mutes and solos are retained. Mix.wav includes master processing. Do not enable a reference mix together with its stems.\n'
  await zip.add('Exchange report.txt', new Blob([report.text(), '\n', note]), step(job, 0.98, 0.99))
  const blob = await zip.finish()
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return { blob, name: name + ' exchange.zip', report }
}
