import type { AudioClip, PCM } from '../../model'
import type { Tile, TileRequest } from '../spectrum'

export type Preview = { tile: Tile; backend: string }
export type Draw = {
  version: 1
  op: 'tile'
  id: number
  token: number
  pcm?: PCM
  clip: AudioClip
  request: TileRequest
  gpu: boolean
  floor: number
}
export type Message = Draw | { version: 1; op: 'cancel'; id: number }
export type Reply = { version: 1; id: number } & (
  { result: Preview } | { error: string } | { canceled: true }
)
