import type { AudioClip, ClipPitch } from './model'
import { RATE } from './model'
import { mapSource, rescaleClipAutomation } from './domain'
import { printedClip } from './stretch-edit'

export function retuneLength(c: AudioClip, length: number) {
  if (length < 1 || !Number.isInteger(length)) throw Error('Choose a positive length in frames.')
  const speed = (c.speed * c.length) / length
  if (speed < 1 / 64 || speed > 64) throw Error('A single varispeed edit supports 1/64× to 64× speed.')
  if (c.warp) for (const p of c.warp) p.frame *= length / c.length
  c.speed = speed
  rescaleClipAutomation(c, length)
  c.length = length
  c.fadeIn = Math.min(c.fadeIn, length)
  c.fadeOut = Math.min(c.fadeOut, length)
  delete c.lengthTicks
  delete c.startTick
}

export type TimeChange = {
  preservePitch?: boolean
  pitch?: ClipPitch
  quality?: 'draft' | 'studio'
  renderWarp?: boolean
}

export type TimePlan = {
  renderLength: number
  playback: number
  linkedStretch?: number
  pitch?: ClipPitch
  quality: 'draft' | 'studio'
  renderWarp?: boolean
}

/** Time stretch is a duration ratio. Varispeed is a separate playback
 * multiplier. A rendered file playing at unity can still be stretched. */
type Timing = {
  stretch: number
  effective: number
  varispeed: number
  preservePitch: boolean
  originalLength: number
  semitones: number
  changed: boolean
}
export type MonitorClip = AudioClip & { previewTiming?: Timing }
export function clipTiming(c: MonitorClip): Timing {
  if (c.previewTiming) return c.previewTiming
  const r = c.stretchSource
  const printed = r && r.rendered === c.assetId ? r.renderedLength / r.length : 1
  const stretch = c.linkedStretch ?? printed
  const varispeed = c.speed * (c.linkedStretch ?? 1)
  const effective = varispeed / stretch
  return {
    stretch,
    varispeed,
    effective,
    preservePitch: c.linkedStretch === undefined,
    originalLength: Math.max(1, Math.round(c.length * effective)),
    semitones: r?.pitch?.semitones ?? 0,
    changed: !!r || c.linkedStretch !== undefined || Math.round(c.length * c.speed) !== c.length,
  }
}

/** Used only in the listening graph. The queue constructs the final
 * clip separately from the committed source. */
export function previewTiming(
  c: AudioClip,
  view: AudioClip,
  trim: boolean,
  change?: TimeChange,
): MonitorClip {
  const old = clipTiming(c)
  const stretch = trim ? old.stretch : (old.stretch * view.length) / c.length
  const effective = old.varispeed / stretch
  return {
    ...view,
    previewTiming: {
      ...old,
      stretch,
      effective,
      originalLength: Math.max(1, Math.round(view.length * effective)),
      semitones: change?.pitch?.semitones ?? old.semitones,
      preservePitch: change?.preservePitch ?? old.preservePitch,
      changed: true,
    },
  }
}
type Point = NonNullable<ClipPitch['points']>[number]
function sampleCurve(points: Point[], x: number) {
  const right = points.findIndex((p) => p.at >= x)
  if (right <= 0) return points[right === 0 ? 0 : points.length - 1].semitones
  const a = points[right - 1],
    b = points[right]
  return a.semitones + ((b.semitones - a.semitones) * (x - a.at)) / (b.at - a.at)
}

/** Keep pitch automation relative to the visible source on splits and
 * trims. Points refer to the forward print, including on reversed clips. */
export function visiblePitch(c: AudioClip, rate: number, start = 0, end = c.length): ClipPitch | undefined {
  const r = c.stretchSource
  const pitch = r?.pitch
  if (!r || !pitch?.points?.length) return pitch
  const position = (f: number) =>
    ((mapSource(c, rate, f) - (r.renderOffset ?? 0)) * RATE) / (rate * r.renderedLength)
  const a = position(start),
    b = position(end)
  if (Math.abs(a) < 1e-9 && Math.abs(b - 1) < 1e-9) return pitch
  const points = [{ at: 0, semitones: sampleCurve(pitch.points, a) }]
  for (const p of pitch.points) if (p.at > a && p.at < b) points.push({ ...p, at: (p.at - a) / (b - a) })
  points.push({ at: 1, semitones: sampleCurve(pitch.points, b) })
  return { ...pitch, points }
}

/** Plan from the retained source, never by repeatedly processing the
 * last output. Linked speed uses real sample-rate playback, even for
 * extreme ratios, while a separate transpose stays in the renderer. */
export function planTime(
  c: AudioClip,
  source: AudioClip,
  target: Pick<AudioClip, 'start' | 'length'>,
  rate: number,
  change?: TimeChange,
  trim = false,
): TimePlan {
  const state = clipTiming(c)
  const preserve = change?.preservePitch ?? state.preservePitch
  const renderLength = preserve ? Math.max(1, Math.round(target.length * state.varispeed)) : source.length
  const playback = renderLength / target.length
  const low = trim
    ? c.reverse
      ? c.start + c.length - target.start - target.length
      : target.start - c.start
    : 0
  const pitch = change?.pitch ?? visiblePitch(c, rate, low, trim ? low + target.length : c.length)
  if (!(playback > 0 && playback <= 1024) || !Number.isSafeInteger(renderLength))
    throw Error('Choose a smaller speed change.')
  if (pitch?.points && pitch.points.length > 65536)
    throw Error('Reduce the number of pitch points before rendering.')
  if (!preserve && (state.varispeed / playback < 1 / 1024 || state.varispeed / playback > 1024))
    throw Error('The requested linked speed is outside the supported range.')
  return {
    renderLength,
    playback,
    quality: change?.quality ?? 'studio',
    ...(preserve ? {} : { linkedStretch: state.varispeed / playback }),
    ...(pitch && (pitch.semitones || pitch.points?.length || pitch.formant !== undefined) ? { pitch } : {}),
    renderWarp: change?.renderWarp,
  }
}

export function attachTime(next: AudioClip, source: AudioClip, plan: TimePlan, assetId?: string) {
  const out = printedClip(next, source, assetId)
  // A same-length transpose must not replace the media on every linked
  // copy. Duration edits already detach their clip in resized().
  if (next.assetId !== out.assetId) delete out.group
  if (plan.linkedStretch === undefined) delete out.linkedStretch
  else out.linkedStretch = plan.linkedStretch
  if (out.stretchSource) {
    out.stretchSource.renderedLength = plan.renderLength
    if (plan.pitch) out.stretchSource.pitch = plan.pitch
  } else if (out.warp && plan.playback !== 1) {
    out.warp = out.warp.map((p) => ({ ...p, frame: p.frame / plan.playback }))
  }
  out.speed *= plan.playback
  return out
}
