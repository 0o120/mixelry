import { audioClip, clamp, cleanName, newTrack } from './domain'
import { decode, decodeTemporary, recording } from './media'
import { readWindow } from './media/stream'
import { portion } from './media/types'
import type { Asset, Entry, Job, MediaFile, PCM, Song } from './model'
import type { Studio } from './studio'
import { catalog, collect, type LibraryRow } from './library/catalog'
import { directoryIndex } from './library/directory'
import { scan } from './library/scanClient'
import { matchPlan, type Matching, type MatchPlan } from './library/match'

export { catalog, matchPlan }
export { catalogAssets } from './library/catalog'

function add(u: Studio, media: MediaFile[], ids: string[], group: string, license?: string) {
  if (!u.writable()) throw new Error('Open an editable project before collecting audio.')
  if (media.some((file) => !file.asset.channels))
    throw new Error('Only audio sources belong in this collection.')
  const unique = new Map<string, MediaFile>()
  for (const file of media)
    if (!unique.has(file.asset.id) && !u.library.has(file.asset.id)) unique.set(file.asset.id, file)
  u.edit('Collect local audio', (s) => collect(s, ids, group, license), [...unique.values()])
  if ([...unique.keys()].some((digest) => !u.library.has(digest)))
    throw new Error('Audio could not be added to the project.')
  return { added: unique.size, duplicates: ids.length - unique.size }
}
export function addCollection(u: Studio, media: MediaFile[], group: string, license?: string) {
  return add(
    u,
    media,
    media.map((f) => f.asset.id),
    group,
    license,
  )
}
export async function indexFiles(u: Studio, files: File[], group: string, job: Job) {
  const project = u.project.id
  const known = [...u.library.values()].filter((file) => file.asset.channels > 0).map((file) => file.asset.id)
  const result = await scan({ mode: 'collect', files, group, known }, job)
  job.signal?.throwIfAborted()
  if (project !== u.project.id) throw Error('The project changed. Select your files again.')
  return {
    ...add(
      u,
      result.media,
      result.found.map((i) => i.id),
      group,
    ),
    issues: result.issues,
    skipped: result.skipped,
    elapsedMs: result.elapsedMs,
  }
}
/** Each local starter is a single isolated percussion hit from the bundled
 * synthesis model. No recordings, scores or song patterns are distributed. */
