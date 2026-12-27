import type { Job } from '../model'
import { pack, unpack } from './archive'
import { backup, restoreBackup } from './backup'
import { sweep } from './cleanup'
import { relinkAsset, matchMedia } from './mediaStore'
import { acknowledge, commit, journalEntries, load, recent, move } from './projects'
import { findRetained, linkRetained } from './recovery'
import { append, discard, finalize, pending, recover, startTake, takeInfo } from './takes'
import { appendMidi, listMidi, readMidi, dropMidi, exportMidi } from './midi'

const operations = {
  commit,
  journalEntries,
  load,
  recent,
  relinkAsset,
  matchMedia,
  findRetained,
  linkRetained,
  move,
  sweep,
  acknowledge,
  startTake,
  append,
  discard,
  pending,
  recover,
  finalize,
  takeInfo,
  appendMidi,
  listMidi,
  readMidi,
  exportMidi,
  dropMidi,
  pack,
  unpack,
  backup,
  restoreBackup,
}
export type Operation = keyof typeof operations
export type Args<K extends Operation> = Parameters<(typeof operations)[K]>
export type Output<K extends Operation> = Awaited<ReturnType<(typeof operations)[K]>>
export type Request = { version: 1; id: number; op: Operation; args: unknown[] }
export type Cancel = { version: 1; id: number; cancel: true }
export type Reply = { version: 1; id: number } & (
  { result: unknown } | { progress: number } | { error: string; name: string }
)

export async function execute(request: Request, job: Job): Promise<unknown> {
  const { op, args } = request
  if (request.version !== 1 || !Object.hasOwn(operations, op)) throw new Error('Unknown storage operation.')
  const argsWithJob = [
    'pack',
    'unpack',
    'backup',
    'restoreBackup',
    'matchMedia',
    'findRetained',
    'linkRetained',
  ].includes(op)
    ? [...args, job]
    : args
  return Reflect.apply(operations[op], undefined, argsWithJob)
}
