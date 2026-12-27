import { RATE } from '../model'
import { decodePcm, packPcm, waveHeader } from '../media/pcm'
import { hashBlob } from '../storage/hash'
import { portion } from '../media/types'
import type { HitRenderer } from './build-kit'
import { synthesizeHit } from './percussion'

/** The kit worker needs only the PCM representation and content digest.
 * Do not import the general media decoder, render graph or codec registry. */
export const synthesizeFile: HitRenderer = async ({ key, credit }, pad, strike, index, job) => {
  if (key === 'studio' || strike === 'Original') throw new Error('Use the original Studio hit renderer.')
  const name = credit.name
  const title = pad.name + ' · ' + strike
  const { channels } = synthesizeHit(key, pad.pitch, strike === 'Firm')
  const frames = channels[0].length
  const interleaved = new Int32Array(frames * channels.length)
  let at = 0
  for (let i = 0; i < frames; i++)
    for (const src of channels) {
      const value = src[i]
      if (!Number.isFinite(value) || Math.abs(value) >= 1)
        throw new Error('The generated strike has no headroom.')
      interleaved[at++] = Math.round(value * 8388608) << 8
    }
  const header = waveHeader({
    bits: 24,
    rate: RATE,
    channels: channels.length,
    frames,
    title,
    album: name,
    artist: 'mixelry',
    trackNumber: index + 1,
  })
  const body = packPcm(interleaved, true)
  const blob = new Blob([header, body, new Uint8Array(body.length & 1)], { type: 'audio/wav' })
  const { pcm, codec, bits, metadata } = await decodePcm(blob, portion(job, 0, 0.85))
  const id = await hashBlob(blob, portion(job, 0.85, 1))
  return {
    blob,
    pcm,
    asset: {
      id,
      name: name + ' · ' + title + '.wav',
      rate: RATE,
      frames,
      channels: channels.length,
      codec,
      bits,
      metadata,
      size: blob.size,
    },
  }
}
