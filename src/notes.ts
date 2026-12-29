import { clearSmfNoteTiming } from './smf'
import { clamp, id } from './domain'
import { PPQ, type MidiClip, type Note } from './model'

export const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
export const noteName = (pitch: number) => names[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1)
export const scales: Record<string, number[]> = {
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Pentatonic: [0, 2, 4, 7, 9],
  Blues: [0, 3, 5, 6, 7, 10],
  'Harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'Minor pentatonic': [0, 3, 5, 7, 10],
  Mixolydian: [0, 2, 4, 5, 7, 9, 10],
}
export const chords: Record<string, number[]> = {
  Single: [0],
  Major: [0, 4, 7],
  Minor: [0, 3, 7],
  Fifth: [0, 7],
  Sus4: [0, 5, 7],
  Maj7: [0, 4, 7, 11],
  Min7: [0, 3, 7, 10],
  Seventh: [0, 4, 7, 10],
  Octave: [0, 12],
}
export function inScale(pitch: number, root: number, scale: string) {
  return scales[scale].includes((pitch - root + 12) % 12)
}
export function snapPitch(pitch: number, root: number, scale: string) {
  for (let d = 0; d < 12; d++)
    for (const n of [pitch + d, pitch - d]) if (n >= 0 && n <= 127 && inScale(n, root, scale)) return n
  return clamp(pitch, 0, 127)
}
export function createNotes(
  clip: MidiClip,
  tick: number,
  pitch: number,
  duration: number,
  velocity: number,
  chord = 'Single',
  channel = 0,
) {
  tick = clamp(tick, 0, Math.max(0, clip.lengthTicks - 1))
  const ids: string[] = []
  for (const delta of chords[chord]) {
    const key = pitch + delta
    if (key < 0 || key > 127) continue
    const note: Note = {
      id: id(),
      tick,
      pitch: key,
      duration: Math.min(duration, clip.lengthTicks - tick),
      velocity: clamp(velocity, 1, 127),
      channel,
    }
    clip.notes.push(note)
    ids.push(note.id)
  }
  return ids
}
export function quantize(notes: Note[], step: number, strength: number, swing: number, end: number) {
  if (step <= 0) return
  for (const n of notes) {
    const grid = Math.round(n.tick / step)
    const goal = (grid + (grid % 2 ? swing : 0)) * step
    n.tick = clamp(n.tick + (goal - n.tick) * strength, 0, Math.max(0, end - 1))
    n.duration = Math.min(n.duration, end - n.tick)
  }
}
export function randomize(notes: Note[], seed: number, timing: number, velocity: number, end: number) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  for (const n of notes) {
    n.tick = clamp(n.tick + Math.round(random() * timing), 0, Math.max(0, end - 1))
    n.duration = Math.min(n.duration, end - n.tick)
    n.velocity = clamp(n.velocity + Math.round(random() * velocity), 1, 127)
  }
}
export function repeatNotes(clip: MidiClip, chosen: Note[], count = 2) {
  const ids: string[] = []
  for (const n of chosen) {
    const length = n.duration / count
    clearSmfNoteTiming(n)
    n.duration = length
    ids.push(n.id)
    for (let i = 1; i < count; i++) {
      const copy = { ...n, id: id(), tick: n.tick + i * length }
      clip.notes.push(copy)
      ids.push(copy.id)
    }
  }
  return ids
}
export function arpeggiate(clip: MidiClip, notes: Note[], step = PPQ / 4) {
  if (!notes.length || step < 1) return []
  const pitches = notes.slice().sort((a, b) => a.pitch - b.pitch)
  const a = Math.min(...notes.map((n) => n.tick)),
    b = Math.max(...notes.map((n) => n.tick + n.duration))
  if (Math.ceil((b - a) / step) > 50000) throw Error('Choose a shorter range to arpeggiate.')
  const selected = new Set(notes.map((n) => n.id))
  clip.notes = clip.notes.filter((n) => !selected.has(n.id))
  const ids: string[] = []
  for (let tick = a, i = 0; tick < b; tick += step, i++) {
    const n = { ...pitches[i % pitches.length], id: id(), tick, duration: Math.min(step * 0.92, b - tick) }
    clearSmfNoteTiming(n)
    clip.notes.push(n)
    ids.push(n.id)
  }
  return ids
}
export function duplicateNotes(clip: MidiClip, selected: Note[], step: number) {
  if (!selected.length) return []
  const extent =
    Math.max(...selected.map((n) => n.tick + n.duration)) - Math.min(...selected.map((n) => n.tick))
  const amount = step > 0 ? Math.ceil(extent / step) * step : extent
  const next = selected.map((n) => ({ ...n, id: id(), tick: n.tick + amount }))
  if (next.some((n) => n.tick + n.duration > clip.lengthTicks))
    throw Error('Extend the note clip before duplicating this selection.')
  next.forEach(clearSmfNoteTiming)
  clip.notes.push(...next)
  return next.map((n) => n.id)
}
export function tie(clip: MidiClip, selected: Note[]) {
  const list = selected.slice().sort((a, b) => a.tick - b.tick)
  const removed = new Set<string>(),
    last = new Map<string, Note>()
  for (const n of list) {
    const key = n.pitch + ':' + (n.channel ?? 0)
    const prev = last.get(key)
    if (!prev) {
      last.set(key, n)
      continue
    }
    clearSmfNoteTiming(prev)
    prev.duration = Math.max(prev.duration, n.tick + n.duration - prev.tick)
    if (n.releaseVelocity !== undefined) prev.releaseVelocity = n.releaseVelocity
    removed.add(n.id)
  }
  clip.notes = clip.notes.filter((n) => !removed.has(n.id))
  return [...last.values()].map((n) => n.id)
}
export const keys = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k', 'o', 'l', 'p', ';']
