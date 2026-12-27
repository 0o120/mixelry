import { decodeFile } from './decode'
import { BlobOutput, encoding, mimeTypes, Quantizer, startEncoder } from './encode'
import type { CodecState, CodecProfile, ExportOptions } from './types'

/** Exercise the selected packet configuration and container at a fractional
 * codec block boundary. Calibration uses generated signals and no device. */
export async function probe(config?: CodecProfile): Promise<CodecState[]> {
  const result: CodecState[] = []
  const formats = config ? [config.format] : (Object.keys(mimeTypes) as ExportOptions['format'][])
  const rate = config?.rate ?? 48000,
    frames = 16381
  const reference = [
    Float32Array.from({ length: frames }, (_, i) => 0.2 * Math.sin(i * (0.03 + 0.000004 * i))),
    Float32Array.from({ length: frames }, (_, i) => 0.15 * Math.cos(i * (0.18 + 0.000008 * i))),
  ]
  for (const format of formats) {
    try {
      const spec = encoding(config ?? { format }, rate, frames, 0)
      const output = new BlobOutput()
      const encoder = await startEncoder(spec, output.write)
      try {
        await encoder.add(new Quantizer(spec).pack(reference[0], reference[1], frames), 0)
        await encoder.finish()
      } catch (error) {
        await encoder.cancel()
        throw error
      }
      const { pcm, asset } = await decodeFile(output.file(format), 'probe')
      if (asset.rate !== rate || asset.frames !== frames || asset.channels !== spec.channels)
        throw new Error('The local codec changed the rate, duration or channel layout.')
      const lossless = ['wav', 'flac', 'aiff'].includes(format)
      if (lossless && asset.bits !== spec.bits) throw new Error('The local codec changed the bit depth.')
      const scale = 2 ** (spec.bits - 1)
      for (let c = 0; c < spec.channels; c++) {
        let energy = 0,
          signal = 0,
          cross = 0
        for (let i = 0; i < frames; i++) {
          const a = reference[c][i],
            b = pcm.channels[c][i]
          if (lossless && b !== (spec.bits === 32 ? a : Math.round(a * scale) / scale))
            throw new Error('The lossless codec changed quantized samples.')
          signal += a * a
          energy += b * b
          cross += a * b
        }
        if (!(cross / Math.sqrt(energy * signal) >= 0.95))
          throw new Error('The local codec failed the signal check.')
      }
      result.push({ format, ok: true })
    } catch (error) {
      result.push({ format, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}
