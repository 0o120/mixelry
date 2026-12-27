import type { Instrument } from '../model'
import type { Parameter } from './effects'
import { phaseSynth } from './plugins'
import { modalDefaults, modalHost, type ModalType } from './modal'

export type InstrumentSpec = { name: string; category: string; params: Record<string, Parameter> }
export type InstrumentPreset = { id: string; name: string; tags: string[]; instrument: Instrument }

function control(
  name: string,
  unit: string,
  min: number,
  max: number,
  initial: number,
  step: number,
  log = false,
): Parameter {
  return { name, unit, min, max, default: initial, step, log }
}
const envelope = {
  attack: control('Attack', 's', 0.0001, 10, 0.006, 0.0001, true),
  decay: control('Decay', 's', 0.001, 10, 0.25, 0.001, true),
  sustain: control('Sustain', '', 0, 1, 1, 0.01),
  release: control('Release', 's', 0.001, 10, 0.12, 0.001, true),
}
const level = {
  tune: control('Tune', 'ct', -2400, 2400, 0, 1),
  bendRange: control('Bend range', 'st', 0, 96, 2, 1),
  gainDb: control('Gain', 'dB', -48, 12, -15, 0.1),
  voices: control('Polyphony', '', 1, 64, 32, 1),
}
const root = control('Root note', '', 0, 127, 60, 1)
const brightness = control('Brightness', '', 0, 1, 0.56, 0.01)
const detune = control('Spread', 'ct', 0, 50, 8, 0.1)
const vibrato = {
  vibrato: control('Vibrato', 'ct', 0, 100, 0, 0.1),
  rate: control('Rate', 'Hz', 0.1, 15, 5.4, 0.1),
}
const shape = { ...envelope, ...vibrato, ...level }
const wave = control('Waveform', '', 0, 3, 0, 1)
const color = { brightness, ...shape }
function modalControls(type: ModalType): Record<string, Parameter> {
  const p = modalDefaults[type]
  const host = modalHost[type]
  const result: Record<string, Parameter> = {
    brightness,
    ring: control('Decay to −60 dB', 's', 0.1, 18, p.ring, 0.01, true),
    hardness: control(type === 'acoustic' ? 'Pick hardness' : 'Hammer hardness', '', 0, 1, p.hardness, 0.01),
    strike: control(
      type === 'acoustic' ? 'Pick position' : 'Strike position',
      '',
      0.04,
      0.48,
      p.strike,
      0.001,
    ),
    damping: control('Overtone damping', '', 0, 1, p.damping, 0.01),
    body: control('Body resonance', '', 0, 1, p.body, 0.01),
    spread: control('Unison spread', 'ct', 0, 12, p.spread, 0.1),
    ...envelope,
    attack: { ...envelope.attack, default: host.attack },
    release: { ...envelope.release, default: host.release },
    ...level,
    gainDb: { ...level.gainDb, default: host.gainDb },
    voices: { ...level.voices, default: host.voices },
  }
  if ('stiffness' in p) result.stiffness = control('String stiffness', '', 0, 0.004, p.stiffness, 0.000005)
  else result.harmonicity = control('Harmonicity', '', 0, 1, p.harmonicity, 0.01)
  return result
}
export const instrumentSpecs: Record<string, InstrumentSpec> = {
  [phaseSynth.id]: {
    name: phaseSynth.name,
    category: phaseSynth.category,
    params: { ...phaseSynth.params, ...shape },
  },
  synth: {
    name: 'Prism',
    category: 'Synth',
    params: { wave, cutoff: control('Cutoff', 'Hz', 30, 20000, 20000, 1, true), ...shape },
  },
  analog: {
    name: 'Cascade',
    category: 'Synth',
    params: {
      wave: { ...wave, default: 1 },
      detune,
      sub: control('Sub oscillator', '', 0, 1, 0.2, 0.01),
      cutoff: control('Cutoff', 'Hz', 30, 20000, 1250, 1, true),
      resonance: control('Resonance', '', 0, 1, 0.28, 0.01),
      drive: control('Filter drive', 'dB', 0, 24, 4, 0.1),
      filterEnv: control('Filter envelope', 'st', -48, 60, 18, 1),
      filterDecay: control('Filter decay', 's', 0.01, 5, 0.32, 0.01, true),
      keyTrack: control('Key tracking', '', 0, 1, 0.4, 0.01),
      glide: control('Mono glide', 's', 0, 1, 0, 0.001),
      ...shape,
    },
  },
  fm: {
    name: 'Orbit FM',
    category: 'Synth',
    params: {
      ratio: control('Ratio', '×', 0.25, 8, 2, 0.01),
      index: control('Index', '', 0, 8, 1.5, 0.01),
      ...shape,
    },
  },
  wavetable: { name: 'Glass table', category: 'Synth', params: { brightness, detune, ...shape } },
  organ: {
    name: 'Rotor organ',
    category: 'Keys',
    params: {
      sub: control('16′', '', 0, 1, 0.28, 0.01),
      second: control('4′', '', 0, 1, 0.55, 0.01),
      third: control('2⅔′', '', 0, 1, 0.3, 0.01),
      ...color,
    },
  },
  keys: { name: 'Tine keys', category: 'Keys', params: color },
  piano: { name: 'Grand piano', category: 'Keys', params: modalControls('piano') },
  acoustic: { name: 'Acoustic string', category: 'Strings', params: modalControls('acoustic') },
  mallet: { name: 'Tuned bars', category: 'Percussion', params: modalControls('mallet') },
  bass: { name: 'Sub bass', category: 'Bass', params: color },
  pluck: { name: 'Plucked string', category: 'Strings', params: color },
  strings: { name: 'Ensemble', category: 'Strings', params: { detune, ...color } },
  reed: { name: 'Reed', category: 'Winds', params: color },
  brass: { name: 'Brass', category: 'Winds', params: color },
  drums: {
    name: 'Studio drums',
    category: 'Percussion',
    params: {
      decay: control('Decay', '×', 0.25, 3, 1, 0.01),
      ...level,
      gainDb: { ...level.gainDb, default: -5 },
    },
  },
  sampler: {
    name: 'Sampler',
    category: 'Sampler',
    params: {
      root,
      oneShot: control('One shot', '', 0, 1, 0, 1),
      ...envelope,
      attack: { ...envelope.attack, default: 0, min: 0, log: false },
      ...level,
      gainDb: { ...level.gainDb, default: -3 },
    },
  },
}

