import { PackageWriter } from '../dawproject/archive'
import { cleanName, head, newProject } from '../domain'
import { decode, mixdownWithReport } from '../media'
import { inspectPcm } from '../media/pcm'
import { RATE, type Job, type MediaFile, type Sources } from '../model'
import { StagedAudio, decodedBytes } from '../pcm-budget'
import { check, LIMIT, MiB, phase } from './common'
import { assemble, mismatch } from './placement'
import type { AafIncoming, AafReply, AafRequest, AafSequence, LocalAudio } from './types'

export type { AafIncoming, AafSequence, LocalAudio } from './types'
export { matchAudio, mismatch, placementReport } from './placement'

function worker<T extends AafSequence | LocalAudio[]>(request: AafRequest, job: Job): Promise<T> {
  return new Promise((resolve, reject) => {
    job.signal?.throwIfAborted()
    const thread = new Worker(new URL('./read-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry AAF inspection',
    })
    function close() {
      job.signal?.removeEventListener('abort', cancel)
      thread.terminate()
    }
    function fail(error: unknown) {
      close()
      reject(error)
    }
    function cancel() {
      fail(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    job.signal?.addEventListener('abort', cancel, { once: true })
    thread.onerror = (e) => {
      e.preventDefault()
      fail(Error('The local AAF worker could not complete the request.'))
    }
    thread.onmessageerror = () => fail(Error('Invalid AAF worker response.'))
    thread.onmessage = ({ data }: MessageEvent<AafReply>) => {
      if ('progress' in data) {
        job.progress?.(data.progress)
        return
      }
      if ('error' in data) {
        fail(Error(data.error))
        return
      }
      close()
      resolve(data.result as T)
    }
    try {
      thread.postMessage(request)
    } catch (error) {
      fail(error)
    }
  })
}
export function inspectAaf(input: Blob, job: Job = {}) {
  return worker<AafSequence>({ op: 'inspect', input }, job)
}
export function scanLinks(files: File[], job: Job = {}) {
  return worker<LocalAudio[]>({ op: 'links', files }, job)
}

export async function stageAaf(
  sequence: AafSequence,
  links: ReadonlyMap<string, LocalAudio>,
  job: Job = {},
  atClock = false,
) {
  const scratch = newProject()
  const staged = new StagedAudio(scratch, head(scratch).song)
  const associations = new Map<string, string>()
  const done = new Set<string>()
  let bytes = 0
  for (const [i, source] of sequence.media.entries()) {
    job.signal?.throwIfAborted()
    const supplied = source.embedded ? undefined : links.get(source.key)
    const original = source.embedded ?? supplied?.file
    check(original, 'Choose the original for ' + source.name + '.')
    if (supplied && done.has(supplied.id)) {
      associations.set(source.key, supplied.id)
      continue
    }
    check(
      (bytes += original.size) <= LIMIT.total,
      'Embedded and linked audio exceeds the 2 GiB staging limit.',
    )
    const layout = await inspectPcm(original)
    const reason = mismatch(source, { ...layout, bits: Number(layout.metadata.validBits) || layout.bits })
    check(!reason, 'Incorrect original for ' + source.name + ' · ' + reason + '.')
    const suffix = layout.codec.startsWith('AI') ? '.aiff' : '.wav'
    const title = source.name.match(/\.(?:wave?|wav|bwav|bwf|aiff?|aifc)$/i)
      ? source.name
      : source.name + suffix
    const decoded = await decode(
      original,
      title,
      phase(job, i / sequence.media.length, (i + 1) / sequence.media.length),
    )
    check(
      !supplied || decoded.asset.id === supplied.id,
      'A linked recording changed. Choose the local file again.',
    )
    associations.set(source.key, decoded.asset.id)
    if (!done.has(decoded.asset.id)) {
      done.add(decoded.asset.id)
      staged.push(decoded)
      check(
        staged.files.reduce((sum, f) => sum + decodedBytes(f), 0) <= 384 * MiB,
        'Decoded AAF audio exceeds the staging budget.',
      )
    }
  }
  const files = new Map(staged.finish().map((f) => [f.asset.id, f]))
  const verified = new Map<string, MediaFile>()
  for (const [key, id] of associations) verified.set(key, files.get(id)!)
  job.signal?.throwIfAborted()
  const result = assemble(sequence, verified, atClock)
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return result
}

/** A track-by-track fallback with a shared sample-zero and BWF timestamp.
 * Placing the edit at its source clock never adds hours of silence here. */
export async function alignedArchive(incoming: AafIncoming, job: Job = {}) {
  const { sequence, shift } = incoming
  const source = head(incoming.project).song
  const song = {
    ...source,
    markers: [],
    tracks: source.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => ({ ...c, start: c.start - shift })),
    })),
  }
  let frames = 0
  for (const track of song.tracks)
    for (const clip of track.clips) frames = Math.max(frames, clip.start + clip.length)
  check(
    frames > 0 && frames * 8 + 1024 < 1024 * MiB && (frames * 8 + 1024) * song.tracks.length < LIMIT.total,
    'This sequence exceeds the fallback ZIP limit. Open it and use Export stems in smaller groups.',
  )
  const sources: Sources = Object.fromEntries([...incoming.prepared].map(([id, file]) => [id, file.pcm]))
  const zip = new PackageWriter(job)
  const origin = Math.max(0, (sequence.clock?.origin ?? 0) - sequence.lead)
  for (const [i, track] of song.tracks.entries()) {
    job.signal?.throwIfAborted()
    const fraction = 1 / song.tracks.length,
      begin = i * fraction
    const result = await mixdownWithReport(
      song,
      sources,
      {
        format: 'wav',
        bits: 32,
        rate: RATE,
        channels: 2,
        bwf: !!sequence.clock,
        bwfOrigin: origin,
        tap: track.id,
        range: { start: 0, end: frames },
      },
      phase(job, begin, begin + 0.92 * fraction),
    )
    check(result.report.frames === frames, 'The fallback print changed duration.')
    const name = cleanName(track.name).replace(/[?#%]/g, '_')
    await zip.add(
      String(i + 1).padStart(3, '0') + ' ' + name + '.wav',
      result.blob,
      phase(job, begin + 0.92 * fraction, begin + 0.99 * fraction),
    )
  }
  const report =
    incoming.report +
    '\nEach 48 kHz Float32 stereo print starts at sequence sample zero. Subtract ' +
    shift +
    ' samples from the listed project positions for these WAVs.\n'
  await zip.add('Placement report.txt', new Blob([report]), { signal: job.signal })
  const result = await zip.finish()
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return result
}
