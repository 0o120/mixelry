import type { Job, MediaFile, PCM } from '../model'
import { hashBlob, hashBytes } from '../storage/hash'
import type { VerifiedMediaId } from '../storage'
import { clean, code, readBytes } from './common'
import { decodePcm, inspectPcm, recordingWave, type PcmLayout } from './pcm'
import { Preview } from './preview'
import { MIN_PAGEABLE_BYTES } from './residency'
import { streamSource, useStream } from './stream'
import { portion, type DecodeResult } from './types'
import { stillType } from './video/signature'

const pcmContainers = ['RIFF', 'RIFX', 'RF64', 'BW64', 'FORM']

async function media(
  file: Blob,
  name: string,
  decoded: DecodeResult,
  job: Job,
  knownId?: string,
  layout?: PcmLayout,
): Promise<MediaFile> {
  const id = knownId ?? (await hashBlob(file, job))
  job.signal?.throwIfAborted()
  const { pcm, codec, bits, metadata } = decoded
  if (pcm.stream) pcm.stream.id = id
  const base = clean(name.replaceAll('\\', '/').split('/').pop() || 'Audio', 255)
  const result: MediaFile = {
    asset: {
      id,
      name: base && base !== '.' && base !== '..' ? base : 'Audio',
      rate: pcm.rate,
      frames: pcm.stream?.frames ?? pcm.channels[0]?.length ?? Number(metadata?.pictureDuration),
      channels: pcm.channels.length,
      codec,
      size: file.size,
      ...(bits ? { bits: metadata?.validBits ? Number(metadata.validBits) : bits } : {}),
      ...(metadata && Object.keys(metadata).length ? { metadata } : {}),
    },
    blob: file,
    pcm,
  }
  if (layout && !pcm.stream && layout.frames * layout.channels * 4 >= MIN_PAGEABLE_BYTES) {
    const preview = new Preview(layout.channels, layout.frames)
    preview.add(pcm.channels, layout.frames)
    result.paging = { id, layout, peaks: preview.finish(), previewStride: preview.stride }
  }
  return result
}

/** A verified identity can only come from a just-checked storage result.
 * Still parse the file and measure its real rate, layout and duration. */
export function decodeFile(
  file: Blob,
  name: string,
  job: Job = {},
  temporary = false,
  verifiedId?: VerifiedMediaId,
): Promise<MediaFile> {
  return decodeSource(file, name, job, temporary, verifiedId)
}

/** Folder scans can skip a known digest before decoding. The digest is
 * computed here from this exact Blob and never supplied by an index. */
export async function decodeIfNew(file: File, known: ReadonlySet<string>, temporary: boolean, job: Job = {}) {
  job.signal?.throwIfAborted()
  const bytes = file.size <= 65536 ? await readBytes(file, 0, file.size) : undefined
  const id = bytes ? hashBytes(bytes) : await hashBlob(file, portion(job, 0, 0.15))
  job.signal?.throwIfAborted()
  if (known.has(id)) return { id }
  if (bytes && pcmContainers.includes(code(bytes))) {
    const decoded = await decodePcm(bytes, portion(job, 0.15, 1))
    return { id, file: await media(file, file.name, decoded, job, id) }
  }
  return { id, file: await decodeSource(file, file.name, portion(job, 0.15, 1), temporary, id) }
}

async function decodeSource(
  file: Blob,
  name: string,
  job: Job,
  temporary: boolean,
  digest?: string,
): Promise<MediaFile> {
  job.signal?.throwIfAborted()
  if (file.size < 12) throw new Error('No readable audio header. Try a PCM WAV or FLAC file.')
  const header = await readBytes(file, 0, 12)
  const signature = code(header)
  const mime = stillType(header)
  const decoding = digest ? job : portion(job, 0, 0.85)
  let decoded: DecodeResult
  let paging: PcmLayout | undefined
  if (mime) {
    decoded = await (await import('./video/inspect')).still(file, mime)
  } else if (pcmContainers.includes(signature)) {
    const layout = await inspectPcm(file)
    if (useStream(layout)) {
      const { codec, bits, metadata } = layout
      decoded = { pcm: await streamSource('', file, layout, decoding), codec, bits, metadata }
    } else {
      decoded = await decodePcm(file, decoding, layout)
      if (!temporary) paging = layout
    }
  } else if (signature === 'fLaC') {
    const { decodeFlac } = await import('./flac')
    decoded = await decodeFlac(file, decoding)
  } else {
    const { decodeContainer } = await import('./containers')
    const id = digest ?? (await hashBlob(file, portion(job, 0, 0.15)))
    decoded = await decodeContainer(file, digest ? job : portion(job, 0.15, 1), temporary ? undefined : id)
    return media(file, name, decoded, job, id)
  }
  return media(file, name, decoded, portion(job, 0.85, 1), digest, paging)
}

export async function encodeRecording(pcm: PCM, name: string, job: Job = {}): Promise<MediaFile> {
  if (pcm.stream) throw new Error('Use an offline bounce to encode a streamed clip.')
  const file = recordingWave(pcm, portion(job, 0, 0.5))
  if (useStream({ frames: pcm.channels[0].length, channels: pcm.channels.length }))
    return decodeFile(file, name, portion(job, 0.5, 1))
  const metadata = pcm.channels.length > 2 ? { channelMask: '0x0', validBits: '32' } : undefined
  const layout =
    pcm.channels[0].byteLength * pcm.channels.length >= MIN_PAGEABLE_BYTES
      ? await inspectPcm(file)
      : undefined
  return media(
    file,
    name,
    { pcm, codec: 'WAV float', bits: 32, metadata },
    portion(job, 0.5, 1),
    undefined,
    layout,
  )
}
