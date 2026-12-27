import ogg from '@audio/encode-ogg'
import type { Encoder, Encoding, OutputWriter } from './encode'
import { VorbisPages } from './ogg'

export async function vorbisEncoder(spec: Encoding, write: OutputWriter): Promise<Encoder> {
  const { rate, channels, quality, title, artist, album, trackNumber } = spec
  const settings = {
    sampleRate: rate,
    channels,
    quality,
    stream: true,
    meta: { title, artist, album, track: trackNumber },
  }
  const encoder = await ogg(settings)
  let position = 0
  const pages = new VorbisPages()
  async function append(bytes: Uint8Array) {
    if (!bytes.length) return
    const chunk = pages.push(bytes)
    await write(chunk, position)
    position += chunk.length
  }
  return {
    async add(data) {
      const frames = data.length / channels
      const planes = Array.from({ length: channels }, () => new Float32Array(frames))
      for (let c = 0; c < channels; c++) {
        for (let i = 0; i < frames; i++) planes[c][i] = data[i * channels + c]
      }
      await append(encoder.encode(planes))
    },
    async finish() {
      await append(encoder.flush())
      encoder.free()
    },
    async cancel() {
      encoder.free()
    },
  }
}