export const drumPads = [
  { pitch: 36, name: 'Kick', group: 'Kick' },
  { pitch: 38, name: 'Snare', group: 'Snare' },
  { pitch: 42, name: 'Closed hat', group: 'Hats' },
  { pitch: 46, name: 'Open hat', group: 'Hats' },
  { pitch: 37, name: 'Rim', group: 'Snare' },
  { pitch: 39, name: 'Clap', group: 'Snare' },
  { pitch: 44, name: 'Pedal hat', group: 'Hats' },
  { pitch: 49, name: 'Crash', group: 'Cymbals' },
  { pitch: 41, name: 'Floor tom', group: 'Toms' },
  { pitch: 45, name: 'Low tom', group: 'Toms' },
  { pitch: 47, name: 'Mid tom', group: 'Toms' },
  { pitch: 50, name: 'High tom', group: 'Toms' },
  { pitch: 51, name: 'Ride', group: 'Cymbals' },
  { pitch: 54, name: 'Tambourine', group: 'Aux' },
  { pitch: 56, name: 'Cowbell', group: 'Aux' },
  { pitch: 70, name: 'Shaker', group: 'Aux' },
]

function defaults(type: string): Record<string, number> {
  const spec = instrumentSpecs[type]
  if (!Object.hasOwn(instrumentSpecs, type)) throw new Error('No bundled instrument named ' + type)
  return Object.fromEntries(Object.entries(spec.params).map(([key, info]) => [key, info.default]))
}
function preset(
  id: string,
  name: string,
  type: string,
  tags: string,
  params: Record<string, number>,
): InstrumentPreset {
  const instrument: Instrument = { type, params: { ...defaults(type), ...params } }
  if (type === phaseSynth.id) instrument.stateVersion = phaseSynth.version
  return { id, name, tags: tags.split(' '), instrument }
}

