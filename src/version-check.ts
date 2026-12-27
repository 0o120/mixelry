import { audioClip, extent, id, newTrack, songTemplate } from './domain'
import { mixdownWithReport, type ExportReport } from './media'
import { RATE, type Job, type PCM, type Range, type Song, type Sources } from './model'
import { comparisonWindows, type CheckSummary } from './version-signal'
import type { Answer, Input, Result } from './version-check.worker'

export type VersionCheck = {
  a: Song
  b: Song
  sources: Sources
  range: Range
  bStart: number
  reportA: ExportReport
  reportB: ExportReport
  comparison: CheckSummary
  difference: Blob
}

function analyze(input: Input, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const worker = new Worker(new URL('./version-check.worker.ts', import.meta.url), {
    type: 'module',
    name: 'mixelry version comparison',
  })
  return new Promise<Result>((resolve, reject) => {
    const close = () => {
      worker.terminate()
      signal?.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      close()
      reject(signal?.reason ?? Error('Comparison cancelled.'))
    }
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      close()
      if ('error' in data) reject(Error(data.error))
      else resolve(data)
    }
    worker.onerror = (e) => {
      e.preventDefault()
      close()
      reject(Error(e.message || 'Could not load the comparison worker.'))
    }
    worker.onmessageerror = () => {
      close()
      reject(Error('Could not receive the comparison.'))
    }
    try {
      worker.postMessage(input)
    } catch (error) {
      close()
      reject(error)
    }
  })
}
function player(name: string, source: PCM, range: Range, sources: Sources) {
  const song = songTemplate(name)
  const t = newTrack('audio', name)
  const key = 'preview-' + id()
  sources[key] = source
  const clip = audioClip(
    {
      id: key,
      name,
      codec: 'float',
      rate: RATE,
      channels: 2,
      frames: source.channels[0].length,
      size: source.channels[0].length * 8,
    },
    range.start,
  )
  t.clips = [clip]
  song.tracks = [t]
  return song
}

export async function checkVersions(
  a: Song,
  b: Song,
  sources: Sources,
  range: Range,
  byBeat: boolean,
  trim: number | 'match',
  job: Job = {},
): Promise<VersionCheck> {
  const window = comparisonWindows(a, b, range, byBeat)
  // Keep source pressure bounded by using the same media queue serially.
  // A later selection still receives the prior histories and the complete
  // timeline lookahead instead of a release at the selection boundary.
  const print = (song: Song, r: Range, index: number) =>
    mixdownWithReport(
      song,
      sources,
      {
        format: 'wav',
        rate: RATE,
        bits: 32,
        channels: 2,
        range: r,
        tail: false,
        dither: false,
        embedMarkers: false,
        continuousRange: { start: 0, end: Math.max(r.end, extent(song)) },
      },
      { signal: job.signal, progress: (n) => job.progress?.((index + n) * 0.45) },
    )
  const first = await print(a, window.a, 0)
  job.signal?.throwIfAborted()
  const second = await print(b, window.b, 1)
  const gain = trim === 'match' ? first.report.lufs - second.report.lufs : trim
  if (!Number.isFinite(gain))
    throw Error(
      'Both sections must have measurable loudness. Turn off matching for silence or short intervals.',
    )
  if (gain > 24 || gain < -48)
    throw Error('The measured level difference exceeds the trim range. Use manual B trim.')
  job.progress?.(0.92)
  const result = await analyze({ a: first.blob, b: second.blob, gainDb: gain }, job.signal)
  if (result.summary.frames !== range.end - range.start)
    throw Error('The render length disagrees with the requested section.')
  job.progress?.(1)
  const temp: Sources = {}
  return {
    a: player('Current print', result.a, window.a, temp),
    b: player('Saved print', result.b, window.a, temp),
    sources: temp,
    range: window.a,
    bStart: window.b.start,
    reportA: first.report,
    reportB: second.report,
    comparison: result.summary,
    difference: result.difference,
  }
}
