import type { Job, Zone } from '../../model'
import { hashBlob } from '../../storage/hash'
import { clean } from '../common'
import { decodeFile } from '../decode'
import { portion } from '../types'
import { mappedPack, requirePack, Samples, scaleKeys } from './mapping'
import { MAX_FILES, MAX_REGIONS, type Mapping, type Pack, type SourceFile } from './types'

type Ops = Map<string, string>
type Region = { ops: Ops; group: number }
const supported = new Set([
  'sample',
  'default_path',
  'lokey',
  'hikey',
  'pitch_keycenter',
  'lovel',
  'hivel',
  'key',
  'volume',
  'pan',
  'transpose',
  'tune',
  'pitch_keytrack',
  'offset',
  'end',
  'loop_mode',
  'loop_start',
  'loop_end',
  'group',
  'off_by',
  'seq_length',
  'seq_position',
  'ampeg_attack',
  'ampeg_decay',
  'ampeg_sustain',
  'ampeg_release',
  'trigger',
])

export function localPath(value: string) {
  const name = value.trim().replaceAll('\\', '/')
  requirePack(
    name.length > 0 &&
      name.length <= 1024 &&
      !name.startsWith('/') &&
      !name.includes(':') &&
      !name.includes('\0') &&
      !name.includes('$') &&
      !name.includes('*'),
    'Use literal relative SFZ sample names from the selected files.',
  )
  const parts = name.split('/').filter((token) => token && token !== '.')
  requirePack(parts.length && !parts.some((part) => part === '..'), 'SFZ paths may not leave their folder.')
  return parts.join('/').normalize('NFC').toLowerCase()
}

function resolveSamples(input: SourceFile, files: SourceFile[]) {
  const path = localPath(input.path || input.name)
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  const candidates = files.map((file) => ({ file, name: localPath(file.path || file.name) }))
  return (relative: string) => {
    const key = localPath(relative)
    let matches = candidates.filter((item) => item.name === folder + key)
    // A regular file picker drops directory context. A unique explicitly
    // selected basename is safe to use when no exact relative path exists.
    if (!matches.length)
      matches = candidates.filter((item) => !item.name.includes('/') && item.name === key.split('/').at(-1))
    requirePack(matches.length > 0, 'Select the SFZ and its missing sample together · ' + clean(relative))
    requirePack(
      matches.length === 1,
      'Multiple selected samples match ' + clean(relative) + '. Select a folder with unique paths.',
    )
    return matches[0].file
  }
}

