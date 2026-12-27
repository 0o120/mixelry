import type { Job, Zone } from '../../model'
import { hashBlob } from '../../storage/hash'
import { code, readBytes, readText, RESIDENT_BYTES } from '../common'
import { decodeFile } from '../decode'
import { waveHeader } from '../pcm'
import { portion } from '../types'
import { bounded, mappedPack, requirePack, Samples, scaleKeys, unsigned } from './mapping'
import { MAX_REGIONS, type BankSummary, type Mapping, type Pack, type SourceFile } from './types'

type Chunk = { at: number; size: number }
type Table = { bytes: Uint8Array; view: DataView; rows: number; stride: number }
type Tables = Record<'phdr' | 'pbag' | 'pgen' | 'inst' | 'ibag' | 'igen' | 'shdr', Table>
type Generator = Map<number, number>
type Bank = {
  file: Blob
  high: Chunk
  low?: Chunk
  tables: Tables
  summary: BankSummary
  modulation: boolean
}

async function chunks(file: Blob, start: number, end: number, lists = false) {
  const found = new Map<string, Chunk>()
  let offset = start
  for (let n = 0; offset < end; n++) {
    requirePack(n < 512 && offset + 8 <= end, 'Malformed SoundFont chunk table.')
    const header = await readBytes(file, offset, 8)
    const size = new DataView(header.buffer).getUint32(4, true)
    let name = code(header)
    offset += 8
    requirePack(offset + size <= end, 'Truncated SoundFont chunk.')
    if (lists && name === 'LIST') {
      requirePack(size >= 4, 'Incomplete SoundFont LIST header.')
      name = code(await readBytes(file, offset, 4))
      requirePack(!found.has(name), 'Duplicate SoundFont list.')
      found.set(name, { at: offset + 4, size: size - 4 })
    } else if (!lists) {
      requirePack(!found.has(name), 'Duplicate SoundFont data table.')
      found.set(name, { at: offset, size })
    }
    offset += size + (size & 1)
  }
  requirePack(offset === end, 'Invalid SoundFont padding.')
  return found
}

function required(map: Map<string, Chunk>, key: string) {
  const item = map.get(key)
  requirePack(!!item, 'Missing SoundFont ' + key + ' data.')
  return item
}

function rowName(table: Table, index: number) {
  return readText(table.bytes.subarray(index * table.stride, index * table.stride + 20)).replace(
    /[\\/]/g,
    '-',
  )
}

function pointer(table: Table, row: number, field: number) {
  requirePack(unsigned(row, 0, table.rows - 1), 'SoundFont index exceeds table bounds.')
  return table.view.getUint16(row * table.stride + field, true)
}

function references(from: Table, column: number, to: Table, allowEnd = false) {
  let previous = 0
  for (let i = 0; i < from.rows; i++) {
    const value = pointer(from, i, column)
    requirePack(value >= previous && value <= to.rows - Number(!allowEnd), 'Broken SoundFont index chain.')
    previous = value
  }
}

