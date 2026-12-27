import { midiClip, newTrack } from '../../domain'
import type { Job } from '../../model'
import type { Studio } from '../../studio'
import { code } from '../common'
import { mediaTask } from '../index'
import type { BankSummary, Pack, SourceFile } from './types'

type Pending = {
  project: string
  start: number
  bank?: { file: SourceFile; summary: BankSummary; index: number }
  ready?: Pack
}
const staged = new WeakMap<Studio, Pending>()

export function pending(u: Studio) {
  const entry = staged.get(u)
  if (entry?.project === u.project.id) return entry
  staged.delete(u)
}
export function discard(u: Studio) {
  staged.delete(u)
  u.notify()
}

function selected(file: File): SourceFile {
  return { blob: file, name: file.name, path: file.webkitRelativePath || file.name }
}

export async function importPacks(u: Studio, files: File[], start: number, job: Job): Promise<boolean> {
  let definitions = files.filter((f) => /\.(sf2|sf3|sfz|mxpack)$/i.test(f.name))
  if (!definitions.length && files.length === 1) {
    const header = new Uint8Array(await files[0].slice(0, 12).arrayBuffer())
    if (code(header) === 'RIFF' && code(header, 8) === 'sfbk') definitions = [files[0]]
  }
  if (!definitions.length) return false
  if (definitions.length > 1) throw new Error('Choose one instrument definition and its samples at a time.')
  const source = definitions[0]
  const file = selected(source)
  if (!/\.sfz$/i.test(source.name) && files.length !== 1)
    throw new Error('Open each SoundFont or instrument pack on its own.')
  const entry: Pending = { project: u.project.id, start }
  if (/\.sfz$/i.test(source.name)) {
    const samples = files.filter((f) => f !== source).map(selected)
    entry.ready = await mediaTask<Pack>({ op: 'sfz', file, samples }, job)
  } else if (/\.mxpack$/i.test(source.name)) {
    entry.ready = await mediaTask<Pack>({ op: 'pack', file }, job)
  } else {
    const summary = await mediaTask<BankSummary>({ op: 'fontList', file }, job)
    entry.bank = { file, summary, index: 0 }
  }
  job.signal?.throwIfAborted()
  staged.set(u, entry)
  u.open('packs')
  return true
}

export async function mapPreset(u: Studio, index: number) {
  const entry = pending(u)
  if (!entry?.bank) return
  const bank = entry.bank
  u.open()
  await u.work('Map SoundFont samples', async (job) => {
    const ready = await mediaTask<Pack>({ op: 'fontPreset', file: bank.file, index }, job)
    job.signal?.throwIfAborted()
    entry.ready = ready
    bank.index = index
    u.open('packs')
  })
}

export function installPack(u: Studio) {
  const entry = pending(u)
  const pack = entry?.ready
  if (!entry || !pack || !u.writable()) return
  const { credit, files, instrument, warnings } = pack
  const track = newTrack('instrument', credit.name, u.song.tracks.length)
  track.instrument = instrument
  track.notes = [credit.origin, credit.author, credit.license, ...warnings]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000)
  const clip = midiClip(u.song, Math.max(0, Math.round(entry.start)), track.name)
  track.clips.push(clip)
  u.edit(
    'Import instrument pack',
    (s) => {
      s.tracks.push(track)
    },
    files.filter((file) => !u.library.has(file.asset.id)),
  )
  if (!u.song.tracks.some((t) => t.id === track.id)) return
  delete entry.ready
  if (!entry.bank) staged.delete(u)
  u.panel = undefined
  u.dock = 'piano'
  u.select(track.id, clip.id)
  u.alert(credit.name + ' · ' + files.length + ' local sample' + (files.length === 1 ? '' : 's'))
}
