import type { Asset, Blobs, Job, Project } from '../model'
import { Bridge } from './bridge'
import { freezeHistory } from './history'
import { hasWriter, releaseWriter, writerToken } from './writer'
import type { Args, Output } from './operations'
import type { Journal, Load } from './projects'
import type { TakeStart, TakeTail } from './takes'
import type { BrowserSearch, Recovery } from './recovery'
import type { MidiPacket, MidiTakeInfo } from './midiFormat'

export { acquireWriter, releaseWriter } from './writer'
export { hashBlob } from './hash'
export type { ProjectFiles } from './archive'
export type { CleanupReport } from './cleanup'
export type { Summary, Journal } from './projects'
export type { TakeInfo, TakeStart, TakeTail } from './takes'
export type { MidiTakeInfo } from './midiFormat'

const documents = new Bridge()
const recordings = new Bridge()
const midiHistory = new Bridge()
const stopped = new Map<string, string>()
const baselines = new Map<string, string>()
const saves = new Map<string, Promise<Blobs>>()
let previous: Project | undefined

/** loadBlobs and checkedParts have just verified every returned Blob in
 * the storage worker. Bind that result to the exact object received here
 * for one decode. Never cache a verification by path, size or asset ID.
 * A new open always reads and verifies the bytes again. */
declare const verified: unique symbol
export type VerifiedMediaId = string & { readonly [verified]: true }
const checkedOriginals = new WeakMap<Blob, VerifiedMediaId>()
function rememberChecks(blobs: Blobs) {
  for (const [id, blob] of blobs) checkedOriginals.set(blob, id as VerifiedMediaId)
}
export function consumeVerifiedMediaId(blob: Blob) {
  const id = checkedOriginals.get(blob)
  if (id) checkedOriginals.delete(blob)
  return id
}

/** Project snapshots are immutable. Transfer only changed revisions and
 * media after the first commit, even for long histories. */
async function publish(project: Project, blobs: Blobs) {
  const { revisions, ...header } = project
  const owner = await writerToken(project.id)
  const prior = previous?.id === project.id ? previous : undefined
  const saved = new Set(prior?.revisions)
  const originals = new Map<string, Blob>()
  for (const id of Object.keys(project.assets)) {
    const blob = blobs.get(id)
    if (blob && (!prior || !Object.hasOwn(prior.assets, id))) originals.set(id, blob)
  }
  const { hash, sealed } = await documents.call('commit', [
    {
      header,
      order: revisions.map((revision) => revision.id),
      changed: revisions.filter((revision) => !saved.has(revision)),
      blobs: originals,
      base: baselines.get(project.id),
      reuse: !!prior,
      owner,
    },
  ])
  baselines.set(project.id, hash)
  previous = project
  return sealed
}

export async function saveProject(project: Project, blobs: Blobs) {
  await saveProjectWithFiles(project, blobs)
}

export function saveProjectWithFiles(project: Project, blobs: Blobs) {
  const before = saves.get(project.id) ?? Promise.resolve()
  const next = before.catch(() => undefined).then(() => publish(project, blobs))
  saves.set(project.id, next)
  return next.finally(() => {
    if (saves.get(project.id) === next) saves.delete(project.id)
  })
}

async function restore(options: Load) {
  const { project, blobs, base, missing } = await documents.call('load', [options])
  freezeHistory(project)
  rememberChecks(blobs)
  if (base) baselines.set(project.id, base)
  else baselines.delete(project.id)
  if (!options.previous && !options.journalId && missing.length === 0) previous = project
  else if (previous?.id === project.id) previous = undefined
  return { project, blobs, missing }
}

export async function loadProject(id: string) {
  const { project, blobs } = await restore({ id })
  return { project, blobs }
}

export async function previousProject(id: string) {
  const { project, blobs } = await restore({ id, previous: true })
  return { project, blobs }
}

export function loadWithMissing(id: string) {
  return restore({ id, allowMissing: true })
}

export function relinkMedia(asset: Asset, file: Blob) {
  return documents.call('relinkAsset', [asset, file])
}

export function recentProjects() {
  return documents.call('recent', [])
}

export function trashedProjects() {
  return documents.call('recent', [true])
}

async function moveProject(id: string, trash: boolean) {
  if (hasWriter(id)) throw new Error('Close the open project before moving it.')
  const owner = await writerToken(id)
  try {
    await documents.call('move', [id, trash, owner])
  } finally {
    releaseWriter(id)
  }
}

