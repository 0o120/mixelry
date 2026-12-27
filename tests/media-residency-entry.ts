/** Browser-only measurement entry. No project, audio device or persistent storage. */
import { audioClip, newTrack, songTemplate } from '../src/domain'
import type { MediaFile } from '../src/model'
import { decode, mixdownWithReport, recording } from '../src/media'
import { Preview } from '../src/media/preview'
import { planResidency, RESIDENCY_BUDGET, restoreResident } from '../src/media/residency'
import { BLOCK_FRAMES, readBlock, RESIDENT_BYTES } from '../src/media/stream'

// Each generated stereo take is only 37 frames below the single-source limit.
const frames = RESIDENT_BYTES / 8 - 37
const library = new Map<string, MediaFile>()
const ids: string[] = []

export async function addTake() {
  const number = ids.length + 1
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let n = 0; n < frames; n += BLOCK_FRAMES) {
    left[n] = number / 16
    right[n] = -number / 32
  }
  left[frames - 1] = -number / 16
  right[frames - 1] = number / 32
  const start = performance.now()
  const file = await recording({ rate: 48000, channels: [left, right] }, 'Edit.wav')
  const prepared = performance.now()
  if (file.pcm.stream || !file.paging || !left.length || !right.length)
    throw Error('Unexpected initial state.')
  if (library.has(file.asset.id)) throw Error('Expected independent source digests.')
  ids.push(file.asset.id)
  library.set(file.asset.id, file)
  const preferred = new Set([ids[0], file.asset.id])
  const plan = planResidency(library.values(), { preferred })
  for (const replacement of plan.changes) library.set(replacement.asset.id, replacement)
  const applied = performance.now()
  if (plan.overBytes || plan.afterBytes > RESIDENCY_BUDGET) throw Error('PCM budget exceeded.')
  for (const id of preferred) if (library.get(id)!.pcm.stream) throw Error('Preferred take was displaced.')
  const after = planResidency(library.values())
  if (after.beforeBytes !== plan.afterBytes || after.changes.length) throw Error('Unstable plan.')
  return {
    number,
    frames,
    originalBytes: file.blob.size,
    beforeBytes: plan.beforeBytes,
    afterBytes: plan.afterBytes,
    withoutPagingBytes: number * frames * 8,
    previewBytes: file.paging.peaks.reduce((n, p) => n + p.byteLength, 0),
    paged: [...library.values()].filter((f) => f.pcm.stream).length,
    recordingMs: prepared - start,
    planningMs: applied - prepared,
  }
}

export async function checkHistory() {
  const readMs: number[] = []
  for (let i = 1; i < ids.length - 1; i++) {
    const file = library.get(ids[i])!
    const { stream } = file.pcm
    if (!stream || stream.blob !== file.blob) throw Error('Missing original-backed pages.')
    const number = i + 1
    for (const block of [0, 33, Math.floor((frames - 1) / BLOCK_FRAMES)]) {
      const start = performance.now()
      const [left, right] = await readBlock(stream, block)
      readMs.push(performance.now() - start)
      if (left[0] !== number / 16 || right[0] !== -number / 32) throw Error('Wrong page samples.')
      if (left.length < BLOCK_FRAMES && (left.at(-1) !== -number / 16 || right.at(-1) !== number / 32))
        throw Error('Wrong final page samples.')
    }
  }
  const file = library.get(ids[1])!
  const song = songTemplate()
  const track = newTrack('audio', 'Historical take')
  track.clips.push(audioClip(file.asset))
  song.tracks.push(track)
  const output = await mixdownWithReport(
    song,
    { [file.asset.id]: file.pcm },
    {
      format: 'wav',
      bits: 32,
      range: { start: frames - 257, end: frames },
    },
  )
  const reopened = await decode(output.blob, 'Tail.wav')
  if (
    output.report.frames !== 257 ||
    output.report.stream?.missingFrames !== 0 ||
    reopened.pcm.channels[0].at(-1) !== -0.125 ||
    reopened.pcm.channels[1].at(-1) !== 0.0625
  )
    throw Error('Historical export did not reproduce its exact final samples.')
  const start = performance.now()
  const resident = await restoreResident(file)
  if (
    resident.pcm.stream ||
    resident.pcm.channels[0].length !== frames ||
    resident.pcm.channels[1].at(-1) !== 0.0625
  )
    throw Error('Failed to rematerialize a historical take.')
  return {
    readMs,
    restoreMs: performance.now() - start,
    exportedFrames: output.report.frames,
    missingFrames: output.report.stream.missingFrames,
  }
}

/** Measure just the extra min/max pass on an existing take, outside the
 * combined recording timings. In the studio this pass runs in the worker. */
export function previewCost() {
  const source = library.get(ids[0])!
  const times: number[] = []
  for (let n = 0; n < 5; n++) {
    const start = performance.now()
    const preview = new Preview(2, frames)
    preview.add(source.pcm.channels, frames)
    const generated = preview.finish()
    times.push(performance.now() - start)
    for (let c = 0; c < 2; c++) {
      const reference = source.paging!.peaks[c]
      if (reference.length !== generated[c].length || !generated[c].every((v, i) => v === reference[i]))
        throw Error('Preview extrema changed.')
    }
  }
  return times
}
