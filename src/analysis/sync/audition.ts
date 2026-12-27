import { clamp, newTrack, songTemplate } from '../../domain'
import { RATE, type AudioClip, type Song } from '../../model'
import { dry } from './verify'
import type { Alignment } from './types'

function isolated(clip: AudioClip, polarity: boolean, trim: number): Song {
  const song = songTemplate(clip.name)
  const track = newTrack('audio', clip.name)
  track.clips = [dry(clip)]
  track.polarity = polarity
  track.gainDb = trim
  song.tracks = [track]
  song.master.gainDb = -6
  return song
}

/** The same dry source slices used for measurement, rendered through
 * the studio's one transport. A common monitor pad leaves room for A−B.
 * Outlying gains are accommodated by attenuation, never extra boost. */
export function auditionPlans(
  reference: AudioClip,
  target: AudioClip,
  flip: boolean,
  db: number,
  center: number,
  seconds: number,
) {
  const gain = clamp(db, -48, 24)
  const a = isolated(reference, false, Math.min(0, gain - db))
  const b = isolated(target, flip, Math.min(0, db - gain))
  const from = Math.max(reference.start, target.start)
  const to = Math.min(reference.start + reference.length, target.start + target.length)
  const length = Math.min(to - from, Math.round(seconds * RATE))
  if (length <= 0) throw new Error('These clips have no common playback range.')
  const start = clamp(Math.round(reference.start + center - length / 2), from, to - length)
  return { a, b, gain, range: { start, end: start + length } }
}

/** Power of A−B relative to A over the verified dry windows. The
 * calibrated residual is retained even for an exact digital null. */
export function sampledNull(report: Alignment, flip: boolean, match: boolean) {
  if (!flip && !match && report.rawNullDb !== undefined) return report.rawNullDb
  const relative = report.polarity * (flip ? -1 : 1) * 10 ** ((match ? 0 : -report.gainDb) / 20)
  const power = (1 - relative) ** 2 + relative * 10 ** (report.nullDb / 10)
  return 10 * Math.log10(Math.max(1e-16, power))
}
