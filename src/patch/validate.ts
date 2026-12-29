import { targets } from '../automation'
import { newProject } from '../domain'
import { effectSpecs, type Parameter } from '../engine/effect-core'
import { instrumentSpecs } from '../engine/instruments'
import { MAX_PCM_BYTES, RESIDENT_BYTES, validateLayout } from '../media/common'
import type { Effect, Instrument } from '../model'
import { pluginVersion, runtimeState } from '../processor-state'
import { checkJSON, record, validateProject } from '../storage/validate'
import { graph, patchSong, samples, type Patch } from './graph'
import {
  MAX_BYTES,
  MAX_CHANNELS,
  MAX_EFFECTS,
  MAX_FILES,
  MAX_LAYERS,
  MAX_MACROS,
  MAX_TARGETS,
  patchCheck as check,
  validName,
} from './state'

function fields(value: unknown, names: string) {
  const allowed = names.split(' ')
  check(
    record(value) && Object.keys(value).every((k) => allowed.includes(k)),
    'Unsupported or unsafe patch field.',
  )
}
function device(node: Instrument | Effect, spec: Record<string, { params: Record<string, Parameter> }>) {
  check(Object.hasOwn(spec, node.type), 'Unknown built-in device ' + node.type + '.')
  const current = runtimeState(node)
  check(
    current && (node.stateVersion === undefined || pluginVersion(node.type) !== undefined),
    'Unsupported device version for ' + node.type + '.',
  )
  const params = spec[node.type].params
  for (const [key, value] of Object.entries(current.params)) {
    const meta = params[key]
    check(
      Object.hasOwn(params, key) && value >= meta.min && value <= meta.max,
      'Unsupported ' + node.type + ' setting ' + key + '.',
    )
  }
}

/** A patch is data for known local processors. This validator also runs
 * on export so an incompatible rack fails before the file leaves the app. */
