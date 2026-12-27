import type { Job, MediaFile } from '../model'
import { portion } from '../media/types'
import type { Hit, Bank, Strike, Recipe } from './banks'

const budget = 32 * 1024 * 1024
export type HitRenderer = (
  recipe: Recipe,
  pad: Recipe['pads'][number],
  strike: Strike,
  index: number,
  job: Job,
) => Promise<MediaFile>

/** The bank collector is shared by the existing media render worker path
 * for Studio hits and a small isolated synthesis worker for the new banks. */
export async function assembleKit(
  recipe: Recipe,
  render: HitRenderer,
  job: Job = {},
  ready?: (hit: Hit) => void,
): Promise<Bank> {
  const { key, pads, credit } = recipe
  const hits: Hit[] = []
  let bytes = 0,
    pcmBytes = 0
  const options: Strike[] = key === 'studio' ? ['Original'] : ['Soft', 'Firm']
  const total = pads.length * options.length
  const seen = new Set<string>()
  for (const pad of pads)
    for (const strike of options) {
      job.signal?.throwIfAborted()
      const stage = portion(job, hits.length / total, (hits.length + 1) / total)
      const file = await render(recipe, pad, strike, hits.length, stage)
      if (seen.has(file.asset.id)) throw new Error('Duplicate starter sample.')
      seen.add(file.asset.id)
      bytes += file.blob.size
      pcmBytes += file.pcm.channels.reduce((n, ch) => n + ch.byteLength, 0)
      if (bytes + pcmBytes > budget) throw new Error('This kit exceeds the 32 MiB preparation budget.')
      const tags = [...new Set(['One-shot', 'Percussion', pad.name, pad.group, recipe.style, strike])]
      file.asset.metadata = {
        ...file.asset.metadata,
        mixelryKit: recipe.id,
        mixelryPad: String(pad.pitch),
        mixelryStrike: strike,
        mixelryLicense: credit.license,
        packName: credit.name,
        packAuthor: credit.author,
        packOrigin: credit.origin,
        packLicense: credit.license,
      }
      let peak = 0
      for (const plane of file.pcm.channels)
        for (let i = 0; i < plane.length; i++) peak = Math.max(peak, Math.abs(plane[i]))
      if (!Number.isFinite(peak) || peak === 0 || peak > 1)
        throw new Error('The percussion print failed its signal check.')
      const hit = { file, pitch: pad.pitch, strike, peak, tags }
      hits.push(hit)
      ready?.(hit)
      job.progress?.(hits.length / total)
    }
  job.signal?.throwIfAborted()
  if (hits.length !== total) throw new Error('Incomplete percussion bank.')
  return { key, hits, bytes, pcmBytes }
}
