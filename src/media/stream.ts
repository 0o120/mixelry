import type { Job, PCM } from '../model'
import { BLOCK_FRAMES, readBytes, READ_SIZE, RESIDENT_BYTES } from './common'
import { readPcmFrames, type PcmLayout } from './pcm'
import { Preview } from './preview'
import type { StreamSource } from './types'

export { BLOCK_FRAMES, RESIDENT_BYTES }

export async function readWindow(
  stream: StreamSource,
  start: number,
  end: number,
  destination?: Float32Array[],
): Promise<Float32Array[]> {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > stream.frames ||
    end < start
  )
    throw new RangeError('Invalid media window.')
  const count = end - start
  if (count * stream.channels * 4 > RESIDENT_BYTES) throw new RangeError('Request a smaller audio window.')
  const planes = Array.from({ length: stream.channels }, (_, c) => {
    const provided = destination?.[c]
    if (!provided || provided.length < count) return new Float32Array(count)
    return provided.length === count ? provided : provided.subarray(0, count)
  })
  if (!count) return planes
  const layout = stream.layout
  if ('index' in layout) {
    const { readFlacWindow } = await import('./flac')
    await readFlacWindow(stream.blob, layout, start, end, planes)
    return planes
  }
  const offset = layout.offset + start * layout.stride
  const bytes = await readBytes(stream.blob, offset, count * layout.stride)
  readPcmFrames(layout, new DataView(bytes.buffer), planes, 0)
  return planes
}

export function readBlock(stream: StreamSource, index: number, destination?: Float32Array[]) {
  const start = index * stream.blockSize
  if (!Number.isSafeInteger(index) || index < 0 || start >= stream.frames)
    return Promise.reject(new RangeError('Invalid media block.'))
  return readWindow(stream, start, Math.min(stream.frames, start + stream.blockSize), destination)
}

export function useStream(layout: { frames: number; channels: number }) {
  return layout.frames * layout.channels * 4 > RESIDENT_BYTES
}

export async function streamSource(id: string, blob: Blob, layout: PcmLayout, job: Job = {}): Promise<PCM> {
  const { channels, frames, rate, stride } = layout
  const preview = new Preview(channels, frames)
  const stream: StreamSource = {
    id,
    frames,
    channels,
    blockSize: BLOCK_FRAMES,
    blob,
    layout,
    previewStride: preview.stride,
  }
  const chunk = Math.max(1, Math.floor(READ_SIZE / stride))
  let data: Float32Array[] | undefined
  for (let start = 0; start < frames; start += chunk) {
    job.signal?.throwIfAborted()
    const end = Math.min(frames, start + chunk)
    data = await readWindow(stream, start, end, data)
    preview.add(data, end - start)
    job.progress?.(end / frames)
  }
  return { rate, channels: preview.finish(), stream }
}
