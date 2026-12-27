import { fx, id } from './domain'
import { effectSpecs } from './engine/effect-core'
import { runtimeState, pluginVersion } from './processor-state'
import type { Effect, Macro, Track } from './model'

/** Only static built-in insert data can enter a rack. Address the effects
 * locally so importing twice can never share automation or branch IDs. */
export type RackPreset = {
  format: 'mixelry.rack'
  version: 1
  name: string
  effects: Effect[]
  macros: Macro[]
}
export const MAX_RACK_BYTES = 1024 * 1024
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const between = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const text = (v: unknown, max = 128): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max
function normalize(data: unknown, source: 'track' | 'library' | 'file', fresh = false): RackPreset {
  const strict = source === 'file'
  const wrong = 'This is not a supported mixelry rack.'
  check(record(data) && text(data.name, 64), wrong)
  if (strict || data.format !== undefined) check(data.format === 'mixelry.rack' && data.version === 1, wrong)
  if (strict)
    check(
      Object.keys(data).every((k) => ['format', 'version', 'name', 'effects', 'macros'].includes(k)),
      wrong,
    )
  check(
    Array.isArray(data.effects) && data.effects.length > 0 && data.effects.length <= 128,
    'Choose a rack with 1 to 128 inserts.',
  )
  const effects: Effect[] = []
  const old = new Set<string>()
  const aliases = new Map<string, string>()
  let group = 0
  for (const [i, item] of data.effects.entries()) {
    check(
      record(item) && text(item.type) && Object.hasOwn(effectSpecs, item.type),
      'Unknown insert at position ' + (i + 1) + '. Resolve the processor before saving this rack.',
    )
    check(!item.assetId, 'An insert depends on media. Save a full project to include its source.')
    if (strict) {
      check(
        Object.keys(item).every((k) =>
          ['id', 'type', 'enabled', 'params', 'stateVersion', 'wet', 'locked', 'parallel'].includes(k),
        ),
        wrong,
      )
    }
    check(
      text(item.id, 160) && !old.has(item.id) && record(item.params) && typeof item.enabled === 'boolean',
      wrong,
    )
    old.add(item.id)
    check(item.locked === undefined || typeof item.locked === 'boolean', wrong)
    check(!item.safeBypass, 'Restore disabled inserts before saving a rack.')
    check(item.parallel === undefined || text(item.parallel, 160), wrong)
    if (item.stateVersion !== undefined)
      check(
        Number.isSafeInteger(item.stateVersion) && pluginVersion(item.type) !== undefined,
        'Unsupported insert state version.',
      )
    const current = runtimeState(item as unknown as Effect)
    check(current, 'Use the processor manager to upgrade this insert first.')
    const spec = effectSpecs[item.type],
      next = fx(item.type)
    next.id = fresh ? next.id : 'insert-' + (i + 1)
    next.enabled = item.enabled
    if (item.locked) next.locked = true
    if (item.wet !== undefined) {
      check(between(item.wet, 0, 1), 'Invalid wet level.')
      next.wet = item.wet
    }
    if (strict)
      check(
        Object.keys(current.params).every((k) => Object.hasOwn(spec.params, k)),
        'Unknown processor parameter.',
      )
    for (const [key, meta] of Object.entries(spec.params)) {
      const v = current.params[key] ?? meta.default
      check(between(v, meta.min, meta.max), 'Invalid ' + meta.name + ' on insert ' + (i + 1) + '.')
      next.params[key] = v
      if (!meta.static) aliases.set('fx:' + item.id + ':' + key, 'fx:' + next.id + ':' + key)
    }
    aliases.set('fx:' + item.id + ':wet', 'fx:' + next.id + ':wet')
    if (item.parallel && i > 0 && data.effects[i - 1].parallel === item.parallel) {
      const prior = effects[i - 1]
      if (!prior.parallel) prior.parallel = fresh ? id() : 'parallel-' + ++group
      next.parallel = prior.parallel
    }
    effects.push(next)
  }
  const controls = data.macros ?? []
  check(Array.isArray(controls) && controls.length <= 128, 'Too many macros.')
  const macros: Macro[] = []
  for (const m of controls) {
    check(
      record(m) &&
        text(m.name) &&
        between(m.value, 0, 1) &&
        Array.isArray(m.targets) &&
        m.targets.length <= 2048,
      'Invalid rack macro.',
    )
    const targets: Macro['targets'] = []
    for (const entry of m.targets) {
      check(
        record(entry) && text(entry.param, 256) && between(entry.amount, -1e12, 1e12),
        'Invalid macro target.',
      )
      const param = aliases.get(entry.param)
      if (param) targets.push({ param, amount: entry.amount })
      else if (source !== 'track') throw Error('Missing or unsupported rack macro target.')
    }
    if (targets.length)
      macros.push({
        id: fresh ? id() : 'macro-' + (macros.length + 1),
        name: m.name,
        value: m.value,
        targets,
      })
  }
  return { format: 'mixelry.rack', version: 1, name: data.name.trim(), effects, macros }
}
export function saveRack(track: Track, name: string) {
  return normalize({ name, effects: track.effects, macros: track.macros }, 'track')
}
export function localRacks(input: unknown) {
  const usable: RackPreset[] = []
  if (Array.isArray(input))
    for (const row of input) {
      try {
        usable.push(normalize(row, 'library'))
      } catch {
        /* An invalid old entry cannot disable the other racks. */
      }
    }
  return usable
}
export function readRack(json: string) {
  check(new TextEncoder().encode(json).length <= MAX_RACK_BYTES, 'Rack files are limited to 1 MiB.')
  let state: unknown
  try {
    state = JSON.parse(json)
  } catch (error) {
    throw Error('The rack file does not contain valid JSON.', { cause: error })
  }
  return normalize(state, 'file')
}
export function appendRack(t: Track, preset: RackPreset) {
  const ready = normalize(preset, 'file', true)
  const used = new Set(t.macros?.map((m) => m.name))
  for (const m of ready.macros) {
    const base = m.name
    for (let n = 2; used.has(m.name); n++) m.name = base + ' ' + n
    used.add(m.name)
    ;(t.macros ??= []).push(m)
  }
  t.effects.push(...ready.effects)
}

