import { audioClip, newTrack, songTemplate, thaw } from '../domain'
import { RATE, type Project, type Range, type Song } from '../model'
import { checkRevision } from '../storage/validate'
import { complete, planTransfer } from '../transfer/plan'
import type { Bundle } from './types'

/** Use the source channel graph to collect actual dependencies. Every new
 * destination, bus, instrument and return starts muted and has a fresh ID. */
export function mutedCopies(
  project: Project,
  current: Song,
  bundle: Bundle,
  selected: ReadonlySet<string>,
  dry: boolean,
) {
  const plan = planTransfer(current, project.assets, bundle.source.song, bundle.project.assets, {
    picks: new Map([...selected].map((id) => [id, ''])),
    parts: complete,
    contributors: true,
    placement: { basis: 'seconds', offset: 0 },
  })
  if (plan.media.length)
    throw Error('Source media must belong to the receiving project. Verify its full history.')
  for (const { track, target } of plan.channels) {
    if (target) throw Error('A source copy cannot overwrite an existing channel.')
    if (track.frozen) thaw(track)
    track.solo = false
    track.muted = true
    track.hidden = false
    if (dry)
      for (const effect of track.effects) {
        effect.enabled = false
        delete effect.safeBypass
      }
  }
  checkRevision(
    {
      id: 'preview',
      label: 'Editable source copies',
      time: 0,
      parent: null,
      branch: 'Recovery',
      song: plan.song,
    },
    project.assets,
  )
  return plan
}

export type ListenFrom = 'signal' | 'cursor' | 'selection'

/** Audition reconstructs a neutral, one-clip graph from the checked
 * print asset. Sender controls, sends and receiver edits never enter it. */
export function listenPlan(
  bundle: Bundle,
  index: number,
  origin: ListenFrom,
  cursor: number,
  selection?: Range,
) {
  const { outputs, frames } = bundle.rendered.portablePrint
  const selected = outputs[index]
  if (!selected) throw Error('Choose a channel print.')
  const full = outputs[0]
  const level = -6 - 20 * Math.log10(Math.max(1, full.peak, selected.peak))
  const range =
    origin === 'signal'
      ? { start: Math.max(0, selected.first - Math.round(0.15 * RATE)), end: frames }
      : origin === 'cursor'
        ? { start: cursor, end: frames }
        : selection && { start: selection.start, end: Math.min(frames, selection.end) }
  if (
    !range ||
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end <= range.start
  )
    throw Error('Choose a playhead or selection inside the printed audio.')
  const at = (n: number) => {
    const song = songTemplate('Print audition')
    const asset = bundle.project.assets[outputs[n].assetId]
    const t = newTrack('audio', 'Print')
    t.clips = [audioClip(asset)]
    song.tracks = [t]
    song.master.gainDb = Math.max(-120, level)
    return song
  }
  return { a: at(0), b: at(index), level, range, ids: [...new Set([full.assetId, selected.assetId])] }
}
