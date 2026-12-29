import type { Contour, PitchNote } from '../../analysis/music'
import { clamp } from '../../domain'
import { TempoMap } from '../../engine/time'
import { chordLabel } from '../../harmony/resolve'
import { qualities, type ChordChange } from '../../harmony/state'
import { RATE, type Song } from '../../model'
import { scales } from '../../notes'
import { type Singer } from './state'

export type Cue = {
  frame: number
  root: number
  quality: ChordChange['quality']
  inversion: number
  label: string
}
export type Tone = {
  start: number
  end: number
  note: number
  source: number
  target: number | null
  manual: boolean
  chord?: string
  reason?: string
}
export function chordTimes(song: Pick<Song, 'tempo' | 'chords'>, start: number, length: number): Cue[] {
  if (!song.chords?.length) return []
  const map = new TempoMap(song.tempo)
  const cues: Cue[] = []
  for (const change of song.chords) {
    const frame = Math.round(map.tickToFrame(change.tick)) - start
    if (frame >= length) break
    const cue = {
      frame: Math.max(0, frame),
      root: change.root,
      quality: change.quality,
      inversion: change.inversion,
      label: chordLabel(change),
    }
    if (cues.at(-1)?.frame === cue.frame) cues.pop()
    cues.push(cue)
  }
  return cues
}
function scalePitch(source: number, s: Singer) {
  const steps = scales[s.scale]
  const octave = Math.floor((source - s.root) / 12)
  let best = 0,
    distance = Infinity
  const noteAt = (i: number) =>
    s.root + 12 * Math.floor(i / steps.length) + steps[((i % steps.length) + steps.length) % steps.length]
  for (let i = octave * steps.length - 1; i <= (octave + 1) * steps.length; i++) {
    const d = Math.abs(noteAt(i) - source)
    if (d < distance || (d === distance && s.degree < 0)) {
      distance = d
      best = i
    }
  }
  const degree = clamp(s.degree, -steps.length, steps.length)
  return noteAt(best + degree)
}
function choices(note: PitchNote, settings: Singer, cue?: Cue) {
  const { midi } = note
  if (settings.kind === 'double') return [midi]
  if (settings.mode === 'interval') return [midi + settings.interval]
  if (settings.mode === 'scale') return [scalePitch(midi, settings)]
  if (!cue || cue.quality === 'none') return []
  const result: number[] = []
  const tones = qualities[cue.quality]
  // A closer chord tone can avoid a large jump. Inversion breaks ties.
  const bass = (cue.root + tones[cue.inversion]) % 12
  const sign = settings.interval < 0 ? -1 : 1
  for (let d = 2; d <= 12; d++) {
    const target = midi + sign * d
    if (tones.some((degree) => (cue.root + degree) % 12 === target % 12)) {
      if (target % 12 === bass) result.unshift(target)
      else result.push(target)
    }
  }
  return result
}
type Step = { tone: Tone; candidates: number[]; costs: number[]; from: number[] }
function resolve(steps: Step[], s: Singer) {
  if (!steps.length) return
  for (const [i, step] of steps.entries()) {
    const prev = steps[i - 1]
    for (const target of step.candidates) {
      const deviation = target - step.tone.source - s.interval
      const local = deviation * deviation * 0.52
      let best = Infinity,
        index = 0
      if (prev)
        for (const [k, last] of prev.candidates.entries()) {
          const motion = Math.abs(target - last)
          const cost = prev.costs[k] + motion * 0.2 + Math.max(0, motion - 5) ** 2 * 0.3
          if (cost < best) {
            best = cost
            index = k
          }
        }
      step.costs.push(local + (prev ? best : 0))
      step.from.push(index)
    }
  }
  const end = steps.at(-1)!
  let choice = end.costs.indexOf(Math.min(...end.costs))
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    step.tone.target = step.candidates[choice]
    choice = step.from[choice]
  }
  steps.length = 0
}

/** Retain the singer's cents, glides and vibrato. Chords can change during
 * a hold. Suppress sub-70 ms fragments at a chord boundary. */
export function targets(data: Contour, s: Singer, cues: Cue[]) {
  const result: Tone[] = [],
    group: Step[] = []
  const edits = new Map(s.overrides.map((p) => [p.start, p.target]))
  let c = -1
  for (const [i, note] of data.notes.entries()) {
    if (i && note.start - data.notes[i - 1].end > RATE * 0.48) resolve(group, s)
    const manual = edits.has(note.start)
    const edit = edits.get(note.start)
    const follow = s.kind === 'harmony' && s.mode === 'chords' && !manual
    const cuts = [note.start]
    while (c + 1 < cues.length && cues[c + 1].frame <= note.start) c++
    if (follow) {
      for (let j = c + 1; j < cues.length && cues[j].frame < note.end; j++) {
        const at = cues[j].frame
        if (at - cuts.at(-1)! >= RATE * 0.07 && note.end - at >= RATE * 0.07) cuts.push(at)
      }
    }
    cuts.push(note.end)
    for (let j = 1; j < cuts.length; j++) {
      const start = cuts[j - 1],
        end = cuts[j]
      while (c + 1 < cues.length && cues[c + 1].frame <= start) c++
      const cue = cues[c]
      const candidates = (manual ? (edit === null ? [] : [edit!]) : choices(note, s, cue)).filter(
        (t) => t >= 0 && t <= 127 && Math.abs(t - note.midi) <= 12,
      )
      const reason =
        manual && edit === null
          ? 'Omitted'
          : !manual && note.confidence < s.confidence / 100
            ? 'Low confidence'
            : !candidates.length
              ? follow
                ? 'No chord'
                : 'Outside one octave'
              : undefined
      const tone = {
        start,
        end,
        note: i,
        source: note.midi,
        target: null,
        manual,
        chord: follow ? cue?.label : undefined,
        reason,
      }
      result.push(tone)
      if (reason) resolve(group, s)
      else group.push({ tone, candidates, costs: [], from: [] })
    }
  }
  resolve(group, s)
  return result
}
