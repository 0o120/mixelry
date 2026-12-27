import {
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  CanvasSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  VideoSampleSink,
  WEBM,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { RATE, type Job } from '../../model'
import { READ_SIZE } from '../common'
import { BlobOutput, type Encoder, type OutputWriter } from '../encode'
import { FALLBACK_LIMIT } from '../cache'
import type { ExportReport } from '../types'
import { WebmTiming } from '../webm'
import { pictureCount, pictures } from './items'
import type {
  Container,
  Movie,
  MovieReport,
  MovieOptions,
  MovieRequest,
  VideoProbe,
  VideoChoice,
} from './jobs'
import { PictureRenderer } from './scene'

type Painter = (context: OffscreenCanvasRenderingContext2D, frame: number) => Promise<void>
type Mux = {
  encode: Encoder
  finish: () => Promise<void>
  count: () => number
  drawUntil: (frame: number) => Promise<void>
}

async function mux(
  options: MovieOptions,
  paint: Painter,
  withAudio: boolean,
  job: Job,
  write: OutputWriter,
): Promise<Mux> {
  const { format, width, bitrate, fps, range } = options
  const height = (width * 9) / 16
  const frames = range.end - range.start
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(range.start) || range.start < 0)
    throw new Error('Choose a nonempty video range.')
  if (!Number.isFinite(fps) || fps < 1 || fps > 240) throw new Error('Choose a valid video frame rate.')
  if (
    ![640, 1280, 1920].includes(width) ||
    !Number.isInteger(bitrate) ||
    bitrate < 300000 ||
    bitrate > 30000000
  )
    throw new Error('Invalid video output settings.')
  if (format !== 'mp4' && format !== 'webm') throw new Error('Select MP4 or WebM for video delivery.')
  const mp4 = format === 'mp4'
  const audioCodec = mp4 ? 'aac' : 'opus'
  const videoCodec = mp4 ? 'avc' : 'vp9'
  if (
    typeof OffscreenCanvas === 'undefined' ||
    !(await canEncodeVideo(videoCodec, { width, height, bitrate, frameRate: fps }))
  )
    throw new Error(
      'Local ' +
        videoCodec.toUpperCase() +
        ' encoding is unavailable at this size. Choose another format or export audio only.',
    )
  if (
    withAudio &&
    !(await canEncodeAudio(audioCodec, { numberOfChannels: 2, sampleRate: RATE, bitrate: 192000 }))
  )
    throw new Error(
      'Local ' +
        audioCodec.toUpperCase() +
        ' encoding is unavailable. Choose another format or export audio only.',
    )
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('This browser cannot render pictures offline. Export audio only.')
  const webm = mp4 || !withAudio ? undefined : new WebmTiming(frames, 2)
  const target = new StreamTarget(
    new WritableStream({
      write(chunk) {
        webm?.capture(chunk.data, chunk.position)
        return write(chunk.data, chunk.position)
      },
    }),
    { chunked: true, chunkSize: READ_SIZE },
  )
  const output = new Output({
    target,
    format: mp4
      ? new Mp4OutputFormat({ fastStart: false })
      : new WebMOutputFormat({ minimumClusterDuration: 2, onCluster: webm?.onCluster }),
  })
  const video = new CanvasSource(canvas, { codec: videoCodec, bitrate, keyFrameInterval: 1 })
  output.addVideoTrack(video, { frameRate: fps })
  const audio = withAudio
    ? new AudioSampleSource({
        codec: audioCodec,
        bitrate: 192000,
        onEncodedPacket(packet) {
          webm?.packet(packet.timestamp, packet.duration)
        },
      })
    : undefined
  if (audio) output.addAudioTrack(audio)
  output.setMetadataTags({ creationTime: null })
  await output.start()
  const lead = mp4 ? Math.max(2048, Math.ceil(frames / 1024) * 1024) - frames : 0
  let index = 0
  const count = pictureCount(frames, fps)
  async function drawUntil(sample: number) {
    while (index < count && Math.round((index * RATE) / fps) < sample) {
      job.signal?.throwIfAborted()
      const time = index / fps
      const next = index + 1 === count ? frames / RATE : (index + 1) / fps
      await paint(ctx!, range.start + Math.round(time * RATE))
      await video.add(time, next - time)
      index++
      if (!audio) job.progress?.((0.98 * index) / count)
    }
  }
  const encode: Encoder = {
    async add(data, frame) {
      if (!audio || !(data instanceof Float32Array)) throw new Error('Expected stereo float audio.')
      const end = frame + data.length / 2
      if (!frame && lead) {
        const padded = new Float32Array(data.length + lead * 2)
        padded.set(data, lead * 2)
        data = padded
        frame = -lead
      }
      const block = new AudioSample({
        data,
        format: 'f32',
        sampleRate: RATE,
        numberOfChannels: 2,
        timestamp: frame / RATE,
      })
      try {
        await audio.add(block)
      } finally {
        block.close()
      }
      await drawUntil(end)
    },
    async finish() {
      await drawUntil(frames)
    },
    async cancel() {
      if (output.state === 'started') await output.cancel()
    },
  }
  return {
    encode,
    count: () => index,
    drawUntil,
    async finish() {
      if (index !== count) throw new Error('Incomplete video frame sequence.')
      await output.finalize()
      if (webm) await webm.finish(write)
    },
  }
}

