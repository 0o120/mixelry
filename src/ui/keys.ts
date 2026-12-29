import { useEffect, useRef } from 'react'
import type { Studio } from '../studio'

type Held = { began: number; started: boolean; released: boolean; timer?: number }
/** A single pointer click is a trigger. Never let a press and release in
 * the same browser frame produce an inaudible zero-length note. External
 * MIDI events and computer-key timings remain unmodified. */
export function useTouchKeys(u: Studio, trackId?: string, velocity = 100, channel = 0) {
  const live = useRef(new Map<number, Held>())
  useEffect(() => {
    const keys = live.current
    function clear() {
      for (const [key, state] of keys) {
        window.clearTimeout(state.timer)
        if (trackId && state.started) u.midi.keyboard(trackId, key, 0, channel, 'touch')
      }
      keys.clear()
    }
    window.addEventListener('blur', clear)
    return () => {
      clear()
      window.removeEventListener('blur', clear)
    }
  }, [u, trackId, channel])
  function release(pitch: number, cancel = false) {
    if (!trackId) return
    const state = live.current.get(pitch)
    if (!state) return
    state.released = true
    if (!state.started && !cancel) return
    window.clearTimeout(state.timer)
    const stop = () => {
      if (live.current.get(pitch) !== state) return
      live.current.delete(pitch)
      if (state.started) u.midi.keyboard(trackId!, pitch, 0, channel, 'touch')
    }
    const remaining = 50 - (performance.now() - state.began)
    if (remaining > 0 && !cancel) state.timer = window.setTimeout(stop, remaining)
    else stop()
  }
  function press(pitch: number) {
    if (!trackId) return
    release(pitch, true)
    const state: Held = { started: false, released: false, began: performance.now() }
    live.current.set(pitch, state)
    void u.run(async () => {
      try {
        await u.transport.resume()
      } catch (e) {
        live.current.delete(pitch)
        throw e
      }
      if (live.current.get(pitch) !== state) return
      state.began = performance.now()
      state.started = true
      u.midi.keyboard(trackId, pitch, velocity, channel, 'touch')
      if (state.released) release(pitch)
    })
  }
  function trigger(pitch: number) {
    press(pitch)
    const current = live.current.get(pitch)
    if (current)
      current.timer = window.setTimeout(() => {
        if (live.current.get(pitch) === current) release(pitch)
      }, 170)
  }
  return { press, release, trigger }
}
