import { useLayoutEffect, useRef } from 'react'
import type { Studio } from '../studio'

type Adjust = (notches: number, fine: boolean) => void
const handlers = new WeakMap<HTMLInputElement, Adjust>()

/** Native wheel units vary by browser and hardware. Keep high-resolution
 * trackpad input proportional, without making one mouse detent jump 3 dB. */
export function wheelPixels(value: number, mode: number) {
  if (!Number.isFinite(value)) return 0
  return value * (mode === 1 ? 32 : mode === 2 ? 300 : 1)
}
export function wheelSteps(delta: number, mode: number) {
  const pixels = wheelPixels(delta, mode)
  const magnitude = Math.abs(pixels)
  return (
    -Math.sign(pixels) *
    Math.min(4, magnitude >= 75 ? Math.max(1, Math.round(magnitude / 110)) : magnitude / 100)
  )
}
export function useWheelControl(adjust: Adjust) {
  const ref = useRef<HTMLInputElement>(null)
  const latest = useRef(adjust)
  latest.current = adjust
  useLayoutEffect(() => {
    const input = ref.current
    if (!input) return
    handlers.set(input, (steps, fine) => latest.current(steps, fine))
    return () => {
      handlers.delete(input)
    }
  })
  return ref
}

/** Native capture precedes timeline zoom and browser scrolling. Do not
 * move focus to a slider, seek or scroll any ancestor while adjusting it. */
export function installWheel(u: Studio) {
  let active: HTMLInputElement | undefined
  let timer = 0,
    accum = 0,
    modifier = false
  function finish(cancel = false) {
    if (!active) return
    clearTimeout(timer)
    const prior = active
    active = undefined
    accum = 0
    if (prior.dataset.write !== undefined) {
      if (cancel) u.writer.cancel()
      else u.writer.release()
    } else if (u.editing) {
      if (cancel) u.cancel()
      else u.commitPreview()
    }
  }
  function wheel(e: WheelEvent) {
    if (e.defaultPrevented || !(e.target instanceof Element)) return
    const input =
      e.target.closest<HTMLInputElement>('input[type=range]') ??
      e.target.closest('.slider-control')?.querySelector<HTMLInputElement>('input[type=range]')
    if (!input) {
      const mixer = e.target.closest<HTMLElement>('.console .mixer')
      // An ordinary wheel can traverse a wide console once it fits
      // vertically. Compact displays retain native vertical scrolling.
      if (
        mixer &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        mixer.scrollWidth > mixer.clientWidth &&
        (e.shiftKey || mixer.scrollHeight <= mixer.clientHeight + 1) &&
        Math.abs(e.deltaY) > Math.abs(e.deltaX)
      ) {
        e.preventDefault()
        mixer.scrollLeft += wheelPixels(e.deltaY, e.deltaMode)
      }
      return
    }
    if (input.matches(':disabled') || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
    e.preventDefault()
    e.stopPropagation()
    if (u.booting || u.job || input.matches(':active')) return
    if (active !== input || modifier !== e.shiftKey) finish()
    if (!active && u.editing) return
    active = input
    modifier = e.shiftKey
    clearTimeout(timer)
    timer = window.setTimeout(() => finish(), 200)
    const steps = wheelSteps(e.deltaY, e.deltaMode)
    const handler = handlers.get(input)
    if (handler) {
      handler(steps, modifier)
      return
    }
    // Standalone native ranges such as zoom controls, playheads and write
    // sliders share the same input event path as a keyboard adjustment.
    const lo = Number(input.min || 0),
      hi = Number(input.max || 100),
      step = Number(input.step || 1)
    if (!Number.isFinite(step) || step <= 0) return
    const direction = input.dataset.wheelDirection === 'scroll' ? -1 : 1
    const stepCount = modifier ? 1 : Math.max(1, Math.round((hi - lo) / step / 40))
    accum += steps * stepCount * direction
    const whole = Math.trunc(accum)
    accum -= whole
    if (!whole) return
    const before = input.value
    input.stepUp(whole)
    if (before !== input.value) input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const commit = () => finish()
  const key = (e: KeyboardEvent) => {
    if (!active) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish(true)
    } else if (!['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) finish()
  }
  window.addEventListener('wheel', wheel, { capture: true, passive: false })
  window.addEventListener('pointerdown', commit, true)
  window.addEventListener('keydown', key, true)
  window.addEventListener('blur', commit)
  window.addEventListener('pagehide', commit)
  return () => {
    window.removeEventListener('wheel', wheel, true)
    window.removeEventListener('pointerdown', commit, true)
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', commit)
    window.removeEventListener('pagehide', commit)
    finish()
  }
}
