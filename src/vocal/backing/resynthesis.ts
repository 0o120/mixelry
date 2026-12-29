import type { Contour } from '../../analysis/music'
import { correctPitch, type Correction } from '../../analysis/musical/tuning'
import { clamp } from '../../domain'
import { processStretch } from '../../engine/stretch-core'
import { RATE, type AudioClip, type Job, type PCM } from '../../model'
import { alignment, alignAudio, protectAttacks, type Warp } from './align'
import { portion, type Analyzed } from './analysis'
import { type Singer, type Voice, type Source, validateVoice } from './state'
import { targets, type Cue, type Tone } from './voicing'

export type Result = { pcm: PCM; start: number; peak: number; rmsDb: number; voiced: number; points: Warp[] }
export type Recipe = { lead: Source; take?: Source; voice: Voice; cues: Cue[] }

/** Stateless indexed variation. Reordering voices, cancelling or rendering
 * another phrase cannot change any existing voice's random sequence. */
function random(seed: number, k: number) {
  let x = Math.imul(k + 19, 0x9e3779b9) ^ Math.imul(seed, 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 2147483648 - 1
}
function motion(seed: number, x: number) {
  const i = Math.floor(x),
    t = x - i,
    s = t * t * (3 - 2 * t)
  return (1 - s) * random(seed, i) + s * random(seed, i + 1)
}

export function variation(input: Analyzed, s: Singer) {
  const length = input.pcm.channels[0].length
  const starts = input.data.syllables.length
    ? input.data.syllables.map((e) => e.at)
    : input.data.pitch.notes.map((n) => n.start)
  const source = [0]
  for (const at of starts) if (at > source.at(-1)! + RATE * 0.07 && length - at > RATE * 0.07) source.push(at)
  if (source.length <= 2 && length > RATE * 0.3)
    source.push(Math.round(source.at(-1)! + (length - source.at(-1)!) / 2))
  source.push(length)
  const map = source.map((n, i) => {
    if (!i || i === source.length - 1) return { frame: n, source: n }
    const max = Math.min(48 * s.jitterMs, 0.16 * (n - source[i - 1]), 0.16 * (source[i + 1] - n))
    return { source: n, frame: n + Math.round(random(s.seed + 137, i) * max) }
  })
  return protectAttacks(map)
}

type Span = { from: number; to: number; points: Correction['points']; note: number; gain: number }
function zones(pitch: Contour, tones: Tone[], s: Singer) {
  const changes: Span[] = []
  let point = 0,
    from = 0
  for (const [i, note] of pitch.notes.entries()) {
    const start = point
    while (point < pitch.points.length && pitch.points[point].frame < note.end) point++
    const first = from
    while (from < tones.length && tones[from].note === i) from++
    const group = tones.slice(first, from)
    const held = pitch.points.slice(start, point)
    // Never transpose gaps in the F0 evidence or attack noise. A separate
    // activity mask controls how loudly breaths and consonants are layered.
    let k = 0
    for (let j = 0; j < held.length;) {
      const p = held[j]
      while (k + 1 < group.length && group[k + 1].start <= p.frame) k++
      const tone = group[k]
      if (p.frame < note.start || !tone || tone.reason || tone.target === null || p.confidence < 0.78) {
        j++
        continue
      }
      let high = j + 1
      while (
        high < held.length &&
        held[high].frame - held[high - 1].frame <= RATE * 0.015 &&
        held[high].confidence >= 0.78
      ) {
        while (k + 1 < group.length && group[k + 1].start <= held[high].frame) k++
        if (group[k].target === null) break
        high++
      }
      const section = held.slice(j, high)
      const a = Math.max(note.start, p.frame - 120)
      const b = Math.min(note.end, section.at(-1)!.frame + 121)
      if (b - a >= RATE * 0.028) {
        const points: Correction['points'] = []
        function shift(frame: number) {
          const which = group.findIndex((t) => t.start <= frame && frame < t.end)
          const index = which < 0 ? group.length - 1 : which
          const current = group[index]
          let goal = (current.target ?? note.midi) - note.midi
          const previous = group[index - 1]
          if (previous && previous.target !== null) {
            const blend = clamp((frame - current.start) / (RATE * 0.033), 0, 1)
            goal = (1 - blend) * (previous.target - note.midi) + blend * goal
          }
          const drift =
            (random(s.seed + 71, i) * 0.35 + 0.65 * motion(s.seed, frame / (RATE * 0.155))) * s.drift
          return goal + (drift + s.detune) / 100
        }
        points.push({ frame: a, semitones: shift(a), hz: section[0].hz })
        for (const event of section) {
          if (event.frame <= a || event.frame >= b) continue
          points.push({ frame: event.frame, hz: event.hz, semitones: shift(event.frame) })
        }
        points.push({ frame: b, semitones: shift(b - 1), hz: section.at(-1)!.hz })
        changes.push({
          from: a,
          to: b,
          points,
          note: i,
          gain: 10 ** ((s.level * random(s.seed + 189, i)) / 20),
        })
      }
      j = high
    }
  }
  return changes
}

async function generate(kernel: string, input: Analyzed, voice: Singer, cues: Cue[], job: Job) {
  const { pcm, data } = input
  const pitch = data.pitch,
    length = pcm.channels[0].length
  const tones = targets(pitch, voice, cues)
  const spans = zones(pitch, tones, voice)
  if (!spans.length)
    throw Error(
      voice.kind === 'harmony' && voice.mode === 'chords' && !cues.length
        ? 'Add chords to the chord lane or choose an interval or scale.'
        : 'No reliable voiced notes to render. Check the phrase, confidence and note choices.',
    )
  const corrections = spans
    .filter((z) => z.points.some((p) => Math.abs(p.semitones) > 1e-5))
    .map((z) => ({ start: z.from, end: z.to, points: z.points }))
  const clip: AudioClip = {
    id: 'dry',
    kind: 'audio',
    assetId: 'dry',
    name: 'Take',
    length,
    start: 0,
    offset: 0,
    speed: 1,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
  }
  const output = corrections.length
    ? (
        await correctPitch(
          kernel,
          {
            source: { clip, pcm },
            channel: pitch.channel,
            selection: { start: 0, end: length },
            corrections,
            settings: { transitionMs: 9, flatten: 0, strength: 100, formants: voice.preserve },
          },
          portion(job, 0, 0.72),
        )
      ).pcm
    : { rate: RATE, channels: pcm.channels.map((c) => c.slice()) }
  const breath = 10 ** (voice.breathDb / 20)
  // Fade between a quiet consonant bed and voiced output. When a user
  // omits a note its interior is silent, even with breaths at unity.
  const shapes = new Float32Array(length)
  shapes.fill(breath)
  for (const t of tones)
    if (t.target === null) {
      const fade = Math.min(384, Math.floor((t.end - t.start) / 2))
      for (let i = t.start; i < t.end; i++) {
        const r = Math.min(1, (i - t.start) / fade, (t.end - i - 1) / fade)
        shapes[i] *= 0.5 + 0.5 * Math.cos(Math.PI * r)
      }
    }
  for (const z of spans) {
    const fade = Math.min(576, Math.floor((z.to - z.from) / 3))
    for (let i = z.from; i < z.to; i++) {
      const edge = Math.min(
        1,
        z.from === 0 ? 1 : (i - z.from) / fade,
        z.to === length ? 1 : (z.to - 1 - i) / fade,
      )
      const weight = edge >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * edge)
      shapes[i] += weight * (z.gain - shapes[i])
    }
  }
  if (voice.level || voice.breathDb || tones.some((t) => t.target === null))
    for (const plane of output.channels) for (let i = 0; i < length; i++) plane[i] *= shapes[i]
  job.signal?.throwIfAborted()
  const points = voice.jitterMs ? variation(input, voice) : []
  const audio = points.some((p) => p.frame !== p.source)
    ? processStretch(
        kernel,
        output,
        { length, semitones: 0, anchors: points, quality: 'studio' },
        portion(job, 0.73, 1),
      )
    : output
  return { pcm: audio, points, voiced: spans.reduce((sum, z) => sum + z.to - z.from, 0) }
}

