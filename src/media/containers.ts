import { ADTS, AudioSampleSink, BlobSource, Input, MATROSKA, MP3, MP4, OGG, QTFF, WEBM } from 'mediabunny'
import { RATE, type Job } from '../model'
import { clean, readBytes, validateLayout } from './common'
import { readGapless } from './mp3'
import { oggFrames } from './ogg'
import { decodedStream, type DecodedAudio } from './spool'
import type { DecodeResult } from './types'

async function decodeMpeg(file: Blob, job: Job, rate: number, output: DecodedAudio, exact?: number) {
  const { MPEGDecoder } = await import('mpg123-decoder')
  const decoder = new MPEGDecoder({ enableGapless: true })
  await decoder.ready
  try {
    const chunk = 65536
    for (let start = 0; start < file.size; start += chunk) {
      job.signal?.throwIfAborted()
      const data = await readBytes(file, start, Math.min(chunk, file.size - start))
      const result = decoder.decode(data)
      if (result.errors.length || (result.samplesDecoded && result.sampleRate !== rate))
        throw new Error('Invalid or changing MP3 stream.')
      if (exact && output.written + result.samplesDecoded > exact)
        throw new Error('MP3 has inconsistent gapless timing.')
      // mpg123 expands mono to two identical planes. Keep the original layout.
      await output.add(result.samplesDecoded, (plane, c, offset) =>
        plane.set(result.channelData[c].subarray(offset, offset + plane.length)),
      )
      job.progress?.((start + data.length) / file.size)
    }
    if (exact && output.written !== exact) throw new Error('Missing MP3 frames.')
  } finally {
    decoder.free()
  }
}

/** Only self-contained containers. Deliberately exclude playlists and network
 * sources, including cases where the file itself contains URL references. */
export async function decodeContainer(file: Blob, job: Job = {}, id?: string): Promise<DecodeResult> {
  const input = new Input({
    source: new BlobSource(file),
    formats: [MP3, OGG, WEBM, MATROSKA, MP4, QTFF, ADTS],
  })
  try {
    const format = await input.getFormat().catch(() => {
      throw new Error('Unrecognized audio. Choose PCM WAV, AIFF, FLAC or a supported compressed audio file.')
    })
    const track = await input.getPrimaryAudioTrack()
    const video = [MP4, WEBM, MATROSKA, QTFF].some((item) => item === format)
      ? await input.getPrimaryVideoTrack()
      : null
    const metadata: Record<string, string> = video
      ? await (await import('./video/inspect')).videoInfo(video, format.name)
      : {}
    if (!track && video) {
      return { pcm: { rate: RATE, channels: [] }, codec: format.name + ' / ' + metadata.videoCodec, metadata }
    }
    if (!track) throw new Error('This file has no audio track.')
    const codec = await track.getCodec()
    const label =
      codec === 'mp3' && format === MP3 ? 'MP3' : format.name + ' / ' + (codec?.toUpperCase() || 'unknown')
    const rate = await track.getSampleRate()
    const channels = await track.getNumberOfChannels()
    validateLayout(rate, channels)
    const tags = await input.getMetadataTags()
    for (const field of [
      'title',
      'artist',
      'album',
      'comment',
      'genre',
      'description',
      'trackNumber',
      'beatsPerMinute',
    ] as const) {
      if (tags[field] !== undefined) metadata[field] = clean(String(tags[field]))
    }
    if (tags.date && Number.isFinite(tags.date.getTime())) metadata.date = tags.date.toISOString()
    const gap = codec === 'mp3' && format === MP3 ? await readGapless(file) : undefined
    if (gap) {
      metadata.encoderDelay = String(gap.delay)
      metadata.endPadding = String(gap.padding)
      metadata.bitrateMode = gap.vbr ? 'VBR' : 'CBR'
    }
    const duration = await track.getDurationFromMetadata()
    const exact =
      gap?.audible ??
      (format === OGG && (codec === 'opus' || codec === 'vorbis') ? await oggFrames(file) : undefined)
    const estimate = exact || Math.ceil((duration || 0) * rate) || 65536
    // Browser MP3 decoders differ at the low bits. Prefer the same bundled
    // decoder across engines so a portable print remains reproducible.
    const localMp3 =
      codec === 'mp3' && format === MP3 && typeof globalThis.WebAssembly?.instantiate === 'function'
    metadata.decoder = localMp3 ? 'mpg123-decoder 1.0.3' : 'WebCodecs'
    const pcm = await decodedStream(
      id,
      { rate, channels, estimate },
      file.size,
      metadata,
      job,
      async (output) => {
        if (localMp3) return decodeMpeg(file, job, rate, output, gap?.audible)
        if (!codec || !(await track.canDecode())) {
          throw Object.assign(new Error(label + ' decoding is unavailable here. Try WAV or FLAC.'), {
            name: 'DecoderUnavailable',
          })
        }
        const sink = new AudioSampleSink(track)
        let skip: number | undefined
        let trim = exact
        for await (const sample of sink.samples()) {
          try {
            job.signal?.throwIfAborted()
            if (sample.sampleRate !== rate || sample.numberOfChannels !== channels)
              throw new Error('Changing sample rate or channel layout in ' + label + '.')
            if (skip === undefined) {
              metadata.firstTimestamp = String(sample.timestamp)
              // WebCodecs applies OpusHead.preSkip internally. WebM packet
              // timestamps are rounded in milliseconds and can be half a tick early.
              skip = codec === 'opus' ? 0 : Math.max(0, Math.round(-sample.timestamp * rate))
              if (codec === 'opus' && format === WEBM && duration && sample.timestamp < duration)
                trim = Math.round((duration - sample.timestamp) * rate)
              // A final AAC packet can overhang its MP4 edit list.
              if (
                codec === 'aac' &&
                (format === MP4 || format === QTFF) &&
                duration &&
                sample.timestamp < duration
              )
                trim = Math.round((duration - Math.max(0, sample.timestamp)) * rate)
            }
            const from = Math.min(skip, sample.numberOfFrames)
            skip -= from
            const count = Math.min(sample.numberOfFrames - from, trim ? trim - output.written : Infinity)
            if (count <= 0) continue
            await output.add(count, (plane, channel, offset) => {
              sample.copyTo(plane, {
                format: 'f32-planar',
                frameOffset: from + offset,
                frameCount: plane.length,
                planeIndex: channel,
              })
            })
            job.progress?.(Math.min(0.99, output.written / estimate))
          } finally {
            sample.close()
          }
        }
        if (gap && output.written !== gap.audible) throw new Error('Missing audio frames in ' + label + '.')
      },
    )
    job.progress?.(1)
    return { pcm, codec: label, metadata }
  } finally {
    input.dispose()
  }
}
