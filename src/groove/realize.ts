import type { MidiClip, Note, Song } from '../model'
import {
  enabled,
  grooveLibrary,
  reserve,
  validateChain,
  type GrooveTemplate,
  type NoteBudget,
  type NoteStep,
} from './state'

const bound = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const byTime = (a: Note, b: Note) => a.tick - b.tick
const byPitch = (a: Note, b: Note) => a.pitch - b.pitch || a.tick - b.tick
function moving(n: Note, tick: number, length: number, velocity = n.velocity) {
  const at = bound(tick, 0, Math.max(0, length - Math.min(n.duration, length)))
  if (at === n.tick && velocity === n.velocity) return n
  return { ...n, tick: at, velocity }
}

/** Local deterministic random state. Neither transport position nor
 * runtime block boundaries are inputs to the generator. */
function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}

function transform(
  notes: Note[],
  step: NoteStep,
  library: Map<string, GrooveTemplate>,
  length: number,
  seed: number,
  newId: () => string,
) {
  switch (step.type) {
    case 'groove': {
      const template = library.get(step.templateId)!
      const timing = template.depth * step.timing,
        velocity = template.depth * step.velocity
      return notes.map((n) => {
        const i = Math.round(n.tick / template.stepTicks)
        const slot = template.slots[i % template.slots.length]
        if (!slot.hits) return n
        const tick = n.tick + (i * template.stepTicks + slot.ticks - n.tick) * timing
        const level = velocity ? Math.round(n.velocity + (slot.velocity - n.velocity) * velocity) : n.velocity
        return moving(n, tick, length, level)
      })
    }
    case 'quantize':
      return notes.map((n) => {
        const goal = Math.round(n.tick / step.stepTicks) * step.stepTicks
        return moving(n, n.tick + (goal - n.tick) * step.strength, length)
      })
    case 'swing':
      return notes.map((n) =>
        Math.round(n.tick / step.stepTicks) % 2
          ? moving(n, n.tick + step.amount * step.stepTicks, length)
          : n,
      )
    case 'humanize': {
      const draw = random(seed)
      return notes.map((n) => {
        const tick = n.tick + Math.round(step.timing * draw())
        const velocity = bound(n.velocity + Math.round(step.velocity * draw()), 1, 127)
        return moving(n, tick, length, velocity)
      })
    }
    case 'transpose':
      return notes.map((n) => ({ ...n, pitch: bound(n.pitch + step.semitones, 0, 127) }))
  }
  const out: Note[] = []
  function emit(from: Note, tick: number, duration: number, pitch: number, velocity = from.velocity) {
    if (pitch < 0 || pitch > 127 || tick >= length || duration <= 0 || velocity < 1) return
    const n = { ...from, id: newId(), pitch, velocity, tick, duration: Math.min(duration, length - tick) }
    // File-specific event order and zero-length flags describe the source
    // performance. New attacks have their own timing and release messages.
    delete n.smfOn
    delete n.smfOff
    delete n.smfZero
    delete n.smfOffAsOn
    out.push(n)
  }
  if (step.type === 'arpeggio') {
    if (!notes.length) return out
    const stack = notes.slice().sort(byPitch)
    let begin = length,
      end = 0
    for (const n of stack) {
      begin = Math.min(begin, n.tick)
      end = Math.max(end, n.tick + n.duration)
    }
    end = Math.min(length, end)
    const size = stack.length * step.octaves
    const period = 2 * Math.max(1, size - 1)
    for (let i = 0; i < Math.ceil((end - begin) / step.stepTicks); i++) {
      const at = begin + i * step.stepTicks
      let rank = i % size
      if (step.direction === 'down') rank = size - rank - 1
      if (step.direction === 'bounce' && size > 1) rank = Math.min(i % period, period - (i % period))
      const n = stack[rank % stack.length]
      emit(
        n,
        at,
        Math.min(step.stepTicks * step.gate, end - at),
        n.pitch + 12 * Math.floor(rank / stack.length),
      )
    }
    return out
  }
  for (const n of notes) {
    if (step.type === 'ratchet') {
      const width = n.duration / step.count
      for (let i = 0; i < step.count; i++) emit(n, n.tick + i * width, width, n.pitch)
    } else {
      out.push(n)
      if (step.type === 'chord') {
        for (const offset of step.intervals) emit(n, n.tick, n.duration, n.pitch + offset)
      } else {
        for (let i = 1; i <= step.count; i++)
          emit(n, n.tick + i * step.stepTicks, n.duration, n.pitch, Math.round(n.velocity * step.decay ** i))
      }
    }
  }
  return out
}

/** Produce an ordinary playable part, leaving its editable source intact.
 * Generated IDs are deterministic and clip-local, including in loop copies. */
export function realizePart(
  clip: MidiClip,
  library: Map<string, GrooveTemplate>,
  budget?: NoteBudget,
): MidiClip {
  const chain = clip.noteChain
  if (!chain) return clip
  const estimate = validateChain(chain, library, clip)
  if (budget) reserve(budget, estimate)
  const { noteChain: _chain, ...result } = clip
  if (!estimate.work) return result
  let serial = 0
  let used: Set<string> | undefined
  const unique = () => {
    used ??= new Set(clip.notes.map((n) => n.id))
    let key: string
    do key = 'generated-' + (++serial).toString(36)
    while (used.has(key))
    return key
  }
  let notes = clip.notes
  for (const [index, step] of chain.steps.entries()) {
    if (!enabled(step, library)) continue
    notes = transform(
      notes,
      step,
      library,
      clip.lengthTicks,
      (chain.seed + Math.imul(index, 0x9e3779b9)) >>> 0,
      unique,
    )
  }
  // Generators can interleave events from different source notes.
  // Only arrays owned by this realization are sorted.
  if (notes !== clip.notes) notes.sort(byTime)
  return { ...result, notes }
}

/** One control-rate entry point shared by the renderer, linked MIDI,
 * external output and SMF. A resolved song no longer contains live chains. */
export function realizeNoteChains(song: Song): Song {
  if (!song.tracks.some((t) => t.clips.some((c) => c.kind === 'midi' && c.noteChain))) return song
  const library = grooveLibrary(song.grooves)
  const budget = { notes: 0, work: 0 }
  return {
    ...song,
    tracks: song.tracks.map((t) => {
      if (!t.clips.some((c) => c.kind === 'midi' && c.noteChain)) return t
      return {
        ...t,
        clips: t.clips.map((c) => {
          if (c.kind !== 'midi' || !c.noteChain) return c
          if (c.muted) {
            const { noteChain: _chain, ...source } = c
            return source
          }
          return realizePart(c, library, budget)
        }),
      }
    }),
  }
}
