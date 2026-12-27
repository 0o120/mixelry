import { RATE, type PCM, type Range, type Song } from './model'
import { TempoMap } from './engine/time'

/** Three simultaneous stereo Float32 windows at 48 kHz are 69.1 MB for
 * one minute. Long arrangements still render from the correct earlier state.
 * The retained memory is bounded by the selected window. */
export const MAX_CHECK_FRAMES = RATE * 60
export function comparisonWindows(a: Song, b: Song, range: Range, beat: boolean) {
  const length = range.end - range.start
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end > 1e12 ||
    length <= 0 ||
    length > MAX_CHECK_FRAMES
  )
    throw Error('Choose a nonempty comparison up to 60 seconds.')
  const start = beat
    ? new TempoMap(b.tempo).tickToFrame(new TempoMap(a.tempo).frameToTick(range.start))
    : range.start
  if (start < 0 || start + length > 1e12)
    throw Error('The aligned comparison would exceed the project time limit.')
  return { a: { ...range }, b: { start, end: start + length } }
}

export function compareSamples(a: PCM, b: PCM, gainDb: number) {
  const frames = a.channels[0]?.length
  if (
    a.rate !== RATE ||
    b.rate !== RATE ||
    a.channels.length !== 2 ||
    b.channels.length !== 2 ||
    !frames ||
    frames > MAX_CHECK_FRAMES ||
    [...a.channels, ...b.channels].some((p) => p.length !== frames)
  )
    throw Error('The two rendered sections must be equal-length stereo at 48 kHz.')
  if (!Number.isFinite(gainDb) || gainDb < -48 || gainDb > 24)
    throw Error('Select a B trim from −48 dB to +24 dB.')
  let ax = 0,
    bx = 0,
    cross = 0,
    energy = 0,
    peak = 0,
    peakAt = -1,
    first = -1,
    last = -1,
    changed = 0
  let fullScale = 0
  const size = Math.min(600, frames)
  const traces = [new Float32Array(size), new Float32Array(size), new Float32Array(size)]
  const delta: PCM = { rate: RATE, channels: [new Float32Array(frames), new Float32Array(frames)] }
  const amp = 10 ** (gainDb / 20)
  for (let i = 0; i < frames; i++) {
    const bin = Math.floor((i * size) / frames)
    let different = false
    for (let c = 0; c < 2; c++) {
      const x = a.channels[c][i],
        y = b.channels[c][i] * amp
      const d = Math.fround(x - y),
        v = Math.abs(d)
      if (!Number.isFinite(v)) throw Error('Nonfinite comparison. Reduce the input gain and try again.')
      delta.channels[c][i] = d
      ax += x * x
      bx += y * y
      cross += x * y
      energy += v * v
      if (v > peak) {
        peak = v
        peakAt = i
      }
      if (v > 0) different = true
      if (v >= 1) fullScale++
      traces[0][bin] = Math.max(traces[0][bin], Math.abs(x))
      traces[1][bin] = Math.max(traces[1][bin], Math.abs(y))
      traces[2][bin] = Math.max(traces[2][bin], v)
    }
    if (different) {
      if (first < 0) first = i
      last = i
      changed++
    }
  }
  const rms = Math.sqrt(energy / (frames * 2))
  const correlation = ax > 0 && bx > 0 ? Math.min(1, Math.max(-1, cross / Math.sqrt(ax * bx))) : undefined
  return {
    delta,
    summary: { frames, changed, first, last, peak, peakAt, rms, correlation, fullScale, gainDb, traces },
  }
}
export type CheckSummary = ReturnType<typeof compareSamples>['summary']
