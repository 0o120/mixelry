import { cleanName } from '../domain'
import type { Asset, AudioClip, Range, Song } from '../model'
import type { InputRoute, TakePlan } from '../takes'
import { inputRoute, type ChannelChoice } from '../inputs'
import { guideSong, requiredLine, saveRecordedTake, takeDestination } from './edit'
import { MAX_TAKES } from './state'

/** Transient capture instructions. Persist only the ordinary PCM journal,
 * then attach the new clip and take in the same undoable project edit. */
export type DialogueRequest = {
  lineId: string
  monitor: Song
  route: InputRoute
  punch: Range
  filename: string
  preRoll: number
  beforeRoll: (signal: AbortSignal, start: number) => Promise<void>
  place: (song: Song, asset: Asset, plan: TakePlan) => AudioClip
}
export function dialogueRequest(
  song: Song,
  lineId: string,
  preRoll: number,
  beforeRoll: DialogueRequest['beforeRoll'],
  busId?: string,
  choice?: ChannelChoice,
): DialogueRequest {
  const line = requiredLine(song, lineId)
  if (line.takes.length >= MAX_TAKES) throw Error('This line has reached the maximum number of takes.')
  if (line.end - line.start < 480) throw Error('Make the cue at least 10 ms long before recording.')
  if (!Number.isSafeInteger(preRoll) || preRoll < 0 || preRoll > 60 * 48000)
    throw Error('Choose a pre-roll up to 60 seconds.')
  if (busId && line.takes.some((t) => t.trackId === busId))
    throw Error('Choose a different recording source for this line.')
  const target = takeDestination(song, line, busId)
  return {
    lineId,
    monitor: guideSong(song, line),
    route: inputRoute(target, busId ? undefined : choice),
    punch: { start: line.start, end: line.end },
    preRoll,
    beforeRoll,
    filename: cleanName('ADR ' + line.code + ' · ' + (line.takes.length + 1)) + '.wav',
    place: (draft, asset, plan) => saveRecordedTake(draft, lineId, asset, plan),
  }
}