export function trashProject(id: string) {
  return moveProject(id, true)
}

export function restoreProject(id: string) {
  return moveProject(id, false)
}

export function previewCleanup() {
  return documents.call('sweep', [false])
}

export function cleanup() {
  return documents.call('sweep', [true])
}

export function pendingSaves(projectId?: string) {
  return documents.call('journalEntries', [projectId])
}

export async function recoverSave(entry: Journal) {
  const { project, blobs } = await restore({ id: entry.projectId, journalId: entry.id })
  return { project, blobs }
}

let archiveTail = Promise.resolve()
function archive<
  K extends 'pack' | 'unpack' | 'backup' | 'restoreBackup' | 'matchMedia' | 'findRetained' | 'linkRetained',
>(op: K, args: Args<K>, job: Job): Promise<Output<K>> {
  const run = archiveTail.then<Output<K>>(async (): Promise<Output<K>> => {
    job.signal?.throwIfAborted()
    const bridge = new Bridge()
    const publishes = op === 'restoreBackup' || op === 'linkRetained'
    const cancel = () => (publishes ? bridge.cancel() : bridge.close(job.signal?.reason))
    job.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const output = await bridge.call(op, args, job)
      // A restore that passed its atomic publication point must report
      // success even when cancellation arrives with the completion reply.
      if (!publishes) job.signal?.throwIfAborted()
      return output
    } finally {
      job.signal?.removeEventListener('abort', cancel)
      bridge.close()
    }
  })
  archiveTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export function packProject(project: Project, blobs: Blobs, full: boolean, job: Job = {}) {
  return archive('pack', [project, blobs, full], job)
}

export function matchMedia(assets: Asset[], files: Blob[], job: Job = {}) {
  return archive('matchMedia', [assets, files], job)
}

export function searchRetained(projectId: string, assets: Asset[], job: Job = {}) {
  const targets = assets.map(({ id, size, rate, channels, frames }) => ({ id, size, rate, channels, frames }))
  return archive('findRetained', [projectId, targets], job)
}

export async function restoreRetained(found: BrowserSearch, job: Job = {}) {
  job.signal?.throwIfAborted()
  const held = hasWriter(found.projectId)
  const owner = await writerToken(found.projectId)
  try {
    const request: Recovery = {
      projectId: found.projectId,
      generation: found.generation,
      matches: found.matches.map(({ id, key, size, mode, before }) => ({ id, key, size, mode, before })),
    }
    return await archive('linkRetained', [request, owner], job)
  } finally {
    if (!held) await releaseWriter(found.projectId)
  }
}

export function completeRecovery(entry: Journal, copyId: string) {
  return documents.call('acknowledge', [entry, copyId])
}

export async function unpackProject(blob: Blob, job: Job = {}) {
  const restored = await archive('unpack', [blob], job)
  freezeHistory(restored.project)
  rememberChecks(restored.blobs)
  return restored
}

export function backupAll(job: Job = {}) {
  return archive('backup', [], job)
}

export function restoreAll(blob: Blob, job: Job = {}) {
  return archive('restoreBackup', [blob], job)
}

/** Obtain the writable from a user gesture. Close confirms the native file
 * write, unlike a download link where only handoff is observable. */
export async function packProjectTo(
  project: Project,
  blobs: Blobs,
  full: boolean,
  destination: WritableStream<Uint8Array>,
  job: Job = {},
) {
  return streamFile((j) => packProject(project, blobs, full, j), destination, job)
}

export function backupAllTo(destination: WritableStream<Uint8Array>, job: Job = {}) {
  return streamFile(backupAll, destination, job)
}

async function streamFile(
  prepare: (part: Job) => Promise<Blob>,
  destination: WritableStream<Uint8Array>,
  job: Job,
) {
  const writer = destination.getWriter()
  try {
    const file = await prepare({
      signal: job.signal,
      progress: (f) => job.progress?.(f * 0.5),
    })
    const step = 2 * 1024 ** 2
    for (let at = 0; at < file.size; at += step) {
      job.signal?.throwIfAborted()
      const bytes = new Uint8Array(await file.slice(at, at + step).arrayBuffer())
      if (bytes.length !== Math.min(step, file.size - at))
        throw new Error('Incomplete read while saving the project.')
      await writer.write(bytes)
      job.progress?.(0.5 + ((at + bytes.length) / file.size) * 0.5)
    }
    job.signal?.throwIfAborted()
    await writer.close()
  } catch (error) {
    await writer.abort(error).catch(() => undefined)
    throw error
  } finally {
    writer.releaseLock()
  }
}