async function openBank(input: SourceFile): Promise<Bank> {
  const file = input.blob
  const header = await readBytes(file, 0, 12)
  requirePack(
    code(header) === 'RIFF' && code(header, 8) === 'sfbk',
    'Expected an uncompressed SoundFont 2 bank.',
  )
  const end = 8 + new DataView(header.buffer).getUint32(4, true)
  requirePack(end === file.size && end > 12, 'Truncated SoundFont bank.')
  const lists = await chunks(file, 12, end, true)
  const info = required(lists, 'INFO'),
    pdta = required(lists, 'pdta'),
    sdta = required(lists, 'sdta')
  requirePack(pdta.size <= 24 * 1024 * 1024, 'SoundFont preset metadata exceeds 24 MiB.')
  const metadata = await chunks(file, info.at, info.at + info.size)
  const data = await chunks(file, sdta.at, sdta.at + sdta.size)
  const records = await chunks(file, pdta.at, pdta.at + pdta.size)
  const version = required(metadata, 'ifil')
  requirePack(version.size === 4, 'Malformed SoundFont version.')
  const major = new DataView((await readBytes(file, version.at, 4)).buffer).getUint16(0, true)
  requirePack(major === 2, 'Only SoundFont 2 PCM banks are supported. Choose an uncompressed SF2 file.')
  async function tag(name: string) {
    const value = metadata.get(name)
    return value ? readText(await readBytes(file, value.at, Math.min(2048, value.size))) : ''
  }
  const high = required(data, 'smpl'),
    low = data.get('sm24')
  requirePack(high.size >= 4 && !(high.size & 1), 'Malformed SoundFont PCM pool.')
  requirePack(
    code(await readBytes(file, high.at, 4)) !== 'OggS',
    'Compressed SoundFont samples require conversion to PCM SF2.',
  )
  if (low) requirePack(low.size === high.size / 2, 'The SoundFont 24-bit extension is incomplete.')
  async function table(name: string, stride: number, min = 1): Promise<Table> {
    const { at, size } = required(records, name)
    requirePack(
      size % stride === 0 && unsigned(size / stride, min, 65536),
      'Malformed SoundFont ' + name + ' table.',
    )
    const bytes = await readBytes(file, at, size)
    return { bytes, view: new DataView(bytes.buffer), rows: size / stride, stride }
  }
  const tables: Tables = {
    phdr: await table('phdr', 38, 2),
    pbag: await table('pbag', 4, 2),
    pgen: await table('pgen', 4),
    inst: await table('inst', 22, 2),
    ibag: await table('ibag', 4, 2),
    igen: await table('igen', 4),
    shdr: await table('shdr', 46, 2),
  }
  references(tables.phdr, 24, tables.pbag)
  references(tables.inst, 20, tables.ibag)
  references(tables.pbag, 0, tables.pgen, true)
  references(tables.ibag, 0, tables.igen, true)
  let modulation = false
  for (const [key, bag] of [
    ['pmod', tables.pbag],
    ['imod', tables.ibag],
  ] as const) {
    if (!records.has(key)) continue
    const mod = await table(key, 10, 0)
    if (mod.rows) references(bag, 2, mod, true)
    if (mod.rows > 1) modulation = true
  }
  const presets = []
  for (let index = 0; index + 1 < tables.phdr.rows; index++) {
    const program = pointer(tables.phdr, index, 20)
    const bank = pointer(tables.phdr, index, 22)
    requirePack(program <= 127 && bank <= 16383, 'Invalid SoundFont bank or program number.')
    presets.push({ name: rowName(tables.phdr, index) || 'Preset ' + (index + 1), program, bank, index })
  }
  const title = (await tag('INAM')) || input.name
  return {
    file,
    high,
    low,
    tables,
    modulation,
    summary: {
      presets,
      depth: low ? 24 : 16,
      sampleCount: tables.shdr.rows - 1,
      credit: {
        name: title,
        author: await tag('IENG'),
        license: await tag('ICOP'),
        origin: 'SF2 · ' + title,
      },
    },
  }
}

export async function listFont(input: SourceFile) {
  return (await openBank(input)).summary
}

const implemented = new Set([
  0, 1, 2, 3, 4, 12, 17, 34, 36, 37, 38, 41, 43, 44, 45, 46, 48, 50, 51, 52, 53, 54, 56, 57, 58,
])

function groups(
  table: Table,
  row: number,
  bag: Table,
  gen: Table,
  field: number,
  selector: number,
  unsupported: Set<number>,
) {
  const first = pointer(table, row, field),
    end = pointer(table, row + 1, field)
  const result: Generator[] = []
  let global: Generator = new Map()
  for (let i = first; i < end; i++) {
    const from = pointer(bag, i, 0),
      to = pointer(bag, i + 1, 0)
    const local: Generator = new Map()
    requirePack(to - from <= 64, 'SoundFont zone contains too many generators.')
    for (let index = from; index < to; index++) {
      const id = pointer(gen, index, 0)
      requirePack(!local.has(id), 'A SoundFont zone contains a duplicate generator.')
      const amount =
        id === selector || id === 43 || id === 44
          ? pointer(gen, index, 2)
          : gen.view.getInt16(index * 4 + 2, true)
      if (id === selector) requirePack(index === to - 1, 'SoundFont selector must terminate its zone.')
      if (id === 43 || id === 44)
        requirePack((amount & 255) <= amount >>> 8 && amount >>> 8 <= 127, 'Invalid SoundFont range.')
      if (!implemented.has(id)) unsupported.add(id)
      local.set(id, amount)
    }
    if (!local.has(selector)) {
      requirePack(i === first, 'A SoundFont region is missing its instrument or sample.')
      global = local
    } else result.push(new Map([...global, ...local]))
  }
  return result
}