export async function installKit(u: Studio, job: Job) {
  const project = u.project.id
  const [{ prepareKit }, { installBank }] = await Promise.all([
    import('./library/kit-client'),
    import('./library/install-bank'),
  ])
  const bank = await prepareKit('studio', job)
  job.signal?.throwIfAborted()
  if (u.project.id !== project) throw new Error('The project changed. Select the kit again.')
  return installBank(u, bank, 'collect')
}
function addTrack(song: Song, a: Asset, at: number, frames?: number) {
  const c = audioClip(a, at)
  if (frames) c.length = frames
  const track = newTrack('audio', c.name, song.tracks.length)
  track.clips.push(c)
  return { track, c }
}
export function dropToTrack(u: Studio, a: Asset, at: number) {
  const { track, c } = addTrack(u.song, a, at)
  u.edit('Insert library clip', (s) => {
    s.tracks.push(track)
  })
  if (u.song.tracks.some((t) => t.id === track.id)) u.select(track.id, c.id)
}
export function checkIdentity(expected: Asset, actual: Asset) {
  if (
    expected.id !== actual.id ||
    actual.rate !== expected.rate ||
    actual.channels !== expected.channels ||
    actual.size !== expected.size ||
    actual.frames !== expected.frames
  )
    throw new Error('This file changed. Reconnect the folder and select the new version.')
}
export async function resolveItem(u: Studio, row: LibraryRow, job: Job, temporary = true) {
  job.signal?.throwIfAborted()
  const { asset } = row
  const current = u.library.get(asset.id)
  if (current) {
    checkIdentity(asset, current.asset)
    return current
  }
  const input = directoryIndex.selected(asset.id)
  if (!input) throw new Error('Reconnect the original files before using this indexed sound.')
  try {
    const file = await (temporary ? decodeTemporary : decode)(input, asset.name, job)
    checkIdentity(asset, file.asset)
    job.signal?.throwIfAborted()
    return file
  } catch (error) {
    job.signal?.throwIfAborted()
    directoryIndex.disconnect(asset.id)
    throw error
  }
}
async function planes(pcm: PCM, frames: number, preview: boolean, job: Job): Promise<PCM> {
  const count = pcm.stream?.channels ?? pcm.channels.length
  const keep = preview ? Math.min(2, count) : count
  if (!preview && (count > 8 || count * frames * 4 > 128 * 1024 ** 2))
    throw new Error(
      'Match up to eight channels and 128 MiB of samples. Insert the original for larger audio.',
    )
  if (!pcm.stream)
    return { rate: pcm.rate, channels: pcm.channels.slice(0, keep).map((c) => c.slice(0, frames)) }
  const channels = Array.from({ length: keep }, () => new Float32Array(frames))
  const size = Math.floor((8 * 1024 * 1024) / (4 * count))
  for (let first = 0; first < frames; first += size) {
    job.signal?.throwIfAborted()
    const stop = Math.min(frames, first + size)
    const raw = await readWindow(pcm.stream, first, stop)
    for (let i = 0; i < keep; i++) channels[i].set(raw[i], first)
    job.progress?.(stop / frames)
  }
  return { channels, rate: pcm.rate }
}
async function conform(pcm: PCM, plan: MatchPlan, preview: boolean, job: Job) {
  const raw = await planes(pcm, plan.sourceFrames, preview, portion(job, 0, 0.12))
  if (!plan.shifted) return raw
  const { stretch } = await import('./engine/stretch')
  return stretch(raw, { ...plan.options, quality: preview ? 'draft' : 'studio' }, portion(job, 0.12, 1))
}
function provenance(song: Song, entry: Entry, source: Asset, output: Asset, plan?: MatchPlan) {
  const to = catalog(song, output.id)
  if (entry.tags && !to.tags) to.tags = [...entry.tags]
  if (entry.collection && !to.collection) to.collection = entry.collection
  if (entry.favorite !== undefined && to.favorite === undefined) to.favorite = entry.favorite
  if (entry.rating !== undefined && to.rating === undefined) to.rating = entry.rating
  const credit = entry.license || source.metadata?.packLicense || source.metadata?.mixelryLicense
  if (credit && !to.license) to.license = credit
  if (to.bpm === undefined && entry.bpm) to.bpm = plan?.followsTempo ? plan.bpm : entry.bpm
  if (to.key === undefined && entry.key !== undefined)
    to.key = (entry.key + (plan?.options.semitones ?? 0) + 12) % 12
}
export async function insertItem(
  u: Studio,
  row: LibraryRow,
  at: number,
  settings: Matching | undefined,
  job: Job,
) {
  if (!u.writable()) throw new Error('Open an editable project before inserting a sound.')
  const before = u.song
  const plan = settings ? matchPlan(before, row.asset, row.entry, at, settings) : undefined
  const original = await resolveItem(u, row, portion(job, 0, plan?.shifted ? 0.23 : 1), !!plan?.shifted)
  let file = original
  if (plan?.shifted) {
    const audio = await conform(original.pcm, plan, false, portion(job, 0.23, 0.85))
    file = await recording(
      audio,
      cleanName(original.asset.name.replace(/\.[^.]+$/, '')) + ' aligned.wav',
      portion(job, 0.85, 1),
    )
    file.asset.metadata = {
      ...file.asset.metadata,
      sourceHash: original.asset.id,
      originalSample: original.asset.name,
      shiftSemitones: String(plan.options.semitones),
      sourceBpm: String(row.entry.bpm ?? ''),
      destinationBpm: String(plan.bpm),
    }
  }
  job.signal?.throwIfAborted()
  if (before !== u.song) throw new Error('The arrangement changed. Insert this sound again.')
  const existing = u.library.has(file.asset.id)
  const { track, c } = addTrack(before, file.asset, at, plan?.frames)
  u.edit(
    plan?.shifted ? 'Insert matched library sound' : 'Insert library clip',
    (s) => {
      if (!existing || row.peaks) provenance(s, row.entry, original.asset, file.asset, plan)
      s.tracks.push(track)
    },
    existing ? [] : [file],
  )
  if (!u.song.tracks.some((t) => t.id === track.id))
    throw new Error('Insertion failed. Check that the project is writable.')
  u.select(track.id, c.id)
}

