import { audioClip, baseName, extent, head, id, newTrack, songTemplate } from '../domain'
import { decode, measureMix, mixdownWithReport, printAssetIds } from '../media'
import { portion, type ExportReport } from '../media/types'
import { FALLBACK_LIMIT } from '../media/cache'
import { StagedAudio } from '../pcm-budget'
import { processorIssues } from '../processors'
import { RATE, type Job, type MediaFile, type Sources } from '../model'
import { decodeAsset, part } from '../session'
import type { Studio } from '../studio'
import { loadProject, unpackProject, type ProjectFiles } from '../storage'
import { printLink } from './sequence'
import type { Master } from './state'

export type Proposed = { item: Master; file: MediaFile; report: ExportReport; notice?: string }

const options = { format: 'wav', rate: RATE, bits: 32, channels: 2, tail: true, embedMarkers: false } as const
function master(file: MediaFile, title: string, artist: string, report: ExportReport): Master {
  return {
    id: id(),
    assetId: file.asset.id,
    title: title.slice(0, 160),
    artist: artist.slice(0, 160),
    spacing: 0,
    gainDb: 0,
    ...(Number.isFinite(report.lufs) ? { loudness: report.lufs } : {}),
    ...(Number.isFinite(report.truePeakDb) ? { truePeak: report.truePeakDb } : {}),
  }
}

export async function readMaster(file: File, artist: string, job: Job): Promise<Proposed> {
  const audio = await decode(file, file.name, portion(job, 0, 0.6))
  const asset = audio.asset
  if (asset.channels > 2 || asset.channels < 1) throw Error('Choose a mono or stereo print for this release.')
  const song = songTemplate('Master'),
    track = newTrack('audio', 'Print')
  track.clips = [audioClip(asset)]
  song.tracks = [track]
  const report = await measureMix(song, { [asset.id]: audio.pcm }, options, portion(job, 0.6, 1))
  const title = asset.metadata?.title || baseName(asset.name)
  return { item: master(audio, title, asset.metadata?.artist || artist, report), report, file: audio }
}

async function decodePrintInputs(source: ProjectFiles, job: Job) {
  const { project, blobs } = source
  const song = head(project).song
  const ids = [...printAssetIds(song)]
  const stage = new StagedAudio(project, song)
  for (const [i, key] of ids.entries()) {
    job.signal?.throwIfAborted()
    const blob = blobs.get(key),
      asset = project.assets[key]
    if (!blob || !asset || asset.incomplete)
      throw Error('A source recording is missing or incomplete. Resolve it before mastering.')
    stage.push(await decodeAsset(asset, blob, part(job, i, ids.length)))
  }
  return Object.fromEntries(stage.finish().map((f) => [f.asset.id, f.pcm])) as Sources
}
export type Input =
  { kind: 'session'; revision: string } | { kind: 'recent'; project: string } | { kind: 'file'; file: File }
export async function prepareMaster(
  u: Studio,
  input: Input,
  artist: string,
  job: Job,
  expectedProject?: string,
): Promise<Proposed> {
  const captured = u.project
  let source: ProjectFiles | undefined
  if (input.kind === 'recent') source = await loadProject(input.project)
  if (input.kind === 'file') source = await unpackProject(input.file, portion(job, 0, 0.18))
  job.signal?.throwIfAborted()
  const project = source?.project ?? captured
  if (expectedProject && expectedProject !== project.id)
    throw Error('This file belongs to a different project. The approved master has been kept.')
  const revision =
    input.kind === 'session' ? project.revisions.find((r) => r.id === input.revision) : head(project)
  if (!revision)
    throw Error('This mix revision is unavailable. Keep the approved print or select another source.')
  const song = revision.song
  const length = extent(song)
  if (!length) throw Error('This version has no material to print. Choose an audio file or another mix.')
  if (length * 8 + 4096 > FALLBACK_LIMIT)
    throw Error('Render this long mix to disk first, then add the WAV to the release.')
  if (processorIssues(song).some((e) => e.active && e.status !== 'upgrade'))
    throw Error('This mix uses unavailable processing. Resolve the devices or bring in an approved WAV.')
  if ([...printAssetIds(song)].some((key) => !project.assets[key] || project.assets[key].incomplete))
    throw Error('Check missing and incomplete recordings in the source mix before printing.')
  const pcm = source ? await decodePrintInputs(source, portion(job, 0.18, 0.45)) : u.sources
  job.signal?.throwIfAborted()
  const { blob, report } = await mixdownWithReport(song, pcm, options, portion(job, source ? 0.45 : 0, 0.86))
  job.signal?.throwIfAborted()
  const file = await decode(blob, song.name.slice(0, 145) + ' master.wav', portion(job, 0.86, 1))
  if (file.asset.frames !== report.frames || file.asset.channels !== 2 || file.asset.rate !== RATE)
    throw Error('The approved print length or channel count changed during encoding.')
  const item = {
    ...master(file, song.name, artist, report),
    link: printLink(project, revision, input.kind),
  }
  return {
    item,
    file,
    report,
    notice: song.tracks.some((t) => t.solo) ? 'This print includes the source solo settings.' : undefined,
  }
}
