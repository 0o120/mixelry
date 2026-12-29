import type { Clip, Instrument, Note, Song } from '../model'

/** A named technique is musical intent. Hardware choices and output
 * authorization are deliberately outside these portable definitions. */
export type TechniqueRule =
  | {
      name: string
      type: 'key'
      pitch: number
      velocity: number
      channel?: number
      leadTicks: number
      gateTicks: number
    }
  | { name: string; type: 'cc'; cc: number; value: number; channel?: number; leadTicks: number }
  | { name: string; type: 'channel'; channel: number }
export type TechniqueLibrary = { id: string; name: string; rules: TechniqueRule[] }
export type TechniqueMap = { active?: string; libraries: TechniqueLibrary[] }

export const MAX_LIBRARIES = 64
export const MAX_RULES = 128
export const MAX_TECHNIQUE_EVENTS = 262_144
export const intent = (value: string) => value.trim().normalize('NFC').toLowerCase()
export const validTechnique = (name: string) =>
  typeof name === 'string' &&
  name.trim().length > 0 &&
  name.length <= 64 &&
  Array.from(name).every((c) => c.charCodeAt(0) >= 32)

const whole = (n: number, max: number, min = 0) => Number.isSafeInteger(n) && n >= min && n <= max
function valid(ok: unknown, field: string): asserts ok {
  if (!ok) throw Error('Invalid articulation data (' + field + ').')
}
export function validateRule(rule: TechniqueRule) {
  valid(rule && typeof rule === 'object' && validTechnique(rule.name), 'technique name')
  valid((rule.type !== 'channel' && rule.channel === undefined) || whole(rule.channel!, 15), 'channel')
  if (rule.type === 'channel') return
  valid(whole(rule.leadTicks, 3840), 'trigger lead')
  if (rule.type === 'key')
    valid(
      whole(rule.pitch, 127) && whole(rule.velocity, 127, 1) && whole(rule.gateTicks, 960, 1),
      'switch key',
    )
  else valid(rule.type === 'cc' && whole(rule.cc, 119) && whole(rule.value, 127), 'controller')
}
export function validateTable(table: TechniqueMap) {
  valid(
    table &&
      typeof table === 'object' &&
      Array.isArray(table.libraries) &&
      table.libraries.length <= MAX_LIBRARIES,
    'library limit',
  )
  const ids = new Set<string>()
  for (const lib of table.libraries) {
    valid(
      lib &&
        typeof lib === 'object' &&
        validTechnique(lib.id) &&
        !ids.has(lib.id) &&
        validTechnique(lib.name),
      'library identity',
    )
    ids.add(lib.id)
    valid(Array.isArray(lib.rules) && lib.rules.length <= MAX_RULES, 'mapping limit')
    const names = new Set<string>()
    for (const rule of lib.rules) {
      validateRule(rule)
      const key = intent(rule.name)
      valid(!names.has(key), 'duplicate technique')
      names.add(key)
    }
  }
  valid(table.active === undefined || ids.has(table.active), 'selected library')
}

export function validateArticulations(song: Song) {
  function note(n: Note & { technique?: string }) {
    if (n.technique !== undefined) valid(validTechnique(n.technique), 'note technique')
  }
  function walk(instrument?: Instrument & { techniques?: TechniqueMap }, depth = 0) {
    if (!instrument) return
    valid(depth <= 8, 'instrument layer depth')
    if (instrument.techniques !== undefined) validateTable(instrument.techniques)
    for (const layer of instrument.layers ?? []) walk(layer, depth + 1)
  }
  function scan(clips: Clip[]) {
    for (const clip of clips) {
      if (clip.kind !== 'midi') continue
      for (const n of clip.notes) note(n)
      for (const hidden of clip.midiWindow?.active?.notes ?? []) note(hidden.note)
      for (const p of clip.variations ?? []) {
        for (const n of p.notes) note(n)
        for (const hidden of p.midiHidden?.notes ?? []) note(hidden.note)
      }
    }
  }
  for (const t of song.tracks) {
    scan(t.clips)
    walk(t.instrument)
    if (t.frozen) {
      scan(t.frozen.clips)
      walk(t.frozen.instrument)
    }
    for (const p of t.playlists ?? []) scan(p.clips)
  }
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) scan(cell.clips)
}