async function verify(format: Container, config: VideoProbe) {
  const { withAudio, width, fps, bitrate } = config
  const frames = Math.max(5501, Math.ceil((RATE * 3) / fps) + 17)
  const options: MovieOptions = {
    format,
    width,
    fps,
    bitrate,
    range: { start: 0, end: frames },
  }
  const sink = new BlobOutput()
  const writer = await mux(
    options,
    async (ctx, frame) => {
      ctx.fillStyle = frame < frames / 2 ? '#1bce34' : '#2b47eb'
      ctx.fillRect(0, 0, width, (width * 9) / 16)
    },
    withAudio,
    {},
    sink.write,
  )
  try {
    if (withAudio) {
      for (let position = 0; position < frames; position += 16384) {
        const data = Float32Array.from(
          { length: Math.min(16384, frames - position) * 2 },
          (_, i) => 0.1 * Math.sin((position + Math.floor(i / 2)) * 0.14),
        )
        await writer.encode.add(data, position)
      }
      await writer.encode.finish()
    } else await writer.drawUntil(frames)
    await writer.finish()
    const file = sink.blob(format === 'mp4' ? 'video/mp4' : 'video/webm')
    const input = new Input({ source: new BlobSource(file), formats: [MP4, WEBM] })
    try {
      const video = await input.getPrimaryVideoTrack()
      const audio = await input.getPrimaryAudioTrack()
      if (
        !video ||
        (withAudio ? !audio || (await audio.getSampleRate()) !== RATE : !!audio) ||
        (await video.getDisplayWidth()) !== width
      )
        throw new Error('The local encoder produced an invalid clip.')
      const decoder = new VideoSampleSink(video)
      const sample = new OffscreenCanvas(8, 8).getContext('2d')
      if (!sample) throw new Error('Video pixel verification is unavailable.')
      for (const [time, component] of [
        [0, 1],
        [(frames / RATE) * 0.92, 2],
      ]) {
        const image = await decoder.getSample(time)
        if (!image) throw new Error('No picture returned by the local video decoder.')
        try {
          image.draw(sample, 0, 0, 8, 8)
          const pixel = sample.getImageData(4, 4, 1, 1).data
          if (pixel[component] < 135 || pixel[component] < pixel[3 - component] + 45)
            throw new Error('The decoded video failed its color and timestamp check.')
        } finally {
          image.close()
        }
      }
      if (audio) {
        const sound = await new AudioSampleSink(audio).getSample(0.08)
        if (!sound) throw new Error('No sound returned by the local video decoder.')
        try {
          if (sound.numberOfChannels !== 2 || !sound.numberOfFrames)
            throw new Error('The local audio encoder changed the video soundtrack layout.')
        } finally {
          sound.close()
        }
      }
    } finally {
      input.dispose()
    }
  } catch (error) {
    await writer.encode.cancel()
    throw error
  }
}

export async function probeVideo(
  config: VideoProbe = { width: 640, fps: 24, bitrate: 900000, withAudio: true },
): Promise<VideoChoice[]> {
  const results: VideoChoice[] = []
  for (const format of ['mp4', 'webm'] as const) {
    try {
      await verify(format, config)
      results.push({ format, ok: true })
    } catch (error) {
      results.push({ format, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

export async function exportVideo(
  request: MovieRequest,
  job: Job,
  external?: OutputWriter,
): Promise<Movie | MovieReport> {
  const { song, sources, assets, blobs, options } = request
  const items = pictures(song)
  if (!items.length) throw new Error('Add a picture or title first.')
  const renderer = new PictureRenderer(assets, blobs)
  const withAudio = song.tracks.some((t) => t.clips.length > 0)
  const samples = options.range.end - options.range.start
  if (!external && ((samples / RATE) * (options.bitrate + (withAudio ? 192000 : 0))) / 8 > FALLBACK_LIMIT)
    throw new Error(
      'This video may exceed browser download memory. Use Save video as or choose a shorter range.',
    )
  const file = external ? undefined : new BlobOutput()
  const output = external ?? file!.write
  let bytes = 0
  const writer = await mux(
    options,
    (ctx, frame) => renderer.paint(ctx, items, frame),
    withAudio,
    job,
    async (data, position) => {
      job.signal?.throwIfAborted()
      await output(data, position)
      bytes = Math.max(bytes, position + data.length)
    },
  )
  try {
    let report: ExportReport | undefined
    if (withAudio) {
      const { renderTo } = await import('../render')
      report = await renderTo(
        song,
        sources,
        { format: 'wav', bits: 32, rate: RATE, range: options.range, tail: false },
        undefined,
        { signal: job.signal, progress: (p) => job.progress?.(p * 0.98) },
        writer.encode,
      )
    } else await writer.drawUntil(options.range.end - options.range.start)
    await writer.finish()
    if (!bytes) throw new Error('No video packets were delivered.')
    job.progress?.(1)
    const result = { bytes, videoFrames: writer.count(), report }
    return file
      ? { ...result, blob: file.blob(options.format === 'mp4' ? 'video/mp4' : 'video/webm') }
      : result
  } catch (error) {
    await writer.encode.cancel()
    throw error
  } finally {
    renderer.close()
  }
}