export class Preview {
  private generation = 0
  private player?: AudioBufferSourceNode
  private gain?: GainNode
  private pending?: AbortController
  private factor = 1
  stop() {
    this.generation++
    this.pending?.abort()
    this.pending = undefined
    if (this.player) {
      const when = this.player.context.currentTime
      this.gain?.gain.setTargetAtTime(0, when, 0.003)
      try {
        this.player.stop(when + 0.018)
      } catch {}
    }
    this.player = undefined
    this.gain = undefined
  }
  adjust(db: number) {
    if (this.gain)
      this.gain.gain.setTargetAtTime(
        this.factor * 10 ** (clamp(db, -60, 0) / 20),
        this.gain.context.currentTime,
        0.01,
      )
  }
  async hit(u: Studio, pcm: PCM, velocity: number, db: number, done: () => void) {
    this.stop()
    const token = this.generation
    if (u.capture.busy) throw new Error('Finish recording before auditioning percussion.')
    if (!globalThis.AudioContext)
      throw new Error('Web Audio is unavailable. You can still collect and render this kit.')
    await u.transport.resume()
    if (token !== this.generation) return
    this.play(
      u.transport.context!,
      pcm,
      db,
      token,
      done,
      (clamp(velocity, 1, 127) / 127) * 10 ** (-3 / 20),
      3 / pcm.rate,
    )
  }
  async start(
    u: Studio,
    a: Asset,
    info: Entry | undefined,
    db: number,
    tempo: boolean,
    key: boolean,
    done: () => void,
  ) {
    this.stop()
    const token = this.generation
    if (u.capture.busy) throw Error('Finish the recording before previewing audio.')
    if (!globalThis.AudioContext)
      throw Error('This browser does not provide Web Audio. Insertion and offline printing remain available.')
    const controller = (this.pending = new AbortController())
    const job = { signal: controller.signal }
    const plan = matchPlan(u.song, a, info, Math.round(u.cursor()), { tempo, key }, true)
    await u.transport.resume()
    job.signal.throwIfAborted()
    const context = u.transport.context!
    const source = await resolveItem(
      u,
      { asset: a, entry: info ?? { assetId: a.id }, collected: u.library.has(a.id), available: true },
      job,
    )
    const result = await conform(source.pcm, plan, true, job)
    if (token !== this.generation) return
    this.play(context, result, db, token, done)
  }
  private play(
    context: AudioContext,
    result: PCM,
    db: number,
    token: number,
    done: () => void,
    factor = 1,
    attack = 0.006,
  ) {
    this.factor = factor
    const buffer = context.createBuffer(result.channels.length, result.channels[0].length, result.rate)
    for (let c = 0; c < buffer.numberOfChannels; c++) buffer.getChannelData(c).set(result.channels[c])
    const player = (this.player = context.createBufferSource()),
      gain = (this.gain = context.createGain())
    const envelope = context.createGain()
    const now = context.currentTime
    const edge = Math.min(0.006, buffer.duration / 4)
    envelope.gain.setValueAtTime(0, now)
    envelope.gain.linearRampToValueAtTime(1, now + Math.min(attack, edge))
    envelope.gain.setValueAtTime(1, now + buffer.duration - edge)
    envelope.gain.linearRampToValueAtTime(0, now + buffer.duration)
    gain.gain.value = factor * 10 ** (clamp(db, -60, 0) / 20)
    player.buffer = buffer
    player.connect(envelope)
    envelope.connect(gain)
    gain.connect(context.destination)
    player.onended = () => {
      player.disconnect()
      envelope.disconnect()
      gain.disconnect()
      if (token === this.generation) {
        this.player = undefined
        this.gain = undefined
        this.pending = undefined
        done()
      }
    }
    player.start(now)
  }
}
