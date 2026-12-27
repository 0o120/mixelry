import type { Control, Parameter, Processor, Stereo } from './effect-core'
import { bound, cycleAt } from './math'
import { preparePhase } from './bandlimit'

/** Trusted, statically linked extension interface. Project data contains
 * stable IDs and numbers only. No script, module or URL is loaded from it.
 * The same implementation is imported into the worklet and render worker. */
export const PLUGIN_API = 1
export type PluginParameter = Parameter & { rate: 'sample' | 'block' | 'static' }
export type PluginState = { id: string; version: number; params: Record<string, number> }
export type PluginPreset = { name: string; params: Record<string, number> }
type Contract = {
  api: 1
  id: string
  version: number
  name: string
  category: string
  offline: true
  latencySamples: number
  tailSamples: number
  params: Record<string, PluginParameter>
  presets: PluginPreset[]
  migrate(state: PluginState): PluginState
}
export type EffectPlugin = Contract & {
  kind: 'effect'
  buses: { input: 2; output: 2; sidechain: 0 | 2 }
  wet: number
  prepare(context: {
    id: string
    sampleRate: number
    wet: number
    controls: Record<string, Control>
  }): Processor
}
/** The host supplies sample-stamped note phase, pitch increments, voice
 * stealing, controller chase, envelopes and output-bus routing. */
export type VoiceProcessor = {
  process(phase: number, increment: number, ageSeconds: number, timbre: number): number
  reset(): void
}
export type InstrumentPlugin = Contract & {
  kind: 'instrument'
  buses: { input: 0; output: 2; sidechain: 0 }
  prepare(context: { sampleRate: number; params: Record<string, number> }): VoiceProcessor
}
export type LocalPlugin = EffectPlugin | InstrumentPlugin

class Tremolo implements Processor {
  readonly type = 'tremolo'
  readonly latency = 0
  readonly tail = 0
  readonly id: string
  readonly rate: number
  readonly wet: number
  readonly controls: Record<string, Control>
  reduction = 0
  private phase = NaN
  constructor(context: Parameters<EffectPlugin['prepare']>[0]) {
    this.id = context.id
    this.rate = context.sampleRate
    this.wet = context.wet
    this.controls = context.controls
  }
  reset() {
    this.phase = NaN
  }
  inherit(prior: Processor) {
    if (prior instanceof Tremolo) this.phase = prior.phase
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, count: number, frame: number, step: number) {
    const c = this.controls,
      tau = Math.PI * 2
    if (!Number.isFinite(this.phase))
      this.phase = c.rate.lane?.activeAt(frame) ? 0 : cycleAt(frame, step, c.rate.base / this.rate)
    for (let i = 0; i < count; i++) {
      const t = frame + i * step
      const phase = this.phase * tau
      const depth = this.wet * c.depth.at(t) * 0.5
      l[i] *= 1 + depth * (Math.cos(phase) - 1)
      r[i] *= 1 + depth * (Math.cos(phase + c.spread.at(t) * Math.PI) - 1)
      this.phase += c.rate.at(t) / this.rate
      this.phase -= Math.floor(this.phase)
    }
  }
}

export const tremolo: EffectPlugin = {
  api: 1,
  id: 'tremolo',
  version: 1,
  kind: 'effect',
  name: 'Stereo tremolo',
  category: 'Movement',
  offline: true,
  buses: { input: 2, output: 2, sidechain: 0 },
  wet: 1,
  latencySamples: 0,
  tailSamples: 0,
  params: {
    rate: { name: 'Rate', unit: 'Hz', min: 0.05, max: 24, default: 4, step: 0.01, rate: 'sample', log: true },
    depth: { name: 'Depth', unit: '', min: 0, max: 1, default: 0.52, step: 0.01, rate: 'sample' },
    spread: { name: 'Stereo offset', unit: '×π', min: 0, max: 1, default: 0, step: 0.01, rate: 'sample' },
  },
  presets: [
    { name: 'Pulse', params: { rate: 4, depth: 0.84, spread: 0 } },
    { name: 'Alternating channels', params: { rate: 1.25, depth: 1, spread: 1 } },
  ],
  migrate(state) {
    if (state.version === 0 && state.params.depthPercent !== undefined) {
      return { id: state.id, version: 1, params: { ...state.params, depth: state.params.depthPercent / 100 } }
    }
    return state
  },
  prepare: (context) => new Tremolo(context),
}

export const phaseSynth: InstrumentPlugin = {
  api: 1,
  id: 'phase',
  version: 1,
  kind: 'instrument',
  name: 'Vector phase',
  category: 'Synth',
  offline: true,
  buses: { input: 0, output: 2, sidechain: 0 },
  latencySamples: 0,
  tailSamples: 0,
  params: {
    skew: {
      name: 'Phase skew',
      unit: '',
      min: 0.1,
      max: 0.9,
      default: 0.32,
      step: 0.01,
      rate: 'static',
      static: true,
    },
    color: {
      name: 'Overtone',
      unit: '',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      rate: 'static',
      static: true,
    },
  },
  presets: [
    { name: 'Cut glass', params: { skew: 0.27, color: 0.84 } },
    { name: 'Soft brass', params: { skew: 0.47, color: 0.28 } },
  ],
  migrate(state) {
    if (state.version === 0)
      return { ...state, version: 1, params: { ...state.params, color: state.params.tone ?? 0.45 } }
    return state
  },
  prepare({ params }) {
    const skew = bound(params.skew ?? 0.32, 0.1, 0.9)
    const shape = preparePhase(skew)
    const amount = bound(params.color ?? 0.45, 0, 1)
    return {
      // Analytic phase allows exact note chase without voice-local memory.
      reset() {},
      process(phase, increment, age, timbre) {
        const color = bound(amount + timbre, 0, 1) * Math.exp(-age * 2.4) * bound(1 - increment * 6, 0, 1)
        const aliasGuard = bound(1 - 4 * increment, 0, 1)
        return (
          Math.sin(phase * 2 * Math.PI) * (1 - aliasGuard) + aliasGuard * shape.value(phase, increment, color)
        )
      },
    }
  },
}

export const localPlugins: readonly LocalPlugin[] = [tremolo, phaseSynth]
export function serializePlugin(module: LocalPlugin, params: Record<string, number>): PluginState {
  const output: Record<string, number> = {}
  for (const [key, field] of Object.entries(module.params)) {
    const value = params[key] ?? field.default
    if (!Number.isFinite(value)) throw new Error('Invalid parameter ' + key)
    output[key] = bound(value, field.min, field.max)
  }
  return { id: module.id, version: module.version, params: output }
}
export function restorePlugin(state: PluginState) {
  const module = localPlugins.find((p) => p.id === state.id)
  if (module && state.version <= module.version) {
    const next = module.migrate(state)
    if (next.id === module.id && next.version === module.version)
      return { module, state: serializePlugin(module, next.params) }
  }
  return { module: undefined, state }
}
