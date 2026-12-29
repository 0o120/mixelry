import { BLOCK, Renderer } from '../engine/render'
import { FALLBACK_LIMIT } from '../media/cache'
import { RENDER_SIZE } from '../media/common'
import { BlobOutput, type OutputWriter } from '../media/encode'
import { waveHeader } from '../media/pcm'
import { selectionPrerollStart } from '../media/render'
import { readBlock } from '../media/stream'
import { printSong, windowFor } from '../media/window'
import { RATE, type Job, type PCM, type Range, type Song, type Sources } from '../model'
import { admHeader } from './adm'
import { Bed, PlaneWriter, type Level } from './mix'
import { channelMask, layouts, validateSpatial, type Layout, type Speaker } from './model'
import { motionBlocks, ObjectPlane } from './motion'
import { spatialGraph, speakerSends } from './routing'

export type SpatialRequest = {
  profileId: string
  action: 'measure' | 'monitor' | 'bed' | 'adm' | 'fold'
  range?: Range
  tail?: boolean
  rate?: number
  bits?: 24 | 32
  dither?: boolean
  cacheBytes?: number
}
export type SpatialReport = {
  layout: Layout
  rate: number
  frames: number
  start: number
  levels: Level[]
  fold: Level[]
  objects: { id: string; level: Level }[]
  warnings: string[]
  bytes: number
  cacheBytes: number
  blob?: Blob
  preview?: PCM
}

/** Reserve all simultaneous native pages before adding misses. A large
 * multichannel source at high playback speed can exceed a full cache in
 * one 16k output block, even with just one active clip. */
async function reserve(r: Renderer, sources: Sources, count: number, job: Job) {
  let wanted = r.reserve(r.frame, Math.ceil(count * r.step))
  while (wanted.bytes > r.stats.limit) {
    if (count <= 1)
      throw Error('The active spatial sources exceed the streaming cache. Freeze some tracks first.')
    count =
      count > BLOCK
        ? Math.max(BLOCK, Math.floor(count / (2 * BLOCK)) * BLOCK)
        : Math.max(1, Math.floor(count / 2))
    wanted = r.reserve(r.frame, Math.ceil(count * r.step))
  }
  for (let i = 0; i < wanted.pages.length; i += 4) {
    job.signal?.throwIfAborted()
    await Promise.all(
      wanted.pages.slice(i, i + 4).map(async ({ id, index }) => {
        const stream = sources[id]?.stream
        if (!stream) throw Error('Missing spatial media. Relink the source first.')
        r.feed(id, index, await readBlock(stream, index))
      }),
    )
  }
  return count
}

