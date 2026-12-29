import { baseName, newProject, songTemplate } from '../domain'
import { decode } from '../media'
import type { Asset, Job, MediaFile } from '../model'
import { StagedAudio, decodedBytes } from '../pcm-budget'
import { checkJSON, checkProjectShape, checkRevision } from '../storage/validate'
import { Package } from './archive'
import { readArrangement } from './arrangement'
import { readChannels } from './channels'
import { readTiming } from './timing'
import { ExchangeReport, type ExchangeIncoming, LIMIT, MiB, requireValid, step } from './types'
import { auditProperties, attr, label, one, unexpected, xmlTree } from './xml'

function metadata(raw: string | undefined) {
  if (!raw) return {}
  const { root } = xmlTree(raw, 'MetaData')
  for (const field of root.children) requireValid(!field.childElementCount, 'Unexpected nested metadata.')
  return {
    root,
    title: one(root, 'Title')?.textContent?.trim(),
    notes: one(root, 'Comment')?.textContent?.trim(),
  }
}

/** All project state, including source references, is staged and checked before
 * it is exposed to either Open as new project or the selective merge flow. */
export async function readDawproject(file: Blob, job: Job = {}): Promise<ExchangeIncoming> {
  const zip = await Package.open(file, job)
  try {
    const raw = await zip.text('project.xml', LIMIT.xml, step(job, 0, 0.045))
    const info = metadata(
      zip.has('metadata.xml')
        ? await zip.text('metadata.xml', LIMIT.manifest, step(job, 0.045, 0.05))
        : undefined,
    )
    const { root, ids } = xmlTree(raw, 'Project')
    requireValid(attr(root, 'version') === '1.0', 'Only DAWproject version 1.0 is supported.')
    const application = one(root, 'Application', true)!
    requireValid(
      attr(application, 'name') && attr(application, 'version'),
      'Missing DAWproject application identity.',
    )
    const arrangement = one(root, 'Arrangement', true)!
    const title =
      info.title || label(arrangement, file instanceof File ? baseName(file.name) : 'Imported DAWproject')
    requireValid(title.length <= 4096, 'The project title is too long.')
    const report = new ExchangeReport('Import', title)
    auditProperties(root, report)
    const song = songTemplate(title)
    if (info.notes) song.notes = info.notes
    unexpected(info.root, ['Title', 'Comment'], report, 'Metadata')
    unexpected(root, ['Application', 'Transport', 'Structure', 'Arrangement'], report, 'Project')
    unexpected(one(root, 'Transport'), ['Tempo', 'TimeSignature'], report, 'Transport')
    unexpected(
      arrangement,
      ['Lanes', 'Markers', 'TempoAutomation', 'TimeSignatureAutomation'],
      report,
      'Arrangement',
    )
    const map = readTiming(song, root, arrangement, report)
    const registry = readChannels(song, one(root, 'Structure', true)!, report)
    let visits = 0,
      events = 0,
      clips = 0
    const media = readArrangement(
      {
        map,
        registry,
        report,
        visit(n) {
          requireValid((visits += n) <= LIMIT.visits, 'Too many nested or linked timelines.')
        },
        events(n) {
          requireValid((events += n) <= LIMIT.events, 'Too many DAWproject events.')
        },
        clip() {
          requireValid(++clips <= LIMIT.clips, 'Too many DAWproject clips.')
        },
      },
      song,
      arrangement,
      ids,
    )
    const unused = zip.fileCount - media.size - 1 - Number(zip.has('metadata.xml'))
    if (unused > 0)
      report.warn(
        'Package',
        unused === 1
          ? 'One unreferenced file or device state was ignored.'
          : unused + ' unreferenced files or device states were ignored.',
      )
    const project = newProject(song)
    const staged = new StagedAudio(project, song)
    const assigned = new Map<string, Asset>()
    const blobs = new Map<string, Blob>()
    let index = 0
    for (const [path, expected] of media) {
      job.signal?.throwIfAborted()
      const begin = 0.05 + (0.93 * index) / media.size
      const unit = 0.93 / media.size
      const original = await zip.read(path, LIMIT.entry, step(job, begin, begin + unit * 0.33))
      const decoded = await decode(
        original,
        path.split('/').at(-1)!,
        step(job, begin + unit * 0.33, begin + unit),
      )
      const { asset } = decoded
      requireValid(
        asset.channels === expected.channels && asset.rate === expected.rate && !asset.metadata?.pictureKind,
        'Embedded audio layout differs from its declaration in “' + path + '”.',
      )
      requireValid(
        Math.abs(asset.frames - expected.duration * asset.rate) <= Math.max(1, asset.rate * 0.001),
        'Embedded audio duration differs from its declaration in “' + path + '”.',
      )
      assigned.set(path, asset)
      if (!blobs.has(asset.id)) {
        project.assets[asset.id] = asset
        blobs.set(asset.id, original)
        staged.push(decoded)
        requireValid(
          staged.files.reduce((sum, f) => sum + decodedBytes(f), 0) <= 384 * MiB,
          'Decoded media exceeds the staging limit. Use PCM WAV files or a smaller session.',
        )
        report.bytes += original.size
      }
      index++
    }
    for (const track of song.tracks)
      for (const clip of track.clips) {
        if (clip.kind !== 'audio') continue
        const asset = assigned.get(clip.assetId)
        requireValid(asset && clip.offset < asset.frames, 'An audio clip starts beyond its embedded file.')
        clip.assetId = asset.id
      }
    job.signal?.throwIfAborted()
    checkJSON(project)
    checkProjectShape(project)
    checkRevision(project.revisions[0], project.assets)
    const prepared = new Map<string, MediaFile>(staged.finish().map((f) => [f.asset.id, f]))
    job.progress?.(1)
    job.signal?.throwIfAborted()
    return { project, blobs, prepared, notices: report.notices, report }
  } finally {
    await zip.close()
  }
}
