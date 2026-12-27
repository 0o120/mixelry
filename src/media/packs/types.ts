import type { Blobs, Instrument, MediaFile, Zone } from '../../model'

export const MAX_FILES = 512
export const MAX_BYTES = 192 * 1024 * 1024
export const MAX_REGIONS = 4096
export const MAX_LAYERS = 32
export type SourceFile = { name: string; path: string; blob: Blob }
export type Provenance = {
  name: string
  author: string
  license: string
  origin: string
  sourceHash?: string
}
export type Pack = {
  credit: Provenance
  instrument: Instrument
  files: MediaFile[]
  warnings: string[]
}
export type FontPreset = { name: string; bank: number; program: number; index: number }
export type BankSummary = { credit: Provenance; presets: FontPreset[]; depth: 16 | 24; sampleCount: number }
export type Mapping = {
  zone: Zone
  params: Record<string, number>
  sequence?: string
  length?: number
}
export type PackExport = {
  credit: Provenance
  instrument: Instrument
  samples: Blobs
  names: Record<string, string>
}
export type PackRequest =
  | { op: 'fontList'; file: SourceFile }
  | { op: 'fontPreset'; file: SourceFile; index: number }
  | { op: 'sfz'; file: SourceFile; samples: SourceFile[] }
  | { op: 'pack'; file: SourceFile }
  | { op: 'packExport'; pack: PackExport }
