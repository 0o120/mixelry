import { hashBytes } from '../../storage/hash'
import type { Receipt } from '../delivery'
import type { Range } from '../../model'
import type { Matrix } from './state'

export type Platform = 'desktop' | 'mobile' | 'console'
export type GameTarget = { family: string; platform: Platform; variant: number; loop: boolean }
export type GameAsset = {
  id: string
  variant: number
  platform: Platform
  loop?: Range
  region: string
  output: string
}
export const MANIFEST = 'Game assets.json'

export const targetDefaults = {
  desktop: { format: 'wav', channels: 2, bits: 24, rate: 48000 },
  mobile: { format: 'wav', channels: 1, bits: 16, rate: 44100 },
  console: { format: 'wav', channels: 2, bits: 16, rate: 48000 },
} as const
export function validTarget(v: GameTarget) {
  return (
    !!v &&
    typeof v.family === 'string' &&
    /^[\w-]{1,128}$/.test(v.family) &&
    typeof v.platform === 'string' &&
    Object.hasOwn(targetDefaults, v.platform) &&
    Number.isSafeInteger(v.variant) &&
    v.variant >= 1 &&
    v.variant <= 9999 &&
    typeof v.loop === 'boolean'
  )
}

export function assetFor(
  m: Matrix,
  row: Range & { key: string },
  column: string,
  begin: number,
  rate: number,
): GameAsset | undefined {
  const target = m.game
  if (!target) return
  const { family, platform, variant } = target
  if (m.format === 'mp3' && target.loop) throw Error('Choose a lossless format to keep exact loop samples.')
  const id = hashBytes(new TextEncoder().encode(JSON.stringify([family, row.key, column]))).slice(0, 32)
  const unit = (n: number) => Math.round((n * m.rate) / rate)
  const loop = target.loop
    ? { start: unit(row.start) - unit(begin), end: unit(row.end) - unit(begin) }
    : undefined
  if (loop && (loop.end <= loop.start || loop.end > 2 ** 32))
    throw Error('The loop exceeds the supported sample range.')
  return { id, variant, platform, loop, region: row.key, output: column }
}

export function assetSuffix(asset?: GameAsset) {
  return asset
    ? ' - ' + asset.platform + '-v' + String(asset.variant).padStart(3, '0') + '-' + asset.id.slice(0, 12)
    : ''
}

export function gameManifest(receipt: Receipt) {
  const assets = receipt.files.flatMap((f) => {
    const matrix = f.matrix
    if (!matrix?.game) return []
    const { settings, game } = matrix
    return [
      {
        ...game,
        file: f.name,
        bytes: f.bytes,
        sha256: f.sha256,
        sourceRevision: receipt.revision,
        regionName: matrix.range,
        sourceName: matrix.source,
        sourcePoint: matrix.point,
        requested: matrix.requested,
        start: f.start,
        end: f.end,
        format: settings.format,
        bits: settings.format === 'mp3' ? undefined : settings.bits,
        rate: f.report.rate,
        channels: f.report.channels,
        frames: f.report.frames,
        lufs: f.report.lufs,
        truePeakDb: f.report.truePeakDb,
      },
    ]
  })
  if (!assets.length) return
  return new Blob(
    [
      JSON.stringify(
        {
          format: 'mixelry.game-assets',
          version: 1,
          revision: receipt.revision,
          deltaFrom: receipt.deltaFrom,
          projectRate: 48000,
          units: 'Project frames except loop and frames in decoded file sample frames. All ends exclusive.',
          assets,
        },
        null,
        2,
      ),
    ],
    { type: 'application/json' },
  )
}