function note(value: string) {
  const symbolic = /^([a-g])([#b]?)(-?\d+)$/i.exec(value)
  const names = [9, 11, 0, 2, 4, 5, 7]
  const midi = symbolic
    ? names[symbolic[1].toLowerCase().charCodeAt(0) - 97] +
      (symbolic[2] === '#' ? 1 : symbolic[2] ? -1 : 0) +
      (+symbolic[3] + 1) * 12
    : Number(value)
  requirePack(
    Number.isInteger(midi) && midi >= 0 && midi <= 127,
    'Invalid SFZ note ' + clean(value) + '. Use C4 or MIDI 60.',
  )
  return midi
}

function value(ops: Ops, name: string, fallback: number, from: number, to: number, integer = false) {
  const text = ops.get(name)
  if (text === undefined) return fallback
  const n = Number(text)
  requirePack(
    Number.isFinite(n) && n >= from && n <= to && (!integer || Number.isSafeInteger(n)),
    'Invalid SFZ value for ' + name + '.',
  )
  return n
}

export function parseSfz(text: string, warnings = new Set<string>()) {
  requirePack(text.length < 4 * 1024 * 1024 && !text.includes('\0'), 'Invalid or oversized SFZ text.')
  const control: Ops = new Map()
  let global: Ops = new Map(),
    master: Ops = new Map(),
    group: Ops = new Map()
  let current: Ops | undefined
  let groupNumber = 0
  const regions: Region[] = []
  const unsupported = new Set<string>()
  let comments = false,
    total = 0
  for (const raw of text.replaceAll('\r', '\n').split('\n')) {
    requirePack(raw.length < 65536, 'An SFZ line exceeds 64 KiB.')
    let line = ''
    for (let i = 0; i < raw.length; i++) {
      if (comments) {
        if (raw[i] === '*' && raw[i + 1] === '/') {
          comments = false
          i++
        }
        continue
      }
      if (raw[i] === '/' && raw[i + 1] === '*' && (i === 0 || /\s/.test(raw[i - 1]))) {
        comments = true
        i++
      } else if (raw[i] === '/' && raw[i + 1] === '/' && (i === 0 || /\s/.test(raw[i - 1]))) break
      else line += raw[i]
    }
    line = line.trim()
    if (!line) continue
    requirePack(
      !line.startsWith('#'),
      'SFZ preprocessor directives and includes are unsupported. Select a self-contained definition.',
    )
    const tokens = [...line.matchAll(/<([a-z_][a-z0-9_]*)>|(?<!\S)([a-z_][a-z0-9_]*)\s*=/gi)]
    requirePack(tokens.length > 0 && tokens[0].index === 0, 'Malformed SFZ header or opcode.')
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      const key = (token[1] || token[2]).toLowerCase()
      let rawValue = line.slice(token.index! + token[0].length, tokens[i + 1]?.index ?? line.length).trim()
      requirePack(++total <= 200000, 'Too many SFZ instructions.')
      if (token[1]) {
        requirePack(!rawValue, 'Unexpected text after the SFZ header.')
        if (key === 'control') current = control
        else if (key === 'global') {
          current = global = new Map(control)
          master = group = global
          groupNumber++
        } else if (key === 'master') {
          current = master = new Map([...control, ...global])
          group = master
          groupNumber++
        } else if (key === 'group') {
          current = group = new Map([...control, ...global, ...master])
          groupNumber++
        } else if (key === 'region') {
          current = new Map([...control, ...global, ...master, ...group])
          regions.push({ ops: current, group: groupNumber })
          requirePack(regions.length <= MAX_REGIONS, 'SFZ exceeds 4,096 regions.')
        } else throw new Error('Unsupported SFZ header <' + key + '>.')
        continue
      }
      requirePack(current && rawValue && rawValue.length <= 2048, 'Incomplete SFZ opcode ' + key + '.')
      if (rawValue.startsWith('"') && rawValue.endsWith('"')) rawValue = rawValue.slice(1, -1)
      if (!supported.has(key)) {
        requirePack(
          !/^(?:sw_|lo(?:cc|rand|chan|bend|bpm)|hi(?:cc|rand|chan|bend|bpm)|on_lo|on_hi)/.test(key),
          'Unsupported conditional SFZ region · ' + key + '.',
        )
        if (unsupported.size < 32) unsupported.add(key)
        continue
      }
      if (key === 'key') {
        current.set('lokey', rawValue)
        current.set('hikey', rawValue)
        current.set('pitch_keycenter', rawValue)
      } else current.set(key, rawValue)
    }
  }
  requirePack(!comments, 'Unterminated SFZ comment.')
  if (unsupported.size) warnings.add('Skipped SFZ opcodes ' + [...unsupported].join(', ') + '.')
  return regions
}

export async function importSfz(input: SourceFile, files: SourceFile[], job: Job = {}): Promise<Pack> {
  requirePack(
    input.blob.size > 0 && input.blob.size < 4 * 1024 * 1024,
    'Choose an SFZ definition under 4 MiB.',
  )
  requirePack(files.length <= MAX_FILES, 'Choose up to 512 SFZ sample files.')
  const chosen = resolveSamples(input, files)
  const warnings = new Set<string>()
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await input.blob.arrayBuffer())
  const parsed = parseSfz(source, warnings)
  const samples = new Samples()
  const mappings: Mapping[] = []
  const decoded = new Map<SourceFile, { id: string; frames: number }>()
  for (const [i, region] of parsed.entries()) {
    job.signal?.throwIfAborted()
    const { ops } = region
    const trigger = ops.get('trigger') ?? 'attack'
    if (trigger === 'release' || trigger === 'release_key') {
      warnings.add('Release-only trigger regions were skipped.')
      continue
    }
    requirePack(trigger === 'attack', 'Only SFZ attack triggers are supported.')
    const sample = ops.get('sample')
    requirePack(!!sample, 'SFZ region is missing its sample.')
    const prefix = ops.get('default_path') || ''
    localPath(sample)
    const file = chosen(prefix ? prefix + '/' + sample : sample)
    let asset = decoded.get(file)
    if (!asset) {
      const media = await decodeFile(
        file.blob,
        file.name,
        portion(job, i / parsed.length, (i + 1) / parsed.length),
      )
      requirePack(!media.asset.metadata?.pictureKind, 'Choose audio-only samples for SFZ.')
      asset = { id: samples.add(media), frames: media.asset.frames }
      decoded.set(file, asset)
    }
    const { id, frames } = asset
    const low = note(ops.get('lokey') ?? '0'),
      high = note(ops.get('hikey') ?? '127')
    requirePack(low <= high, 'SFZ key range is reversed.')
    const root = note(ops.get('pitch_keycenter') ?? '60')
    const minVelocity = Math.max(1, value(ops, 'lovel', 1, 0, 127, true))
    const maxVelocity = value(ops, 'hivel', 127, minVelocity, 127, true)
    const offset = value(ops, 'offset', 0, 0, frames - 1, true)
    const end = value(ops, 'end', frames - 1, offset, frames - 1, true) + 1
    const zone: Zone = {
      assetId: id,
      root,
      low,
      high,
      minVelocity,
      maxVelocity,
      offset,
      end,
      tune: value(ops, 'transpose', 0, -96, 96, true) * 100 + value(ops, 'tune', 0, -2400, 2400),
      gainDb: value(ops, 'volume', 0, -144, 24),
      pan: value(ops, 'pan', 0, -100, 100) / 100,
    }
    const mode =
      ops.get('loop_mode') ?? (ops.has('loop_start') || ops.has('loop_end') ? 'loop_continuous' : 'no_loop')
    if (mode === 'loop_continuous' || mode === 'loop_sustain') {
      zone.loopStart = value(ops, 'loop_start', offset, offset, end - 1, true)
      zone.loopEnd = value(ops, 'loop_end', end - 1, zone.loopStart, end - 1, true) + 1
      if (mode === 'loop_sustain') warnings.add('Sustain loops continue through the release fade.')
    } else requirePack(mode === 'no_loop' || mode === 'one_shot', 'Unknown SFZ loop mode.')
    const group = value(ops, 'group', 0, 0, 65535, true)
    const off = value(ops, 'off_by', 0, 0, 65535, true)
    if (group && group === off) zone.group = group
    else if (off) warnings.add('Asymmetric off_by groups were skipped.')
    const params = {
      attack: value(ops, 'ampeg_attack', 0, 0, 10),
      decay: value(ops, 'ampeg_decay', 0.25, 0, 10),
      sustain: value(ops, 'ampeg_sustain', 100, 0, 100) / 100,
      release: value(ops, 'ampeg_release', 0.12, 0, 10),
      ...(mode === 'one_shot' ? { oneShot: 1 } : {}),
    }
    const length = value(ops, 'seq_length', 1, 1, 128, true)
    const entry: Mapping = { zone, params }
    if (length > 1 || ops.has('seq_position')) {
      zone.roundRobin = value(ops, 'seq_position', 1, 1, length, true)
      entry.length = length
      entry.sequence = [region.group, low, high, minVelocity, maxVelocity].join('/')
    }
    scaleKeys(mappings, entry, value(ops, 'pitch_keytrack', 100, -1200, 1200))
  }
  const credit = {
    name: clean(input.name.replace(/\.sfz$/i, '')) || 'SFZ instrument',
    origin: 'SFZ · ' + clean(input.name),
    author: '',
    license: '',
    sourceHash: await hashBlob(input.blob),
  }
  job.progress?.(1)
  return mappedPack(credit, samples, mappings, warnings)
}
