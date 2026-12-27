import type { Instrument, MediaFile, Zone } from '../../model'
import { clean } from '../common'
import {
  MAX_BYTES,
  MAX_FILES,
  MAX_LAYERS,
  MAX_REGIONS,
  type Mapping,
  type Pack,
  type Provenance,
} from './types'

export function requirePack(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
export const unsigned = (n: number, low: number, high: number) =>
  Number.isSafeInteger(n) && n >= low && n <= high
export const bounded = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))

export class Samples {
  private entries = new Map<string, MediaFile>()
  private memory = 0
  constructor(private readonly channelLimit = 2) {}
  add(file: MediaFile) {
    const { asset, pcm } = file
    if (this.entries.has(asset.id)) return asset.id
    requirePack(!pcm.stream, 'Sampler regions must each decode to 64 MiB or less. Trim or split the source.')
    requirePack(
      asset.channels >= 1 && asset.channels <= this.channelLimit,
      this.channelLimit === 2
        ? 'Sampler sources must be mono or stereo.'
        : 'Invalid sampler source channel count.',
    )
    requirePack(this.entries.size < MAX_FILES, 'Choose a preset with at most 512 samples.')
    this.memory += Math.max(asset.size, asset.frames * asset.channels * 4)
    requirePack(this.memory <= MAX_BYTES, 'This preset needs over 192 MiB. Choose a smaller instrument.')
    this.entries.set(asset.id, file)
    return asset.id
  }
  files(credit: Provenance) {
    return Array.from(this.entries.values(), (file) => {
      const metadata: Record<string, string> = {
        ...file.asset.metadata,
        packName: credit.name,
        packAuthor: credit.author,
        packLicense: credit.license,
        packOrigin: credit.origin,
      }
      if (credit.sourceHash) metadata.sourceHash = credit.sourceHash
      return { ...file, asset: { ...file.asset, metadata } }
    })
  }
}

function overlap(a: Zone, b: Zone) {
  return (
    a.low <= b.high &&
    b.low <= a.high &&
    (a.minVelocity ?? 1) <= (b.maxVelocity ?? 127) &&
    (b.minVelocity ?? 1) <= (a.maxVelocity ?? 127)
  )
}

/** Simultaneous zones need separate voices. Only explicit sequence groups
 * alternate. Layers with disjoint pitch/velocity regions can share a bank. */
export function assignLayers(regions: Mapping[]): Instrument {
  requirePack(regions.length > 0, 'This preset contains no playable sample zones.')
  requirePack(regions.length <= MAX_REGIONS, 'This preset exceeds 4,096 mapped regions.')
  const groups: Mapping[][] = []
  const sequences = new Map<string, Mapping[]>()
  for (const region of regions) {
    if (region.sequence === undefined) {
      groups.push([region])
      continue
    }
    const group = sequences.get(region.sequence)
    if (group) group.push(region)
    else {
      const first = [region]
      sequences.set(region.sequence, first)
      groups.push(first)
    }
  }
  const banks: { key: string; params: Record<string, number>; zones: Zone[] }[] = []
  for (const group of groups) {
    const { zone, params, sequence, length } = group[0]
    const key = JSON.stringify(params)
    if (sequence !== undefined) {
      group.sort((a, b) => (a.zone.roundRobin ?? 0) - (b.zone.roundRobin ?? 0))
      requirePack(
        group.length === length &&
          group.every(
            (entry, i) =>
              entry.zone.roundRobin === i + 1 &&
              entry.length === length &&
              entry.zone.low === zone.low &&
              entry.zone.high === zone.high &&
              entry.zone.minVelocity === zone.minVelocity &&
              entry.zone.maxVelocity === zone.maxVelocity &&
              JSON.stringify(entry.params) === key,
          ),
        'Round robin needs matching region ranges, envelopes and every sequence position.',
      )
    }
    let bank = banks.find((b) => b.key === key && !b.zones.some((test) => overlap(test, zone)))
    if (!bank) {
      requirePack(banks.length < MAX_LAYERS, 'This preset needs more than 32 simultaneous sampler layers.')
      bank = { key, params, zones: [] }
      banks.push(bank)
    }
    bank.zones.push(...group.map((r) => r.zone))
  }
  const [first, ...rest] = banks.map(({ params, zones }): Instrument => ({ type: 'sampler', params, zones }))
  if (rest.length) first.layers = rest
  return first
}

export function mappedPack(
  credit: Provenance,
  samples: Samples,
  regions: Mapping[],
  warnings: Set<string>,
): Pack {
  const instrument = assignLayers(regions)
  const files = samples.files(credit)
  return { credit, instrument, files, warnings: [...warnings].map((text) => clean(text, 1024)) }
}

export function scaleKeys(regions: Mapping[], entry: Mapping, keytrack: number, fixedPitch?: number) {
  const { zone } = entry
  if (keytrack === 100 && fixedPitch === undefined) regions.push(entry)
  else {
    for (let note = zone.low; note <= zone.high; note++) {
      const cents = ((fixedPitch ?? note) - zone.root) * keytrack + (zone.tune ?? 0)
      const root = bounded(Math.round(note - cents / 100), 0, 127)
      const tune = cents - (note - root) * 100
      requirePack(Math.abs(tune) <= 12000, 'The requested pitch adjustment exceeds the sampler range.')
      regions.push({
        ...entry,
        zone: { ...zone, low: note, high: note, root, tune },
        ...(entry.sequence ? { sequence: entry.sequence + '-' + note } : {}),
      })
    }
  }
  requirePack(regions.length <= MAX_REGIONS, 'This preset expands to over 4,096 mapped regions.')
}

export function samplerAssets(instrument: Instrument, result = new Set<string>(), depth = 0) {
  requirePack(
    depth <= 8 && instrument.type === 'sampler',
    'Select a sampler instrument without non-sampler layers.',
  )
  if (instrument.assetId) result.add(instrument.assetId)
  for (const zone of instrument.zones ?? []) result.add(zone.assetId)
  for (const layer of instrument.layers ?? []) samplerAssets(layer, result, depth + 1)
  return result
}
