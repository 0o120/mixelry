import { EncodedPacketSink, type InputVideoTrack } from 'mediabunny'
import { RATE } from '../../model'
import type { DecodeResult } from '../types'

export async function still(file: Blob, mime: string): Promise<DecodeResult> {
  if (file.size > 64 * 1024 * 1024) throw new Error('Choose a still image smaller than 64 MiB.')
  if (typeof createImageBitmap !== 'function')
    throw new Error('Image decoding is unavailable in this browser worker.')
  const image = await createImageBitmap(file.slice(0, file.size, mime))
  try {
    if (!image.width || !image.height || image.width * image.height > 64 * 1024 * 1024)
      throw new Error('Choose a still image under 64 megapixels.')
    return {
      codec: mime.slice(6).toUpperCase(),
      pcm: { rate: RATE, channels: [] },
      metadata: {
        pictureKind: 'still',
        pictureDuration: String(RATE * 5),
        pictureMime: mime,
        width: String(image.width),
        height: String(image.height),
      },
    }
  } finally {
    image.close()
  }
}

const commonRates = [12, 15, 24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 100, 120]

export async function videoInfo(track: InputVideoTrack, container: string): Promise<Record<string, string>> {
  const width = await track.getDisplayWidth()
  const height = await track.getDisplayHeight()
  if (width < 1 || height < 1 || width * height > 64 * 1024 * 1024)
    throw new Error('Invalid or unsupported video dimensions.')
  const codec = await track.getCodec()
  const first = Math.max(0, await track.getFirstTimestamp())
  const duration = (await track.computeDuration()) - first
  if (!(duration > 0) || !Number.isFinite(duration) || duration * RATE > 1e12)
    throw new Error('Invalid video duration.')
  // Estimate a project grid from actual presentation timestamps. The decoder
  // still uses the packet timestamps for all frame selection, including VFR.
  const stamps: number[] = []
  const sink = new EncodedPacketSink(track)
  for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
    stamps.push(packet.timestamp)
    if (stamps.length === 121) break
  }
  stamps.sort((a, b) => a - b)
  const differences = stamps
    .slice(1)
    .map((value, i) => value - stamps[i])
    .filter((value) => value > 0)
  differences.sort((a, b) => a - b)
  const median = differences[Math.floor(differences.length / 2)] || 1 / 30
  const variable = differences.some((delta) => Math.abs(delta - median) > Math.max(0.0015, median * 0.1))
  const meanRate =
    stamps.length > 1 ? (stamps.length - 1) / (stamps[stamps.length - 1] - stamps[0]) : 1 / median
  const estimate = Math.max(1, Math.min(240, variable ? 1 / median : meanRate))
  const nearest = commonRates.reduce((best, fps) =>
    Math.abs(fps - estimate) < Math.abs(best - estimate) ? fps : best,
  )
  const fps = Math.abs(nearest - estimate) < 0.02 ? nearest : estimate
  return {
    pictureKind: 'video',
    videoCodec: codec?.toUpperCase() ?? 'Unknown video',
    pictureDuration: String(Math.max(1, Math.round(duration * RATE))),
    pictureMime:
      container === 'WebM'
        ? 'video/webm'
        : container === 'Matroska'
          ? 'video/x-matroska'
          : container === 'QuickTime'
            ? 'video/quicktime'
            : 'video/mp4',
    fps: String(fps),
    variableRate: String(variable),
    videoStart: String(first),
    width: String(width),
    height: String(height),
  }
}
