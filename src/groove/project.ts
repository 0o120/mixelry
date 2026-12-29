import { findClip, id } from '../domain'
import { MeterMap } from '../engine/time'
import type { Clip, MidiClip, Song, Track } from '../model'
import { realizePart } from './realize'
import {
  grooveLibrary,
  MAX_SLOTS,
  MAX_STEPS,
  MAX_TEMPLATES,
  validateGrooves,
  type GrooveSlot,
  type GrooveTemplate,
  type NoteChain,
  type NoteStep,
} from './state'

export type Part = { clip: MidiClip; track: Track }

export function editableParts(song: Song): Part[] {
  const parts: Part[] = []
  for (const track of song.tracks)
    for (const clip of track.clips)
      if (clip.kind === 'midi' && track.kind === 'instrument' && !track.frozen) parts.push({ clip, track })
  return parts
}

function median(values: number[]) {
  if (!values.length) return 0
  values.sort((a, b) => a - b)
  return (values[values.length >> 1] + values[(values.length - 1) >> 1]) / 2
}

/** Measure unprocessed source notes over repeated meter-aware cycles. */
export function measureGroove(clip: MidiClip, meters: Song['meters'], stepTicks: number, bars: number) {
  if (
    !Number.isSafeInteger(stepTicks) ||
    stepTicks < 1 ||
    !Number.isSafeInteger(bars) ||
    bars < 1 ||
    bars > 8
  )
    throw Error('Choose a positive subdivision and one to eight measures.')
  const meter = new MeterMap(meters)
  const bar = meter.position(clip.startTick).bar
  const ticks = meter.tickAt(bar + bars) - meter.tickAt(bar)
  const length = Math.round(ticks / stepTicks)
  if (length < 1 || length > MAX_SLOTS || Math.abs(length * stepTicks - ticks) > 1e-6)
    throw Error('Choose a subdivision that divides the measured meter into up to 256 slots.')
  const bins = Array.from({ length }, () => ({ offsets: [] as number[], velocities: [] as number[] }))
  let seen = false
  for (const n of clip.notes) {
    if (n.tick >= clip.lengthTicks) continue
    const grid = Math.round(n.tick / stepTicks)
    const slot = bins[grid % length]
    slot.offsets.push(n.tick - grid * stepTicks)
    slot.velocities.push(n.velocity)
    seen = true
  }
  if (!seen) throw Error('Play or draw notes in the source part before measuring a groove.')
  return bins.map((b) => ({
    ticks: median(b.offsets),
    velocity: Math.round(median(b.velocities)),
    hits: b.offsets.length,
  }))
}

export function template(
  name: string,
  source: GrooveTemplate['source'],
  stepTicks: number,
  slots: GrooveSlot[],
): GrooveTemplate {
  if (!name.trim()) throw Error('Enter a name for this groove.')
  if (!slots.some((s) => s.hits))
    throw Error('No attacks matched this grid. Check the first beat and subdivision.')
  const value: GrooveTemplate = {
    id: id(),
    name: name.trim().slice(0, 120),
    depth: 1,
    source,
    stepTicks,
    slots,
  }
  grooveLibrary([value])
  return value
}

export function addTemplate(song: Song, entry: GrooveTemplate) {
  const list = (song.grooves ??= [])
  if (list.length >= MAX_TEMPLATES) throw Error('Remove an unused template before saving another.')
  list.push(entry)
}
export function references(song: Song, templateId: string) {
  let total = 0
  const scan = (clips: Clip[]) => {
    for (const c of clips)
      if (
        c.kind === 'midi' &&
        c.noteChain?.steps.some((s) => s.type === 'groove' && s.templateId === templateId)
      )
        total++
  }
  for (const t of song.tracks) {
    scan(t.clips)
    if (t.frozen) scan(t.frozen.clips)
    for (const p of t.playlists ?? []) scan(p.clips)
  }
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) scan(cell.clips)
  return total
}

export function deleteTemplate(song: Song, templateId: string) {
  if (references(song, templateId))
    throw Error(
      'Remove the groove from every assigned part first, including playlists, frozen parts and live cells.',
    )
  song.grooves = song.grooves?.filter((p) => p.id !== templateId)
  if (!song.grooves?.length) delete song.grooves
}

export function newStep(type: Exclude<NoteStep['type'], 'groove'>): NoteStep {
  switch (type) {
    case 'quantize':
      return { type, stepTicks: 240, strength: 0.8 }
    case 'swing':
      return { type, stepTicks: 240, amount: 0.2 }
    case 'humanize':
      return { type, timing: 12, velocity: 8 }
    case 'transpose':
      return { type, semitones: 12 }
    case 'chord':
      return { type, intervals: [4, 7] }
    case 'ratchet':
      return { type, count: 2 }
    case 'arpeggio':
      return { type, stepTicks: 240, gate: 0.92, direction: 'up', octaves: 1 }
    case 'echo':
      return { type, stepTicks: 480, count: 2, decay: 0.66 }
  }
}

export function editChain(song: Song, key: string, fn: (chain: NoteChain) => void) {
  const ref = findClip(song, key)
  if (!ref || ref.clip.kind !== 'midi' || ref.track.locked || ref.track.frozen)
    throw Error('Choose an unlocked MIDI part.')
  const c = ref.clip
  fn((c.noteChain ??= { seed: 1, steps: [] }))
  if (c.noteChain.steps.length > MAX_STEPS)
    throw Error('Keep the chain to 16 steps or print this part first.')
  if (!c.noteChain.steps.length) delete c.noteChain
}

/** Only the template ID is shared. Each assignment owns its blend values. */
export function assignGroove(song: Song, keys: string[], templateId: string, timing = 1, velocity = 1) {
  if (!keys.length) throw Error('Select one or more MIDI parts.')
  if (!song.grooves?.some((t) => t.id === templateId)) throw Error('Choose an existing groove.')
  for (const key of new Set(keys))
    editChain(song, key, (chain) => {
      const existing = chain.steps.findIndex((s) => s.type === 'groove' && s.templateId === templateId)
      const step: NoteStep = { type: 'groove', templateId, timing, velocity }
      if (existing < 0) chain.steps.push(step)
    })
  validateGrooves(song)
}

/** Committing a preview keeps the original muted in its own part. The
 * rendered part has neither the generator nor stale trim/variation data. */
export function printedPart(song: Song, clip: MidiClip): MidiClip {
  const result = realizePart(clip, grooveLibrary(song.grooves))
  if (!result.notes.length) throw Error('The chain produces no playable notes.')
  const {
    noteChain: _chain,
    group: _group,
    midiWindow: _window,
    variations: _variations,
    patternName: _pattern,
    ...part
  } = result
  return structuredClone({ ...part, id: id(), muted: false, name: clip.name.slice(0, 116) + ' · printed' })
}
export function insertPrint(song: Song, sourceId: string, printed: MidiClip) {
  const owner = findClip(song, sourceId)
  if (!owner || owner.clip.kind !== 'midi' || owner.track.locked || owner.track.frozen)
    throw Error('Unlock the original MIDI part.')
  const index = owner.track.clips.findIndex((c) => c.id === sourceId)
  owner.clip.muted = true
  owner.track.clips.splice(index + 1, 0, printed)
}
