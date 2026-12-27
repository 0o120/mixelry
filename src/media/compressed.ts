import {
  AudioSample,
  AudioSampleSource,
  FlacOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
} from 'mediabunny'
import { READ_SIZE } from './common'
import type { Encoder, Encoding, OutputWriter } from './encode'
import { finishXing } from './mp3'
import { OggTiming } from './ogg'
import { WebmTiming } from './webm'
import { coverImage } from './artwork'

export async function compressedEncoder(spec: Encoding, write: OutputWriter): Promise<Encoder> {
  const { format, channels, rate, bitrate, title, artist, frames } = spec
  const codec = format === 'mp3' ? 'mp3' : format === 'flac' ? 'flac' : format === 'm4a' ? 'aac' : 'opus'
  if (codec === 'mp3') (await import('@mediabunny/mp3-encoder')).registerMp3Encoder()
  if (codec === 'flac') (await import('@mediabunny/flac-encoder')).registerFlacEncoder()
  if (
    !(await canEncodeAudio(codec, { numberOfChannels: channels, sampleRate: rate, bitrate: bitrate * 1000 }))
  )
    throw new Error(
      codec.toUpperCase() +
        ' encoding is unavailable at ' +
        rate +
        ' Hz and ' +
        channels +
        ' channels. Choose PCM WAV.',
    )
  let xing: { bytes: Uint8Array<ArrayBuffer>; pos: number } | undefined
  const ogg = new OggTiming(frames)
  const webm = format === 'webm' ? new WebmTiming(frames) : undefined
  // Give AAC a whole number of input frames. Leading silence and a negative
  // media timestamp let the muxer carry subpacket timing in an edit list.
  const lead = format === 'm4a' ? Math.max(2048, Math.ceil(frames / 1024) * 1024) - frames : 0
  const container =
    format === 'mp3'
      ? new Mp3OutputFormat({
          xingHeader: true,
          onXingFrame(data, pos) {
            xing = { bytes: finishXing(data, frames), pos }
          },
        })
      : format === 'flac'
        ? new FlacOutputFormat()
        : format === 'm4a'
          ? new Mp4OutputFormat({ fastStart: false })
          : webm
            ? new WebMOutputFormat({ onCluster: webm.onCluster })
            : new OggOutputFormat({ onPage: ogg.page })
  const target = new StreamTarget(
    new WritableStream({
      write(chunk) {
        webm?.capture(chunk.data, chunk.position)
        return write(chunk.data, chunk.position)
      },
    }),
    { chunked: true, chunkSize: READ_SIZE },
  )
  const output = new Output({ format: container, target })
  const source = new AudioSampleSource({
    codec,
    bitrate: bitrate * 1000,
    onEncodedPacket(packet) {
      webm?.packet(packet.timestamp, packet.duration)
    },
  })
  output.addAudioTrack(source)
  const images = spec.artwork ? [await coverImage(spec.artwork)] : undefined
  output.setMetadataTags({
    title,
    artist,
    album: spec.album,
    trackNumber: spec.trackNumber,
    images,
    creationTime: null,
  })
  await output.start()
  return {
    async add(data, frame) {
      if (lead && !frame) {
        const padded = new Float32Array(data.length + channels * lead)
        padded.set(data, channels * lead)
        data = padded
        frame = -lead
      }
      const sample = new AudioSample({
        data,
        format: data instanceof Int16Array ? 's16' : data instanceof Int32Array ? 's32' : 'f32',
        sampleRate: rate,
        numberOfChannels: channels,
        timestamp: frame / rate,
      })
      try {
        await source.add(sample)
      } finally {
        sample.close()
      }
    },
    async finish() {
      await output.finalize()
      if (webm) await webm.finish(write)
      if (format === 'mp3') {
        if (!xing) throw new Error('Missing MP3 timing metadata.')
        await write(xing.bytes, xing.pos)
      }
      if (format === 'ogg') {
        if (!ogg.final) throw new Error('Missing final Ogg page.')
        await write(ogg.final.bytes, ogg.final.pos)
      }
    },
    async cancel() {
      if (output.state === 'started') await output.cancel()
    },
  }
}