/** Original synthesis recipes. No samples, melodies or external dependencies. */
export const instrumentPresets = [
  preset('ember', 'Ember bass', 'analog', 'bass warm', {
    cutoff: 430,
    drive: 7,
    resonance: 0.38,
    sub: 0.46,
    release: 0.09,
  }),
  preset('arc', 'Arc pulse', 'analog', 'lead bright', {
    wave: 2,
    cutoff: 2200,
    resonance: 0.5,
    filterEnv: -22,
    filterDecay: 0.18,
    vibrato: 7,
  }),
  preset('mist', 'Mist pad', 'analog', 'pad warm', {
    cutoff: 3200,
    detune: 17,
    attack: 0.48,
    filterEnv: -30,
    filterDecay: 0.56,
    release: 2.1,
  }),
  preset('slide', 'Slide lead', 'analog', 'lead mono', {
    wave: 1,
    cutoff: 2900,
    drive: 5,
    resonance: 0.57,
    voices: 1,
    glide: 0.085,
    attack: 0.002,
  }),
  preset('vector', 'Cut glass', 'phase', 'phase bell', { skew: 0.27, color: 0.84, release: 0.5 }),
  preset('sine', 'Pure sine', 'synth', 'soft lead', { wave: 0 }),
  preset('dusk', 'Dusk triangle', 'synth', 'warm keys', {
    wave: 3,
    attack: 0.014,
    release: 0.22,
    cutoff: 6200,
  }),
  preset('copper', 'Copper lead', 'synth', 'bright lead', {
    wave: 1,
    cutoff: 4400,
    vibrato: 8,
    sustain: 0.78,
    release: 0.2,
  }),
  preset('hollow', 'Hollow pulse', 'synth', 'retro lead', { wave: 2, cutoff: 2500, release: 0.045 }),
  preset('crystal', 'Crystal tines', 'fm', 'bell keys', {
    ratio: 3.01,
    index: 2.4,
    decay: 1.4,
    sustain: 0.25,
    release: 0.7,
  }),
  preset('metal', 'Steel bell', 'fm', 'metal mallet', {
    ratio: 1.414,
    index: 4.7,
    decay: 1.8,
    sustain: 0,
    release: 1.7,
  }),
  preset('linen', 'Linen keys', 'keys', 'electric mellow', {
    brightness: 0.31,
    attack: 0.003,
    release: 0.52,
  }),
  preset('concert-grand', 'Concert grand', 'piano', 'acoustic piano grand keys', {}),
  preset('felt-grand', 'Felt piano', 'piano', 'acoustic piano soft intimate keys', {
    ring: 4.7,
    attack: 0.003,
    hardness: 0.14,
    damping: 0.86,
    spread: 0.7,
    brightness: 0.15,
    strike: 0.172,
  }),
  preset('studio-grand', 'Studio grand', 'piano', 'acoustic piano bright keys', {
    ring: 5.9,
    hardness: 0.82,
    strike: 0.095,
    brightness: 0.76,
    body: 0.7,
    spread: 2.3,
    stiffness: 0.00039,
  }),
  preset('cedar', 'Cedar guitar', 'acoustic', 'guitar acoustic nylon fingerpick', {
    brightness: 0.34,
    hardness: 0.3,
    spread: 0,
    strike: 0.23,
    body: 0.8,
    stiffness: 0.000025,
  }),
  preset('steel', 'Steel string', 'acoustic', 'guitar acoustic steel pick', {
    hardness: 0.83,
    strike: 0.108,
    brightness: 0.74,
    damping: 0.42,
    ring: 4.8,
    stiffness: 0.000085,
  }),
  preset('paired', 'Paired strings', 'acoustic', 'guitar acoustic double mandolin', {
    hardness: 0.68,
    strike: 0.145,
    brightness: 0.64,
    spread: 7.7,
    ring: 2.65,
    body: 0.35,
    release: 0.11,
  }),
  preset('rosewood', 'Rosewood bars', 'mallet', 'mallet wooden marimba percussion', {}),
  preset('bronze', 'Bronze bells', 'mallet', 'mallet metal bells percussion', {
    brightness: 0.73,
    ring: 7.8,
    spread: 3.3,
    damping: 0.23,
    hardness: 0.88,
    strike: 0.27,
    harmonicity: 0.045,
    release: 1.75,
  }),
  preset('tubes', 'Resonant tubes', 'mallet', 'mallet tube harmonic percussion', {
    brightness: 0.48,
    ring: 4.7,
    spread: 0.6,
    damping: 0.4,
    hardness: 0.6,
    strike: 0.161,
    harmonicity: 0.93,
    body: 0.75,
  }),
  preset('bright-mallet', 'Bright mallet', 'keys', 'mallet attack', {
    brightness: 0.93,
    decay: 0.36,
    sustain: 0.02,
    release: 0.14,
  }),
  preset('choir', 'Chapel organ', 'organ', 'organ warm', {
    sub: 0.8,
    third: 0.14,
    attack: 0.035,
    release: 0.46,
  }),
  preset('wheel', 'Tonewheel', 'organ', 'organ bright', {
    second: 0.9,
    third: 0.78,
    vibrato: 11,
    release: 0.05,
  }),
  preset('tide', 'Slow tide', 'wavetable', 'pad evolving', {
    detune: 14,
    attack: 0.61,
    release: 2.4,
    brightness: 0.74,
  }),
  preset('glass', 'Glass pluck', 'wavetable', 'pad soft', {
    brightness: 0.27,
    decay: 0.53,
    sustain: 0.15,
    release: 0.4,
  }),
  preset('sub', 'Low foundation', 'bass', 'bass deep', { brightness: 0.16, attack: 0.008, release: 0.06 }),
  preset('snap', 'Snapped bass', 'bass', 'bass percussive', {
    brightness: 0.88,
    attack: 0.002,
    decay: 0.25,
    sustain: 0.54,
  }),
  preset('nylon', 'Rounded pluck', 'pluck', 'pluck mellow', {
    attack: 0.001,
    brightness: 0.24,
    release: 0.3,
  }),
  preset('wire', 'Wire pluck', 'pluck', 'pluck bright', { attack: 0.002, brightness: 0.91, release: 0.36 }),
  preset('quartet', 'Chamber strings', 'strings', 'orchestral soft', {
    attack: 0.115,
    vibrato: 9,
    release: 0.44,
    detune: 6,
  }),
  preset('swell', 'String swell', 'strings', 'pad orchestral', {
    attack: 0.52,
    vibrato: 6,
    release: 1.42,
    detune: 13,
  }),
  preset('willow', 'Willow reed', 'reed', 'woodwind lead', {
    attack: 0.06,
    vibrato: 7,
    rate: 4.3,
    brightness: 0.36,
  }),
  preset('horn', 'Muted horn', 'brass', 'brass mellow', { attack: 0.045, release: 0.2, brightness: 0.42 }),
  preset('kit', 'Studio kit', 'drums', 'drums kit', {}),
  preset('tight', 'Tight kit', 'drums', 'drums dry', { decay: 0.61, tune: 80 }),
  preset('bottom', 'Deep kit', 'drums', 'drums deep', { decay: 1.45, tune: -210 }),
]
export function makeInstrument(typeOrPreset: string, assetId?: string): Instrument {
  const found = instrumentPresets.find((p) => p.id === typeOrPreset)
  const type = found?.instrument.type ?? typeOrPreset
  const params = found ? { ...found.instrument.params } : defaults(type)
  const instrument: Instrument = assetId ? { type, params, assetId } : { type, params }
  if (type === phaseSynth.id) instrument.stateVersion = phaseSynth.version
  return instrument
}