export async function renderSpatial(
  song: Song,
  sources: Sources,
  request: SpatialRequest,
  job: Job = {},
  write?: OutputWriter,
): Promise<SpatialReport> {
  job.signal?.throwIfAborted()
  validateSpatial(song)
  const profile = song.spatial?.find((v) => v.id === request.profileId)
  if (!profile) throw Error('Choose an existing spatial profile.')
  const { action, bits = request.action === 'adm' ? 24 : 32 } = request
  if (!['measure', 'monitor', 'bed', 'adm', 'fold'].includes(action) || ![24, 32].includes(bits))
    throw Error('Choose a spatial output and a supported sample depth.')
  const plan = printSong(song, { format: 'wav' })
  const { start, body, rate, frames } = windowFor(plan, { format: 'wav', ...request }, sources)
  const adm = action === 'adm'
  if (adm && (bits !== 24 || rate !== RATE || song.rate !== RATE))
    throw Error('ADM BW64 supports 48 kHz and 24-bit PCM.')
  const order: readonly Speaker[] = layouts[profile.layout]
  const bed = new Bed(order, profile.foldGainDb)
  let blockCount = 0
  const objects = (profile.objects ?? [])
    .filter((feed) => !feed.muted)
    .map((feed) => {
      const path = motionBlocks(feed.points, start, body, frames, rate)
      blockCount += path.length
      if (blockCount > 16384)
        throw Error(
          'This object path needs more than 16,384 motion blocks. Use fewer points or a shorter interval.',
        )
      return new ObjectPlane(feed, profile.layout, path)
    })
  const sourcePlanes = [...bed.planes, ...objects.map((ob) => ob.samples)]
  const sends = speakerSends(profile.routes, order, bed.planes)
  for (const obj of objects) sends.push({ feed: obj.feed, output: obj.samples })
  const graph = spatialGraph(plan, sources, sends)
  const file = action === 'bed' || adm || action === 'fold'
  const output = adm ? sourcePlanes : action === 'fold' ? [bed.left, bed.right] : bed.planes
  const sink = file && !write ? new BlobOutput() : undefined
  const writer = file ? (write ?? sink!.write) : undefined
  const packer = new PlaneWriter(bits, request.dither)
  let bytes = 0
  const append = async (data: Uint8Array<ArrayBuffer>) => {
    // A direct worker write transfers ownership of this buffer. Its view
    // becomes zero-length synchronously as soon as postMessage runs.
    const length = data.length
    await writer!(data, bytes)
    bytes += length
    job.signal?.throwIfAborted()
  }
  if (writer) {
    const header = adm
      ? admHeader(profile.name, profile.layout, objects, frames)
      : waveHeader({
          rate,
          frames,
          bits,
          channels: output.length,
          channelMask: action === 'fold' ? 0x3 : channelMask(profile.layout),
        })
    const payload = frames * output.length * (bits / 8)
    if (sink && header.length + payload + (payload & 1) > FALLBACK_LIMIT)
      throw Error('This bed exceeds the browser download budget. Save directly or choose a shorter interval.')
    await append(header)
  }
  if (action === 'monitor' && frames > rate * 120)
    throw Error('Fold-down preview is limited to two minutes. Select a shorter passage.')
  const preview =
    action === 'monitor'
      ? { rate, channels: [new Float32Array(frames), new Float32Array(frames)] }
      : undefined
  const renderer = new Renderer(graph.song, sources, rate)
  if (request.cacheBytes !== undefined) renderer.cacheLimit(request.cacheBytes)
  renderer.captureMany(graph.taps)
  const first = selectionPrerollStart(plan, start)
  if (first) renderer.seekOutputSample(first)
  renderer.releaseSources((start + body) * renderer.step)
  const streaming = Object.values(sources).some((v) => v.stream)
  const left = new Float32Array(RENDER_SIZE),
    right = new Float32Array(RENDER_SIZE)
  let position = first,
    cacheBytes = 0
  while (position < start + frames) {
    job.signal?.throwIfAborted()
    const offset = position - start
    const end = offset < 0 ? start : offset < body ? start + body : start + frames
    let n = Math.min(RENDER_SIZE, end - position)
    if (streaming) {
      n = await reserve(renderer, sources, n, job)
      cacheBytes = Math.max(cacheBytes, renderer.stats.bytes)
      job.signal?.throwIfAborted()
    }
    graph.begin()
    for (const plane of sourcePlanes) plane.fill(0, 0, n)
    renderer.render(left, right, 0, n)
    graph.verify(n)
    if (renderer.faults || renderer.stats.missingFrames)
      throw Error('A spatial render encountered invalid or missing audio. Check the sources and effects.')
    if (offset >= 0) {
      // ADM writes the separate bed and mono streams before panning.
      // Meters always describe the rendered speaker mix for comparison.
      if (adm) await append(packer.pack(sourcePlanes, n))
      for (const obj of objects) obj.mix(bed.planes, offset, n)
      bed.mix(n)
      if (preview) {
        preview.channels[0].set(bed.left.subarray(0, n), offset)
        preview.channels[1].set(bed.right.subarray(0, n), offset)
      }
      if (writer && !adm) await append(packer.pack(output, n))
    }
    position += n
    job.progress?.((position - first) / (start + frames - first))
  }
  if (writer && bytes % 2) await append(new Uint8Array(1))
  job.signal?.throwIfAborted()
  const levels = bed.meters.map((v) => v.result())
  const fold = bed.fold.map((v) => v.result())
  const warnings = graph.warnings
  if (levels.every((v) => !v.peak)) warnings.push('All speaker channels are silent in this interval.')
  if (levels.some((v) => v.over))
    warnings.push('The speaker mix exceeds 0 dBFS. Reduce sends before integer delivery.')
  else if (levels.some((v) => v.truePeak > 1))
    warnings.push('A speaker exceeds 0 dBTP between samples. Allow more headroom.')
  if (fold.some((v) => v.truePeak > 1))
    warnings.push('The fold-down exceeds 0 dBTP. Lower the monitor level before listening.')
  return {
    layout: profile.layout,
    rate,
    frames,
    start,
    levels,
    fold,
    objects: objects.map((obj) => ({ id: obj.feed.id, level: obj.meter.result() })),
    warnings,
    bytes,
    cacheBytes,
    blob: sink?.file('wav'),
    preview,
  }
}
