import type { AudioClip } from '../../model'
import type { Studio } from '../../studio'
import type { Props } from '../../ui/common'
import { nativeChannel, stereoClip } from '../../channels'

export type Selected = Props & { c: AudioClip }
export function analysisKey(c: AudioClip) {
  return JSON.stringify([
    c.id,
    c.start,
    c.length,
    c.offset,
    c.speed,
    c.assetId,
    c.channel,
    c.channelRight,
    c.reverse,
    c.warp,
  ])
}
export function selectedRange(u: Studio, c: AudioClip, selection: boolean) {
  if (!selection || !u.range) return { start: 0, end: c.length }
  const start = Math.max(0, u.range.start - c.start)
  const end = Math.min(c.length, u.range.end - c.start)
  if (end <= start) throw new Error('Choose a time selection intersecting the selected clip.')
  return { start, end }
}
export function AnalysisRange({
  u,
  c,
  selection,
  setSelection,
  channel,
  setChannel,
  compareStereo = false,
}: Selected & {
  selection: boolean
  setSelection: (value: boolean) => void
  channel?: number
  setChannel: (value: number | undefined) => void
  compareStereo?: boolean
}) {
  const channels = u.project.assets[c.assetId]?.channels ?? 1
  return (
    <>
      {u.range && (
        <label>
          <input type="checkbox" checked={selection} onChange={(e) => setSelection(e.target.checked)} /> Time
          selection
        </label>
      )}
      {stereoClip(c, channels) && (
        <select
          aria-label="Analysis channel"
          value={channel ?? ''}
          onChange={(e) => setChannel(e.target.value === '' ? undefined : +e.target.value)}
        >
          <option value="">{compareStereo ? 'Auto · both channels' : 'Stronger stereo channel'}</option>
          {[nativeChannel(c, 0, channels), nativeChannel(c, 1, channels)].map((i) => (
            <option key={i} value={i}>
              Channel {i + 1}
            </option>
          ))}
        </select>
      )}
    </>
  )
}
