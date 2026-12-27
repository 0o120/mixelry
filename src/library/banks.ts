import { drumPads, makeInstrument } from '../engine/instruments'
import { id, midiClip, newTrack, songTemplate } from '../domain'
import { RATE, type Instrument, type MediaFile, type Song } from '../model'
import type { PackExport } from '../media/packs/types'
import { kitRights } from './catalog'
import { bankIds, type KitKey } from './drum-map'

export type BankInfo = {
  key: KitKey
  name: string
  style: string
  description: string
  color: string
}
export const banks: BankInfo[] = [
  {
    key: 'studio',
    name: 'Studio hits',
    style: 'Classic',
    description: 'The original kit. Direct, centered hits with clear attacks.',
    color: '#a2d1de',
  },
  {
    key: 'close',
    name: 'Close room',
    style: 'Acoustic',
    description: 'Compact shells, bright snare wires and a short room response.',
    color: '#83d9b0',
  },
  {
    key: 'sub',
    name: 'Sub pulse',
    style: 'Electronic',
    description: 'A long, low kick with a soft bend and sparse metallic hats.',
    color: '#91bcff',
  },
  {
    key: 'circuit',
    name: 'Circuit',
    style: 'Electronic',
    description: 'Fast pitch drops, a clipped snare and bright, ringing metal.',
    color: '#d4a3fc',
  },
  {
    key: 'brush',
    name: 'Soft brush',
    style: 'Brushes',
    description: 'A felt beater, brushed wires and swishing, dark cymbals.',
    color: '#f4bc91',
  },
  {
    key: 'wood',
    name: 'Woodwork',
    style: 'Hand percussion',
    description: 'Hollow carved bodies, hand slaps and dry bead textures.',
    color: '#e1cf84',
  },
  {
    key: 'metal',
    name: 'Foundry',
    style: 'Industrial',
    description: 'Hard impacts on inharmonic plates with a short stereo reflection.',
    color: '#ef9eae',
  },
  {
    key: 'arena',
    name: 'Arena',
    style: 'Ambient',
    description: 'Broad shells, a deep kick and wide, diffuse room tails.',
    color: '#8cc6ed',
  },
]
export const layerBreak = 76
export type Strike = 'Original' | 'Soft' | 'Firm'
export type Hit = { file: MediaFile; pitch: number; strike: Strike; peak: number; tags: string[] }
export type Bank = { key: KitKey; hits: Hit[]; bytes: number; pcmBytes: number }
export const sampleCount = (key: KitKey) => drumPads.length * (key === 'studio' ? 1 : 2)
export const totalHits = banks.reduce((sum, b) => sum + sampleCount(b.key), 0)
export function infoFor(key: KitKey) {
  const item = banks.find((item) => item.key === key)
  if (!item) throw new Error('Unknown percussion kit.')
  return item
}
export const strikeFor = (key: KitKey, velocity: number): Strike =>
  key === 'studio' ? 'Original' : velocity <= layerBreak ? 'Soft' : 'Firm'
export function hitFor(bank: Bank, pitch: number, velocity: number) {
  return bank.hits.find((hit) => hit.pitch === pitch && hit.strike === strikeFor(bank.key, velocity))
}
export function legacyPlan(pad: (typeof drumPads)[number]): Song {
  const s = songTemplate('Studio hit')
  const t = newTrack('instrument', 'Studio drums')
  t.instrument = makeInstrument('kit')
  const c = midiClip(s, 0, pad.name)
  c.length = Math.round(RATE * 0.07)
  c.lengthTicks = 134.4
  c.notes.push({ id: id(), tick: 0, pitch: pad.pitch, velocity: 108, duration: 120 })
  t.clips.push(c)
  s.tracks.push(t)
  return s
}
export function creditFor(key: KitKey) {
  const item = infoFor(key)
  return {
    name: item.name,
    author: 'mixelry',
    origin: 'mixelry local percussion · ' + bankIds[key],
    license: kitRights,
  }
}
export function recipeFor(key: KitKey) {
  return { key, id: bankIds[key], style: infoFor(key).style, credit: creditFor(key), pads: drumPads }
}
export type Recipe = ReturnType<typeof recipeFor>

export function padSampler(bank: Bank): Instrument {
  const instrument = makeInstrument('sampler')
  instrument.params = { ...instrument.params, oneShot: 1, attack: 0, sustain: 1, release: 0.15, gainDb: -3 }
  instrument.zones = bank.hits.map(({ pitch, file, strike }) => ({
    assetId: file.asset.id,
    root: pitch,
    low: pitch,
    high: pitch,
    minVelocity: strike === 'Firm' ? layerBreak + 1 : 1,
    maxVelocity: strike === 'Soft' ? layerBreak : 127,
    ...([42, 44, 46].includes(pitch) ? { group: 1 } : {}),
  }))
  return instrument
}

export function packFor(bank: Bank): PackExport {
  const samples = new Map<string, Blob>()
  const names: Record<string, string> = {}
  for (const { file } of bank.hits) {
    samples.set(file.asset.id, file.blob)
    names[file.asset.id] = file.asset.name
  }
  return { credit: creditFor(bank.key), instrument: padSampler(bank), samples, names }
}