export function validatePatch(value: unknown): asserts value is Patch {
  checkJSON(value)
  fields(value, 'format version tracks root bundled assets')
  const p = value as Patch
  check(
    p.format === 'mixelry.patch' && p.version === 1 && typeof p.bundled === 'boolean',
    'Unsupported playable patch file.',
  )
  check(
    Array.isArray(p.tracks) && p.tracks.length > 0 && p.tracks.length <= MAX_CHANNELS,
    'Choose a patch with 1 to 32 channels.',
  )
  check(
    record(p.assets) && Object.keys(p.assets).length <= MAX_FILES,
    'A patch supports up to 512 source files.',
  )
  let bytes = 0,
    decoded = 0
  for (const file of Object.values(p.assets)) {
    fields(file, 'id name rate frames channels codec size bits metadata incomplete')
    check(Number.isSafeInteger(file.size) && file.size > 0 && file.channels > 0, 'Invalid source file shape.')
    validateLayout(file.rate, file.channels)
    check(!file.metadata?.pictureKind, 'Bounce video sound to a separate audio file before saving a patch.')
    const amount = file.frames * file.channels * 4
    check(
      amount <= RESIDENT_BYTES,
      'Bounce a shorter sample for ' + file.name + '. Sampler files must fit in memory.',
    )
    decoded += amount
    bytes += file.size
  }
  check(bytes <= MAX_BYTES, 'This patch needs more than 192 MiB of original media. Choose smaller samples.')
  check(decoded <= MAX_PCM_BYTES, 'This patch exceeds 512 MiB of decoded sample data.')
  for (const t of p.tracks) {
    fields(
      t,
      'id name kind color clips instrument effects sends macros midiInput output muted solo soloSafe pan panMode panLaw panRight gainDb trimDb width polarity patch automation',
    )
    check(
      t.solo === false && Array.isArray(t.clips) && !t.clips.length,
      'A patch cannot include performances or solo states.',
    )
    check(
      Array.isArray(t.effects) &&
        Array.isArray(t.sends) &&
        Array.isArray(t.automation) &&
        t.effects.length <= MAX_EFFECTS &&
        t.sends.length <= MAX_CHANNELS &&
        t.automation.length <= MAX_TARGETS,
      'Too many devices or controls.',
    )
  }
  check(p.tracks[0].id === p.root && p.tracks[0].patch, 'Missing root patch settings.')
  const project = newProject(patchSong(p))
  project.assets = p.assets
  validateProject(project)
  let effects = 0,
    layers = 0,
    macros = 0,
    destinations = 0,
    zones = 0
  function instrument(inst: Instrument) {
    check(++layers <= MAX_LAYERS, 'A patch supports up to 32 instrument layers in total.')
    fields(inst, 'type params layers zones outputs assetId stateVersion techniques')
    device(inst, instrumentSpecs)
    if (inst.type === 'sampler')
      check(inst.assetId || inst.zones?.length, 'A sampler has no playable sample.')
    else check(!inst.assetId && !inst.zones?.length, 'Only a sampler can reference samples.')
    for (const zone of inst.zones ?? []) {
      check(++zones <= 4096, 'Too many sample zones.')
      fields(
        zone,
        'assetId root low high channel channelRight tune pan minVelocity maxVelocity offset end loopStart loopEnd group gainDb roundRobin',
      )
    }
    if (inst.techniques) {
      fields(inst.techniques, 'active libraries')
      for (const library of inst.techniques.libraries) {
        fields(library, 'id name rules')
        for (const rule of library.rules)
          fields(
            rule,
            rule.type === 'key'
              ? 'type name channel pitch velocity leadTicks gateTicks'
              : rule.type === 'cc'
                ? 'type name channel cc value leadTicks'
                : 'type name channel',
          )
      }
    }
    for (const layer of inst.layers ?? []) instrument(layer)
  }
  for (const t of p.tracks) {
    if (t.patch) {
      fields(t.patch, 'name columns pressure')
      if (t.patch.pressure) fields(t.patch.pressure, 'gainDb brightness')
    }
    if (t.kind === 'instrument') check(t.instrument, 'An instrument channel has no instrument.')
    else check(!t.instrument, 'The patch includes an instrument on a non-instrument channel.')
    if (t.instrument) instrument(t.instrument)
    for (const e of t.effects) {
      check(++effects <= MAX_EFFECTS, 'A patch supports up to 128 effects.')
      fields(e, 'id type enabled params stateVersion locked wet parallel sidechain assetId safeBypass')
      check(!e.safeBypass, 'Resolve unavailable inserts before packaging this rack.')
      check(
        !e.assetId || e.type === 'convolution',
        'Only a convolution insert can reference an impulse file.',
      )
      device(e, effectSpecs)
    }
    for (const s of t.sends) fields(s, 'to db pre')
    if (t.midiInput) {
      fields(t.midiInput, 'trackId transpose velocity channel generator')
      if (t.midiInput.generator)
        fields(t.midiInput.generator, 'mode stepTicks gate octaves repeats decay intervals')
    }
    const parameters = new Set(targets(t).map((v) => v.param))
    for (const m of t.macros ?? []) {
      fields(m, 'id name value targets')
      check(++macros <= MAX_MACROS && validName(m.name, 128), 'Use up to 64 named controls.')
      const seen = new Set<string>()
      for (const entry of m.targets) {
        fields(entry, 'param amount')
        check(++destinations <= MAX_TARGETS, 'A patch supports up to 256 macro destinations.')
        check(
          !entry.param.startsWith('macro:') &&
            parameters.has(entry.param) &&
            !seen.has(entry.param) &&
            Math.abs(entry.amount) <= 100000,
          'Missing, repeated or unsafe target on ' + m.name + '.',
        )
        seen.add(entry.param)
      }
    }
    const assigned = new Set<string>()
    for (const lane of t.automation) {
      fields(lane, 'param points disabled mod lfo')
      check(
        (lane.lfo || lane.mod) &&
          lane.points.length === 0 &&
          parameters.has(lane.param) &&
          !assigned.has(lane.param),
        'Unknown, repeated or nonportable modulation lane.',
      )
      assigned.add(lane.param)
      if (lane.mod) {
        fields(lane.mod, 'source trackId depth channel cc attack release bipolar')
        check(
          !(lane.mod.source === 'follower' && lane.param.startsWith('instrument:')) &&
            Math.abs(lane.mod.depth) <= 100000,
          'Unsupported instrument modulation or depth.',
        )
      }
      if (lane.lfo) fields(lane.lfo, 'shape depth periodTicks phase')
    }
  }
  const required = samples(p.tracks)
  check(
    required.length === Object.keys(p.assets).length && required.every((key) => Object.hasOwn(p.assets, key)),
    'The patch source list includes missing or unrelated files.',
  )
  check(
    graph(p.tracks, p.root).included.length === p.tracks.length,
    'The patch contains an unrelated channel.',
  )
}
