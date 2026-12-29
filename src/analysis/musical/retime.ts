import { sourceAt } from '../../engine/pages'
import { kernelFor } from '../../engine/sample'
import { processStretch } from '../../engine/stretch-core'
import { RATE, type AudioClip, type Job, type Range } from '../../model'

/** Notes own both endpoints. Gaps between notes move only as much as the
 * adjacent endpoints require. There is no time insertion outside the edit. */
export type TimingAnchor = { frame: number; source: number }
type Span = { a: number; b: number; left: number; right: number; semitones: number; phase: number }

function insist(ok: unknown, message = 'The timing edit is outside the available note handles.'): asserts ok {
  if (!ok) throw Error(message)
}

export function timingSpans(
  clip: AudioClip,
  range: Range,
  anchors: TimingAnchor[],
  rate: number,
  from: number,
  length: number,
): Span[] {
  insist(
    anchors.length >= 3 &&
      anchors.length <= 4610 &&
      anchors[0].frame === range.start &&
      anchors[0].source === range.start &&
      anchors.at(-1)!.frame === range.end &&
      anchors.at(-1)!.source === range.end,
  )
  const native = (t: number) => sourceAt(clip, t, rate / RATE, 0)
  const local = (t: number) => Math.max(0, Math.min(length, Math.round(t) - from))
  const spans: Span[] = []
  const knots = clip.warp ?? []
  insist(
    knots.length <= 16384 &&
      !knots.some((p, i) => i > 0 && !(p.frame > knots[i - 1].frame && p.source > knots[i - 1].source)),
    'Bounce this non-increasing or very dense warp before editing note timing.',
  )
  const edges = knots.map((k) => (clip.reverse ? clip.length - k.frame : k.frame)).sort((a, b) => a - b)
  let i1 = 0,
    i2 = 0
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1],
      b = anchors[i],
      ds = b.source - a.source,
      dt = b.frame - a.frame
    insist(
      Number.isSafeInteger(b.source) &&
        Number.isSafeInteger(b.frame) &&
        ds > 0 &&
        dt >= ds / 4 &&
        dt <= ds * 4,
    )
    if (a.source === a.frame && b.source === b.frame) continue
    const fractions = [0, 1]
    // A time-warp slope changes playback pitch. Split wherever either
    // original or destination slope changes to compensate native pitch.
    while (i1 < edges.length && edges[i1] <= a.source) i1++
    while (i1 < edges.length && edges[i1] < b.source) fractions.push((edges[i1++] - a.source) / ds)
    while (i2 < edges.length && edges[i2] <= a.frame) i2++
    while (i2 < edges.length && edges[i2] < b.frame) fractions.push((edges[i2++] - a.frame) / dt)
    fractions.sort((x, y) => x - y)
    for (let j = 1; j < fractions.length; j++) {
      const p = fractions[j - 1],
        q = fractions[j]
      if (q - p < 1e-12) continue
      const s1 = native(a.source + ds * p),
        s2 = native(a.source + ds * q)
      const t1 = native(a.frame + dt * p),
        t2 = native(a.frame + dt * q)
      const left = local(Math.min(s1, s2)),
        right = local(Math.max(s1, s2))
      const begin = local(Math.min(t1, t2)),
        end = local(Math.max(t1, t2))
      if (left === right && begin === end) continue
      const semitones = knots.length ? 12 * Math.log2(Math.abs(((s2 - s1) * dt) / ((t2 - t1) * ds))) : 0
      const ratio = (right - left) / (end - begin)
      insist(
        left < right && begin < end && ratio >= 1 / 16 && ratio <= 16 && Math.abs(semitones) <= 24.00001,
        'This edit crosses an extreme or sub-sample warp. Move the handle less, or bounce the clip first.',
      )
      spans.push({
        left,
        right,
        a: begin,
        b: end,
        phase:
          Math.min(s1, s2) -
          from -
          left +
          (begin + from - Math.min(t1, t2)) * Math.abs((s2 - s1) / (t2 - t1)),
        semitones: Math.abs(semitones) < 1e-6 ? 0 : Math.max(-24, Math.min(24, semitones)),
      })
    }
  }
  insist(spans.length > 0, 'The note movement is shorter than a source sample.')
  insist(spans.length <= 2048, 'Correct a shorter passage before editing a dense timing map.')
  spans.sort((a, b) => a.left - b.left)
  for (let i = 0; i < spans.length; i++) {
    const a = spans[i],
      previous = spans[i - 1],
      next = spans[i + 1]
    insist(!previous || (previous.right <= a.left && previous.b <= a.a))
    if (!previous || previous.right !== a.left) insist(a.a === a.left)
    if (!next || next.left !== a.right) insist(a.b === a.right)
  }
  return spans
}