type Region = {
  zone: Omit<Zone, 'assetId'>
  params: Record<string, number>
  start: number
  end: number
  rate: number
  name: string
  keytrack: number
  fixed?: number
}

function mapRegion(
  bank: Bank,
  preset: Generator,
  instrument: Generator,
  warnings: Set<string>,
): Region | undefined {
  const range = (id: number) => {
    const a = preset.get(id) ?? 0x7f00,
      b = instrument.get(id) ?? 0x7f00
    return [Math.max(a & 255, b & 255), Math.min(a >>> 8, b >>> 8)]
  }
  const [low, high] = range(43)
  const [velocity, maxVelocity] = range(44)
  const minVelocity = Math.max(1, velocity)
  if (low > high || minVelocity > maxVelocity) return
  const sample = instrument.get(53)!
  const { shdr } = bank.tables
  requirePack(unsigned(sample, 0, shdr.rows - 2), 'SoundFont references a missing sample.')
  const base = sample * 46
  const name = rowName(shdr, sample) || 'Sample ' + (sample + 1)
  const type = pointer(shdr, sample, 44)
  requirePack([1, 2, 4, 8].includes(type), 'Unsupported or ROM-only SoundFont sample ' + name + '.')
  const add = (id: number, fallback = 0) => (instrument.get(id) ?? fallback) + (preset.get(id) ?? 0)
  const at = (offset: number, fine: number, coarse: number) =>
    shdr.view.getUint32(base + offset, true) + add(fine) + 32768 * add(coarse)
  const start = at(20, 0, 4),
    end = at(24, 1, 12)
  const rate = shdr.view.getUint32(base + 36, true)
  const original = shdr.view.getUint8(base + 40)
  const correction = shdr.view.getInt8(base + 41)
  const override = instrument.get(58) ?? -1
  const root = override === -1 ? (original === 255 ? 60 : original) : override
  requirePack(unsigned(root, 0, 127) && unsigned(rate, 1000, 768000), 'Invalid SoundFont root note or rate.')
  requirePack(
    start >= 0 && start < end && end <= bank.high.size / 2,
    'SoundFont sample extends beyond its PCM pool.',
  )
  requirePack((end - start) * 4 <= RESIDENT_BYTES, 'A mapped sample exceeds 64 MiB decoded.')
  const sampleMode = instrument.get(54) ?? 0
  let loop: Pick<Zone, 'loopStart' | 'loopEnd'> = {}
  if (sampleMode === 1 || sampleMode === 3) {
    const loopStart = at(28, 2, 45) - start,
      loopEnd = at(32, 3, 50) - start
    requirePack(
      loopStart >= 0 && loopEnd <= end - start && loopEnd > loopStart,
      'Invalid loop points in ' + name + '.',
    )
    loop = { loopStart, loopEnd }
    if (sampleMode === 3) warnings.add('Sustain loops continue through the release fade.')
  }
  const pan =
    preset.has(17) || instrument.has(17)
      ? bounded(add(17) / 500, -1, 1)
      : type === 2
        ? 1
        : type === 4
          ? -1
          : 0
  const time = (id: number) => bounded(2 ** (add(id, -12000) / 1200), 0.001, 10)
  const params = {
    attack: time(34),
    decay: time(36),
    sustain: 10 ** (-bounded(add(37), 0, 1440) / 200),
    release: time(38),
  }
  const group = bounded(instrument.get(57) ?? 0, 0, 127)
  const tune = bounded(100 * add(51) + add(52) + correction, -12000, 12000)
  const fixed = instrument.get(46)
  const zone = {
    low,
    high,
    root,
    minVelocity,
    maxVelocity,
    ...loop,
    group,
    pan,
    tune,
    gainDb: -bounded(add(48), 0, 1440) / 10 || 0,
  }
  return {
    zone,
    params,
    start,
    end,
    rate,
    name,
    keytrack: bounded(add(56, 100), 0, 1200),
    fixed: fixed !== undefined && fixed >= 0 ? fixed : undefined,
  }
}

