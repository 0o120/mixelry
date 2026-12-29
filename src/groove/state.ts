import type { Clip, MidiClip, Song } from '../model'

export type GrooveSlot = { ticks: number; velocity: number; hits: number }
export type GrooveTemplate = {
  id: string
  name: string
  source: 'midi' | 'audio'
  stepTicks: number
  slots: GrooveSlot[]
  depth: number
}
export type NoteStep = { bypass?: boolean } & (
  | { type: 'groove'; templateId: string; timing: number; velocity: number }
  | { type: 'quantize'; stepTicks: number; strength: number }
  | { type: 'swing'; stepTicks: number; amount: number }
  | { type: 'humanize'; timing: number; velocity: number }
  | { type: 'transpose'; semitones: number }
  | { type: 'chord'; intervals: number[] }
  | { type: 'ratchet'; count: number }
  | {
      type: 'arpeggio'
      stepTicks: number
      gate: number
      direction: 'up' | 'down' | 'bounce'
      octaves: number
    }
  | { type: 'echo'; stepTicks: number; count: number; decay: number }
)
export type NoteChain = { seed: number; bypass?: boolean; steps: NoteStep[] }
export const MAX_TEMPLATES = 256
export const MAX_STEPS = 16
export const MAX_SLOTS = 256
export const MAX_NOTES = 262_144
export const MAX_OPERATIONS = 8_000_000
export type NoteBudget = { notes: number; work: number }

/** A knob at zero must preserve fractional notes and source ordering. */
export function enabled(step: NoteStep, library: Map<string, GrooveTemplate>) {
  if (step.bypass) return false
  switch (step.type) {
    case 'groove':
      return !!library.get(step.templateId)?.depth && !!(step.timing || step.velocity)
    case 'quantize':
      return step.strength !== 0
    case 'swing':
      return step.amount !== 0
    case 'humanize':
      return !!(step.timing || step.velocity)
    case 'transpose':
      return step.semitones !== 0
    case 'echo':
      return step.decay !== 0
    default:
      return true
  }
}

const bounded = (n: number, min = 0, max = 1) => Number.isFinite(n) && n >= min && n <= max
const whole = (n: number, min: number, max: number) => Number.isSafeInteger(n) && bounded(n, min, max)
const grid = (n: number) => whole(n, 1, 15360)
function valid(ok: unknown, name: string): asserts ok {
  if (!ok) throw Error('Invalid groove or note chain (' + name + ').')
}
function object(v: unknown) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function text(v: string) {
  return typeof v === 'string' && v.trim().length && v.length <= 256 && !v.includes('\0')
}

export function grooveLibrary(templates: GrooveTemplate[] | undefined) {
  const entries = new Map<string, GrooveTemplate>()
  if (templates === undefined) return entries
  valid(Array.isArray(templates) && templates.length <= MAX_TEMPLATES, 'template library')
  for (const template of templates) {
    valid(
      object(template) && text(template.id) && !entries.has(template.id) && text(template.name),
      'name or ID',
    )
    valid(
      (template.source === 'audio' || template.source === 'midi') &&
        grid(template.stepTicks) &&
        bounded(template.depth),
      'template settings',
    )
    valid(
      Array.isArray(template.slots) && template.slots.length >= 1 && template.slots.length <= MAX_SLOTS,
      'slot count',
    )
    const half = template.stepTicks / 2
    let hits = 0
    for (const point of template.slots) {
      valid(
        object(point) &&
          bounded(point.ticks, -half, half) &&
          whole(point.hits, 0, 10_000_000) &&
          whole(point.velocity, point.hits ? 1 : 0, 127),
        'slot timing or velocity',
      )
      hits += point.hits
    }
    valid(hits > 0, 'empty template')
    entries.set(template.id, template)
  }
  return entries
}

/** Validate references and bound expansion without generating any notes.
 * The render path also checks the actual aggregate size before allocation. */
export function validateChain(chain: NoteChain, library: Map<string, GrooveTemplate>, clip: MidiClip) {
  valid(
    object(chain) &&
      whole(chain.seed, 0, 0xffffffff) &&
      (chain.bypass === undefined || typeof chain.bypass === 'boolean'),
    'seed or bypass',
  )
  valid(Array.isArray(chain.steps) && chain.steps.length <= MAX_STEPS, 'step count')
  let n = clip.notes.length
  let work = 0
  for (const step of chain.steps) {
    valid(object(step) && (step.bypass === undefined || typeof step.bypass === 'boolean'), 'step bypass')
    const active = !chain.bypass && enabled(step, library) && n > 0
    if (active && n > MAX_NOTES) throw Error('Split this part before applying a note chain.')
    if (active) work += n
    switch (step.type) {
      case 'groove':
        valid(
          library.has(step.templateId) && bounded(step.timing) && bounded(step.velocity),
          'template reference or mix',
        )
        break
      case 'quantize':
        valid(grid(step.stepTicks) && bounded(step.strength), 'quantize')
        break
      case 'swing':
        valid(grid(step.stepTicks) && bounded(step.amount, -0.95, 0.95), 'swing')
        break
      case 'humanize':
        valid(bounded(step.timing, 0, 3840) && whole(step.velocity, 0, 126), 'humanize')
        break
      case 'transpose':
        valid(whole(step.semitones, -127, 127), 'transpose')
        break
      case 'ratchet':
        valid(whole(step.count, 2, 16), 'ratchet')
        if (active) n *= step.count
        break
      case 'chord':
        valid(
          Array.isArray(step.intervals) &&
            step.intervals.length >= 1 &&
            step.intervals.length <= 8 &&
            step.intervals.every((v) => whole(v, -48, 48) && v !== 0) &&
            new Set(step.intervals).size === step.intervals.length,
          'chord intervals',
        )
        if (active) n *= step.intervals.length + 1
        break
      case 'arpeggio':
        valid(
          grid(step.stepTicks) &&
            bounded(step.gate, 0.01, 1) &&
            ['up', 'down', 'bounce'].includes(step.direction) &&
            whole(step.octaves, 1, 4),
          'arpeggio',
        )
        if (active) n = Math.ceil(clip.lengthTicks / step.stepTicks)
        break
      case 'echo':
        valid(grid(step.stepTicks) && whole(step.count, 1, 16) && bounded(step.decay), 'echo')
        if (active) n *= step.count + 1
        break
      default:
        throw Error('Unsupported note-chain operation.')
    }
    if (active) {
      work += n
      if (n > MAX_NOTES || work > MAX_OPERATIONS)
        throw Error('The note chain could create too many events. Reduce the repeat count or split the part.')
    }
  }
  return { notes: work ? n : 0, work }
}

export function reserve(budget: NoteBudget, estimate: NoteBudget) {
  budget.notes += estimate.notes
  budget.work += estimate.work
  if (budget.notes > MAX_NOTES || budget.work > MAX_OPERATIONS)
    throw Error('The active note chains are too large. Print a part or bypass a generator.')
}

export function validateGrooves(song: Song) {
  const library = grooveLibrary(song.grooves)
  function scan(clips: Clip[], budget?: NoteBudget) {
    for (const clip of clips) {
      if (clip.kind !== 'midi') continue
      if (clip.noteChain === undefined) continue
      const size = validateChain(clip.noteChain, library, clip)
      if (budget && !clip.muted) reserve(budget, size)
    }
  }
  const active = { notes: 0, work: 0 }
  for (const track of song.tracks) {
    scan(track.clips, active)
    if (track.frozen) scan(track.frozen.clips)
    for (const playlist of track.playlists ?? []) scan(playlist.clips)
  }
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) scan(cell.clips)
}