/** A warp transition changes the playback-rate ratio. Explicit bandlimited
 * resampling compensates that ratio, leaving only the requested duration
 * for the phase vocoder. Translate all channels through the same phases. */
function rateConvert(input: Float32Array[], length: number, step: number, offset: number, job: Job) {
  const { phases, values, taps } = kernelFor(step)
  const result = input.map(() => new Float32Array(length))
  for (let i = 0; i < length; i++) {
    if (!(i % 4096)) job.signal?.throwIfAborted()
    const x = i * step + offset
    const whole = Math.floor(x),
      phase = (x - whole) * phases
    const bin = Math.min(phases - 1, Math.floor(phase)),
      weight = phase - bin
    const base = whole + 1 - taps / 2,
      start = bin * taps
    const first = Math.max(0, -base),
      end = Math.min(taps, input[0].length - base)
    for (let ch = 0; ch < input.length; ch++) {
      let a = 0,
        b = 0
      const source = input[ch]
      // A warp knot is not a cut to silence. Continue the local slope
      // outside each finite excerpt so the FIR does not ring against zeros.
      for (let k = 0; k < first; k++) {
        const sample = 2 * source[0] - source[Math.min(source.length - 1, -base - k)]
        a += sample * values[start + k]
        b += sample * values[start + taps + k]
      }
      for (let k = first; k < end; k++) {
        const sample = source[base + k]
        a += sample * values[start + k]
        b += sample * values[start + taps + k]
      }
      for (let k = end; k < taps; k++) {
        const sample = 2 * source[source.length - 1] - source[Math.max(0, 2 * source.length - 2 - base - k)]
        a += sample * values[start + k]
        b += sample * values[start + taps + k]
      }
      const y = Math.fround(a + (b - a) * weight)
      if (!Number.isFinite(y)) throw Error('Warp compensation exceeded the available headroom.')
      result[ch][i] = y
    }
  }
  return result
}

function convert(rawKernel: string, channels: Float32Array[], rate: number, span: Span, job: Job) {
  const size = span.b - span.a
  const stretch = (input: Float32Array[], length: number) =>
    length === input[0].length
      ? input
      : processStretch(rawKernel, { rate, channels: input }, { length, semitones: 0, quality: 'studio' }, job)
          .channels
  if (!span.semitones) return stretch(channels, size)
  const step = 2 ** (span.semitones / 12),
    n = channels[0].length
  // Keep the intermediate no larger than the original or output block.
  if (step > 1) {
    const count = Math.max(1, Math.round(n / step))
    return stretch(
      rateConvert(channels, Math.abs(count - size) <= 1 ? size : count, step, span.phase, job),
      size,
    )
  }
  const count = Math.max(1, Math.round(size * step))
  const input = stretch(channels, Math.abs(count - n) <= 1 ? n : count)
  return rateConvert(input, size, step, (span.phase * input[0].length) / n, job)
}

/** Reinitializing an FFT window at a boundary inside a continuous vowel
 * creates an artificial release and attack. Join such spans in one graph.
 * A real gap or isolated onset keeps its exact native-copy shortcut. */