const takeOwners = new Map<string, string>()
let waitingBlocks = 0,
  waitingBytes = 0

export async function beginTake(data: TakeStart) {
  const owner = await writerToken(data.projectId)
  const id = await recordings.call('startTake', [data, owner])
  takeOwners.set(id, owner)
  return id
}

/** Offset is in native capture frames from the start of this take.
 * The worker receives copies. The transport retains its own PCM. */
export async function appendTake(id: string, offset: number, channels: Float32Array[]) {
  const owner = takeOwners.get(id)
  if (!owner) throw new Error('The recording is no longer writable.')
  const bytes = channels.reduce((sum, channel) => sum + channel.byteLength, 0)
  if (waitingBlocks >= 128 || waitingBytes + bytes > 16 * 1024 ** 2) {
    throw new Error(
      'Recording storage is falling behind. Stop to preserve the take. Recovery may contain gaps.',
    )
  }
  waitingBlocks++
  waitingBytes += bytes
  try {
    await recordings.call('append', [id, offset, channels, owner])
  } finally {
    waitingBlocks--
    waitingBytes -= bytes
  }
}

export function pendingTakes(projectId?: string) {
  return recordings.call('pending', [projectId])
}

export function prepareMidiJournal() {
  midiHistory.warm()
}

export async function saveMidiCheckpoint(packet: MidiPacket, previousOwner?: string) {
  const owner = previousOwner ?? (await writerToken(packet.projectId))
  const stamp = await midiHistory.call('appendMidi', [packet, owner])
  return { owner, stamp }
}

/** A quota failure can prevent writing the final stopped flag. Only this
 * page knows that its input path has stopped for this exact checkpoint. */
export function closeMidiCheckpoint(id: string, stamp: string) {
  stopped.set(id, stamp)
}

export async function pendingMidiTakes(projectId?: string): Promise<MidiTakeInfo[]> {
  const list = await documents.call('listMidi', [projectId])
  for (const info of list) if (stopped.get(info.id) === info.stamp) info.active = false
  return list
}

type MidiKey = Pick<MidiTakeInfo, 'id' | 'projectId' | 'stamp'>
async function withMidiTake<T>(key: MidiKey, fn: (owner: string, closed: boolean) => Promise<T>) {
  const temp = !hasWriter(key.projectId)
  const owner = await writerToken(key.projectId)
  try {
    return await fn(owner, stopped.get(key.id) === key.stamp)
  } finally {
    if (temp) await releaseWriter(key.projectId)
  }
}

export function recoverMidiTake(key: MidiKey) {
  return withMidiTake(key, (owner, closed) => midiHistory.call('readMidi', [key, owner, closed]))
}

export function downloadMidiTake(key: MidiKey) {
  return withMidiTake(key, (owner, closed) => midiHistory.call('exportMidi', [key, owner, closed]))
}

export async function discardMidiTake(key: MidiKey) {
  await withMidiTake(key, (owner, closed) => midiHistory.call('dropMidi', [key, owner, closed]))
  stopped.delete(key.id)
}

export function recoverTake(id: string, start = 0, frames?: number) {
  return recordings.call('recover', [id, start, frames])
}

export function finalizeTake(id: string, tail?: TakeTail) {
  return recordings.call('finalize', [id, tail])
}

export async function finalizeTakeBlob(id: string, tail?: TakeTail) {
  return (await finalizeTake(id, tail)).blob
}

/** Call only after the final recording's media and revision are durable,
 * or after the user explicitly discards this take. */
export async function discardTake(id: string) {
  const { projectId } = await recordings.call('takeInfo', [id])
  const temporary = !hasWriter(projectId)
  const owner = await writerToken(projectId)
  try {
    await recordings.call('discard', [id, projectId, owner])
    takeOwners.delete(id)
  } finally {
    if (temporary) await releaseWriter(projectId)
  }
}

export async function spaceInfo() {
  const manager = navigator.storage
  const [space, persisted] = await Promise.all([
    manager?.estimate?.().catch(() => undefined),
    manager?.persisted?.().catch(() => false),
  ])
  return { usage: space?.usage ?? 0, quota: space?.quota ?? 0, persisted: persisted ?? false }
}

export async function requestPersistence() {
  return navigator.storage?.persist?.() ?? false
}
