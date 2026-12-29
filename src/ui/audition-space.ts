import { useEffect, useRef } from 'react'
import type { Studio } from '../studio'

type Mode = 'a' | 'b' | 'difference'
/** A comparison has its own transport. Space pauses at the audible head.
 * The next Space resumes the same A/B choice. Enter activates the focused
 * button. Keep typing, checkboxes and native select menus independent. */
export function useAuditionSpace(
  u: Studio,
  owner: 'tuning' | 'backing' | 'webclap' | 'vocal' | 'vst3',
  session: unknown,
  play: ((mode: Mode, frame?: number) => void) | undefined,
) {
  const pause = useRef<{ session: unknown; frame: number; mode: Mode } | undefined>(undefined)
  const current = useRef({ session, play })
  current.current = { session, play }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.key !== ' ' ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.isComposing ||
        u.job ||
        u.capture.busy
      )
        return
      const target = e.target instanceof Element ? e.target : null
      if (owner === 'tuning') {
        if (u.panel || u.dock !== 'analysis' || (u.pairOwner !== owner && !target?.closest('.ve-editor')))
          return
      } else if (u.panel !== owner) return
      if (target?.closest('input:not([type=range]),select,textarea,[contenteditable=true],[role=menu]'))
        return
      if (!current.current.play && u.pairOwner !== owner) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      if (u.pairOwner === owner) {
        pause.current = { session: current.current.session, frame: u.cursor(), mode: u.auditionMode }
        u.endAudition(owner)
      } else if (u.playing) u.stop()
      else {
        const resume = pause.current?.session === current.current.session ? pause.current : undefined
        pause.current = undefined
        current.current.play?.(resume?.mode ?? 'b', resume?.frame)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [u, owner])
}
