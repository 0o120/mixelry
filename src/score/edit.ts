import { clamp } from '../domain'
import type { Clip, MidiClip, Note } from '../model'
import { pitchForStep } from './signature'

/** Timeline stretching already maps every event for the arrangement.
 * Bound the extra notation work while the pointer moves. */
export function scorePreview(current: MidiClip, preview?: Clip) {
  return preview?.kind === 'midi' && preview.id === current.id && preview.notes.length <= 1024
    ? preview
    : current
}

export function scoreSelection(selection: string[], id: string, extend: boolean) {
  if (!extend) return [id]
  return selection.includes(id) ? selection.filter((key) => key !== id) : [id, ...selection]
}

export function scoreMotion(
  tickDistance: number,
  staffDistance: number,
  grid: number,
  timeLocked: boolean,
  step: number,
  pitch: number,
  fifths: number,
) {
  const steps = Math.round(staffDistance / 5)
  return {
    ticks: timeLocked ? 0 : Math.round(tickDistance / grid) * grid,
    semitones: steps ? pitchForStep(step + steps, fifths) - pitch : 0,
  }
}

/** Clamp the whole group once. A pitch-only gesture never writes to the
 * fractional tick or duration, including when a note spans a bar line. */
export function moveScoreNotes(notes: Note[], lengthTicks: number, semitones: number, ticks: number) {
  for (const note of notes) {
    semitones = clamp(semitones, -note.pitch, 127 - note.pitch)
    if (ticks) ticks = clamp(ticks, -note.tick, Math.max(0, lengthTicks - note.tick - note.duration))
  }
  for (const note of notes) {
    if (semitones) note.pitch += semitones
    if (ticks) note.tick += ticks
  }
}