async function sampleFile(bank: Bank, item: Region, job: Job) {
  const { start, end, rate, name } = item
  const frames = end - start
  const header = waveHeader({ rate, channels: 1, frames, bits: bank.summary.depth })
  let data: Blob
  if (bank.low) {
    const high = await readBytes(bank.file, bank.high.at + start * 2, frames * 2)
    const low = await readBytes(bank.file, bank.low.at + start, frames)
    const combined = new Uint8Array(frames * 3)
    for (let i = 0; i < frames; i++) {
      combined[3 * i] = low[i]
      combined[3 * i + 1] = high[2 * i]
      combined[3 * i + 2] = high[2 * i + 1]
    }
    data = new Blob([header, combined], { type: 'audio/wav' })
  } else {
    data = new Blob([header, bank.file.slice(bank.high.at + start * 2, bank.high.at + end * 2)], {
      type: 'audio/wav',
    })
  }
  return decodeFile(data, name + '.wav', job)
}

export async function importFont(input: SourceFile, index: number, job: Job = {}): Promise<Pack> {
  const bank = await openBank(input)
  const preset = bank.summary.presets[index]
  requirePack(!!preset, 'Choose an existing SoundFont preset.')
  const t = bank.tables
  const warnings = new Set<string>()
  const unsupported = new Set<number>()
  if (bank.modulation) warnings.add('SoundFont modulators are not imported.')
  const regions: Region[] = []
  const cache = new Map<number, Generator[]>()
  let visited = 0
  for (const p of groups(t.phdr, index, t.pbag, t.pgen, 24, 41, unsupported)) {
    const n = p.get(41)!
    requirePack(n < t.inst.rows - 1, 'SoundFont references a missing instrument.')
    if (!cache.has(n)) cache.set(n, groups(t.inst, n, t.ibag, t.igen, 20, 53, unsupported))
    for (const child of cache.get(n)!) {
      requirePack(++visited <= 65536, 'SoundFont preset contains too many region references.')
      const mapped = mapRegion(bank, p, child, warnings)
      if (mapped) regions.push(mapped)
      requirePack(regions.length <= MAX_REGIONS, 'SoundFont preset exceeds 4,096 playable regions.')
    }
  }
  if (unsupported.size)
    warnings.add('Skipped SoundFont generator IDs ' + [...unsupported].sort((a, b) => a - b).join(', ') + '.')
  const sourceHash = await hashBlob(input.blob, portion(job, 0, 0.35))
  const credit = {
    ...bank.summary.credit,
    name: preset.name,
    sourceHash,
    origin: bank.summary.credit.origin + ' · ' + preset.bank + '/' + preset.program,
  }
  const samples = new Samples()
  const mapped: Mapping[] = []
  const ids = new Map<string, string>()
  for (const [i, region] of regions.entries()) {
    job.signal?.throwIfAborted()
    const key = [region.start, region.end, region.rate].join('/')
    if (!ids.has(key)) {
      const file = await sampleFile(
        bank,
        region,
        portion(job, 0.35 + (0.65 * i) / regions.length, 0.35 + (0.65 * (i + 1)) / regions.length),
      )
      ids.set(key, samples.add(file))
    }
    const zone = { ...region.zone, assetId: ids.get(key)! }
    scaleKeys(mapped, { zone, params: region.params }, region.keytrack, region.fixed)
  }
  job.progress?.(1)
  return mappedPack(credit, samples, mapped, warnings)
}
