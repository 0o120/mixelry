import type { MouseEvent } from 'react'
import { musicalTick } from '../domain'
import { RATE } from '../model'
import type { Studio } from '../studio'
import type { Props } from '../ui/common'
import { chordIndex, chordLabel } from './resolve'
import type { ChordChange } from './state'
import './lane.css'

export const CHORD_HEIGHT = 28
type Request = { project: string; id?: string; tick: number }
const requested = new WeakMap<Studio, Request>()
export function requestedChord(u: Studio) {
  const current = requested.get(u)
  return current?.project === u.project.id ? current : undefined
}
export function clearRequestedChord(u: Studio) {
  requested.delete(u)
}
function open(u: Studio, tick: number, id?: string) {
  requested.set(u, { tick, id, project: u.project.id })
  u.open('harmony')
}

type Lane = Props & { head: number; width: number; roll?: { startTick: number; scale: number } }
/** The arrangement uses frames. Piano positions are in clip ticks.
 * Draw only the visible timeline and keep dense lane labels bounded. */
export function ChordLane({ u, head, width, roll }: Lane) {
  const lane = u.song.chords
  if (!lane?.length || !u.chordLane) return null
  const start = roll?.startTick ?? u.map.frameToTick(u.origin)
  const x = (tick: number) =>
    roll ? (tick - start) * roll.scale : ((u.map.exactFrame(tick) - u.origin) * u.pps) / RATE
  function at(e: MouseEvent<HTMLButtonElement>) {
    if (!e.detail) return musicalTick(u.map, u.cursor())
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    const frame = roll ? u.map.tickToFrame(start + px / roll.scale) : u.origin + (px * RATE) / u.pps
    return musicalTick(u.map, Math.max(0, u.snapped(frame, e.shiftKey)))
  }
  const seek = (chord: ChordChange) => u.seekVisible(u.map.tickToFrame(chord.tick))
  const items = []
  const focus = chordIndex(lane, u.map.frameToTick(u.position))
  let prior = -Infinity
  for (let i = Math.max(0, chordIndex(lane, start)); i < lane.length; i++) {
    const c = lane[i],
      left = Math.max(0, x(c.tick))
    if (left >= width) break
    const right = i === lane.length - 1 ? width : Math.min(width, x(lane[i + 1].tick))
    if (right <= left || left - prior < 12) continue
    prior = left
    const label = chordLabel(c)
    const pos = u.meter.position(c.tick)
    const text = label + ' · ' + pos.bar + '.' + pos.beat
    items.push(
      <button
        key={c.id}
        type="button"
        className={'chord-node' + (i === focus ? ' here' : '')}
        style={{ left, width: Math.min(88, Math.max(10, right - left - 2)) }}
        aria-label={text}
        aria-description="Click to seek. Double-click or press Enter to edit this chord."
        title={text + ' · Double-click to edit'}
        onClick={(e) => {
          if (!e.detail) open(u, c.tick, c.id)
          else seek(c)
        }}
        onDoubleClick={() => open(u, c.tick, c.id)}
      >
        {label}
      </button>,
    )
  }
  return (
    <div
      className={'chord-lane' + (roll ? ' chord-roll' : '')}
      style={{ height: CHORD_HEIGHT }}
      role="group"
      aria-label={roll ? 'Piano chords' : 'Arrangement chords'}
    >
      <button
        type="button"
        aria-label="Edit chords"
        className="chord-lane-label"
        style={{ width: head }}
        onClick={() => u.open('harmony')}
      >
        Chords
      </button>
      <div className="chord-lane-events" style={{ width }}>
        <button
          className="chord-lane-space"
          type="button"
          aria-label="Add chord at playhead"
          title="Click to seek · double-click to add a chord · Shift bypasses snap"
          onClick={(e) => {
            const tick = at(e)
            if (!e.detail) open(u, tick)
            else u.seekVisible(u.map.tickToFrame(tick))
          }}
          onDoubleClick={(e) => open(u, at(e))}
        />
        {items}
      </div>
    </div>
  )
}