export function stage(effects: Effect[], at: number) {
  let start = at,
    end = at + 1
  const key = effects[at]?.parallel
  if (key) {
    while (start > 0 && effects[start - 1].parallel === key) start--
    while (end < effects.length && effects[end].parallel === key) end++
  }
  let locked = false
  for (let i = start; i < end; i++) locked ||= !!effects[i]?.locked
  return { start, end, locked }
}
/** Moving a stage across another stage must never turn the neighbouring
 * parallel paths into a serial chain or reconnect two old group labels. */
export function moveStage(t: Track, index: number, direction: -1 | 1) {
  const effects = t.effects
  const range = stage(effects, index)
  const adjacent = direction < 0 ? range.start - 1 : range.end
  if (!effects[index] || !effects[adjacent]) return
  const other = stage(effects, adjacent)
  check(!range.locked && !other.locked, 'Unlock the adjacent stages before reordering them.')
  const left = direction < 0 ? other : range,
    right = direction < 0 ? range : other
  normalizeBranches(effects)
  const input = effects.slice(right.start, right.end)
  effects.splice(left.start, right.end - left.start, ...input, ...effects.slice(left.start, left.end))
  normalizeBranches(effects)
}
function normalizeBranches(items: Effect[]) {
  const seen = new Set<string>()
  for (let i = 0; i < items.length;) {
    const run = stage(items, i)
    const key = items[i].parallel
    if (key) {
      if (run.end - i === 1) delete items[i].parallel
      else if (seen.has(key)) {
        const fresh = id()
        for (let j = i; j < run.end; j++) items[j].parallel = fresh
      } else seen.add(key)
    }
    i = run.end
  }
}
/** Toggle the connection at one specific boundary. The remainder of both
 * adjoining groups stays connected. */
export function toggleParallel(t: Track, i: number) {
  const a = t.effects
  if (i < 1 || i >= a.length) return
  const before = stage(a, i - 1),
    after = stage(a, i)
  check(!before.locked && !after.locked, 'Unlock the selected stages before changing the branches.')
  const same = before.start === after.start
  const key = same ? id() : (a[i - 1].parallel ?? id())
  if (!same) a[i - 1].parallel = key
  for (let j = i; j < after.end; j++) a[j].parallel = key
  normalizeBranches(a)
}
