import type { Print, Printed } from '../delivery'
import type { BatchPlan } from './matrix'
import { MAX_FILES } from './state'

export type ReferenceFile = Pick<Printed, 'name' | 'bytes' | 'start' | 'end'> & {
  key: string
  sha256: string
  inputs: string
  frames: number
  rate: number
  channels: number
  issue?: string
}
export type Reference = { revision: string; files: ReferenceFile[]; partial: boolean; gameManifest?: string }
export type Change = 'Unchanged' | 'New' | 'Changed' | 'Renamed' | 'Check failed' | 'Uncertain'

const validDigest = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const validName = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length > 0 &&
  s.length <= 256 &&
  s !== '.' &&
  s !== '..' &&
  !/[/\\]/.test(s) &&
  !s.includes('\0')
const count = (n: number) => Number.isSafeInteger(n) && n > 0

export function readManifest(raw: unknown): Reference {
  const invalid = 'Choose an intact mixelry batch report from a supported version.'
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('mode' in raw) ||
    raw.mode !== 'matrix' ||
    !('batchVersion' in raw) ||
    raw.batchVersion !== 1 ||
    !('revision' in raw) ||
    !validName(raw.revision) ||
    !('files' in raw) ||
    !Array.isArray(raw.files) ||
    !raw.files.length ||
    raw.files.length > MAX_FILES
  )
    throw Error(invalid)
  const keys = new Set<string>(),
    names = new Set<string>()
  const files = raw.files.map((f: Printed): ReferenceFile => {
    const m = f?.matrix
    if (
      !f ||
      !validName(f.name) ||
      names.has(f.name) ||
      !count(f.bytes) ||
      !validDigest(f.sha256) ||
      !Number.isSafeInteger(f.start) ||
      f.start < 0 ||
      !count(f.end) ||
      f.end <= f.start ||
      !count(f.report?.frames) ||
      ![1, 2].includes(f.report.channels) ||
      ![44100, 48000, 88200, 96000].includes(f.report.rate) ||
      !m ||
      typeof m.key !== 'string' ||
      !m.key ||
      m.key.length > 4096 ||
      keys.has(m.key) ||
      !validDigest(m.inputs)
    )
      throw Error(invalid)
    keys.add(m.key)
    names.add(f.name)
    return {
      key: m.key,
      name: f.name,
      bytes: f.bytes,
      sha256: f.sha256,
      inputs: m.inputs,
      frames: f.report.frames,
      rate: f.report.rate,
      channels: f.report.channels,
      start: f.start,
      end: f.end,
    }
  })
  const gameManifest = 'gameManifest' in raw ? raw.gameManifest : undefined
  if (gameManifest !== undefined && !validDigest(gameManifest)) throw Error(invalid)
  return { revision: raw.revision, files, partial: 'deltaFrom' in raw, gameManifest }
}

export function compareFile(file: Print, prior: ReferenceFile | undefined): Change {
  if (!prior) return 'New'
  if (prior.issue) return 'Check failed'
  if (!file.matrix?.inputs) return 'Uncertain'
  if (
    file.matrix.inputs !== prior.inputs ||
    file.frames !== prior.frames ||
    file.start !== prior.start ||
    file.end !== prior.end ||
    file.options.rate !== prior.rate ||
    file.options.channels !== prior.channels
  )
    return 'Changed'
  return file.name === prior.name ? 'Unchanged' : 'Renamed'
}

export function compareBatch(plan: BatchPlan, reference: Reference) {
  const prior = new Map(reference.files.map((f) => [f.key, f]))
  const changes = plan.files.map((file) => {
    const key = file.matrix!.key
    const change = compareFile(file, prior.get(key))
    prior.delete(key)
    return change
  })
  const files = plan.files.filter((_, i) => changes[i] !== 'Unchanged')
  const delta: BatchPlan = {
    ...plan,
    files,
    deltaFrom: reference.revision,
    bytes: files.reduce((n, f) => n + f.estimate, 0),
    name: plan.name.slice(0, -4) + ' - updates.zip',
  }
  return { changes, delta, removed: [...prior.values()] }
}