function sustained(channels: Float32Array[], at: number, rate: number) {
  const radius = Math.max(8, Math.round(rate * 0.012)),
    gap = Math.max(2, Math.round(rate * 0.003))
  if (at < gap + radius || at + gap + radius > channels[0].length) return false
  for (const plane of channels) {
    let left = 0,
      right = 0
    for (let i = gap; i < gap + radius; i++) {
      left += plane[at - i - 1] ** 2
      right += plane[at + i] ** 2
    }
    if (Math.min(left, right) > Math.max(radius * 1e-8, 0.08 * Math.max(left, right))) return true
  }
  return false
}

function continuous(rawKernel: string, channels: Float32Array[], rate: number, spans: Span[], job: Job) {
  const begin = spans[0].left,
    end = spans[spans.length - 1].right,
    count = end - begin
  const pad = Math.round(rate * 0.1),
    before = Math.min(begin, pad),
    after = Math.min(channels[0].length - end, pad)
  const planes = channels.map((c) => c.subarray(begin - before, end + after))
  const anchors: TimingAnchor[] = []
  const windows: { step: number; start: number; span: Span }[] = []
  if (before) anchors.push({ frame: before, source: before })
  let length = before
  for (const span of spans) {
    const step = 2 ** (span.semitones / 12)
    windows.push({ step, start: length, span })
    length += Math.max(1, Math.round((span.b - span.a) * step))
    anchors.push({ frame: length, source: before + span.right - begin })
  }
  length += after
  const warped = processStretch(
    rawKernel,
    { channels: planes, rate },
    { length, anchors, semitones: 0, quality: 'studio' },
    job,
  )
  const fade = Math.max(1, Math.min(Math.floor(count / 5), Math.ceil(rate * 0.004)))
  for (const { step, start, span } of windows) {
    job.signal?.throwIfAborted()
    const size = span.b - span.a
    const wet =
      step === 1
        ? warped.channels.map((c) => c.subarray(start, start + size))
        : rateConvert(
            warped.channels,
            size,
            step,
            start + (span.phase * size * step) / (span.right - span.left),
            job,
          )
    for (let i = 0; i < size; i++) {
      const t = span.a + i
      const edge = Math.min(t - begin, end - 1 - t)
      const blend = edge < fade ? 0.5 - 0.5 * Math.cos((Math.PI * edge) / fade) : 1
      for (let c = 0; c < channels.length; c++) {
        const dry = channels[c][t]
        channels[c][t] = blend === 1 ? wet[c][i] : dry + blend * (wet[c][i] - dry)
      }
    }
  }
}

export function retime(
  rawKernel: string,
  channels: Float32Array[],
  rate: number,
  spans: Span[],
  job: Job = {},
) {
  const total = spans.reduce((n, s) => n + s.b - s.a, 0)
  let done = 0
  for (let i = 0; i < spans.length;) {
    job.signal?.throwIfAborted()
    let j = i + 1
    while (j < spans.length && spans[j].left === spans[j - 1].right) j++
    const start = spans[i].left,
      stop = spans[j - 1].right
    let connected = false
    for (let k = i + 1; k < j && !connected; k++) connected = sustained(channels, spans[k].left, rate)
    if (connected) {
      continuous(rawKernel, channels, rate, spans.slice(i, j), {
        signal: job.signal,
        progress: (f) => job.progress?.((done + (stop - start) * f) / total),
      })
      done += stop - start
      job.progress?.(done / total)
      i = j
      continue
    }
    const original = channels.map((c) => c.slice(start, stop))
    for (; i < j; i++) {
      job.signal?.throwIfAborted()
      const { a, b, left, right } = spans[i]
      const size = b - a
      const input = original.map((c) => c.subarray(left - start, right - start))
      // A rigid translation on the native grid is a bit-exact copy. Only
      // changing durations and changes of warp slope need resynthesis.
      const output = convert(rawKernel, input, rate, spans[i], {
        signal: job.signal,
        progress: (f) => job.progress?.((done + size * f) / total),
      })
      for (let c = 0; c < channels.length; c++) channels[c].set(output[c], a)
      done += size
      job.progress?.(done / total)
    }
  }
  job.signal?.throwIfAborted()
}