export async function renderVoice(
  kernel: string,
  recipe: Recipe,
  lead: Analyzed,
  take?: Analyzed,
  job: Job = {},
): Promise<Result> {
  const { voice, cues } = recipe
  validateVoice(voice, recipe.lead.length, recipe.take?.length)
  if (
    lead.pcm.channels[0].length !== recipe.lead.length ||
    recipe.take?.length !== take?.pcm.channels[0].length
  )
    throw Error('The vocal selection changed. Analyze again before rendering.')
  job.signal?.throwIfAborted()
  let output: { pcm: PCM; points: Warp[]; voiced: number }
  let start = recipe.lead.start + Math.round(voice.delayMs * 48)
  if (voice.kind === 'align') {
    if (!take || !recipe.take) throw Error('Choose a second vocal performance first.')
    const plan = alignment(recipe.lead, recipe.take, voice)
    start = plan.start
    output = { pcm: alignAudio(kernel, take.pcm, plan, job), points: plan.points, voiced: 0 }
  } else {
    if (start < 0) throw Error('This placement starts before zero. Use a smaller advance.')
    output = await generate(kernel, lead, voice, cues, job)
  }
  if (start + output.pcm.channels[0].length > 1e12) throw Error('This placement exceeds project limits.')
  job.signal?.throwIfAborted()
  let peak = 0,
    power = 0
  for (const plane of output.pcm.channels) {
    for (const x of plane) {
      if (!Number.isFinite(x)) throw Error('The vocal render produced invalid samples.')
      peak = Math.max(peak, Math.abs(x))
      power += x * x
    }
  }
  job.progress?.(1)
  const rmsDb =
    10 * Math.log10(Math.max(1e-14, power / (output.pcm.channels.length * output.pcm.channels[0].length)))
  return { ...output, rmsDb, start, peak }
}
