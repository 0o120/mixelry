import type { PointerEvent } from 'react'
import type { Studio } from '../studio'
import { RATE } from '../model'
import { drag } from './common'

export function edgeDrag(
  e: PointerEvent,
  u: Studio,
  move: (m: globalThis.PointerEvent) => void,
  finish: (m: globalThis.PointerEvent) => void,
  cancel: () => void,
  capture?: Element,
) {
  const bounds = e.currentTarget.closest('.timeline')?.querySelector('.ruler')?.getBoundingClientRect()
  let last: globalThis.PointerEvent | undefined,
    handle = 0
  function animate() {
    if (!last || !bounds) return
    const { clientX: x } = last
    const velocity =
      x > bounds.right - 23
        ? Math.min(20, (x - bounds.right + 23) * 0.45)
        : x < bounds.left + 23
          ? -Math.min(20, (bounds.left + 23 - x) * 0.45)
          : 0
    if (velocity && u.origin + (velocity * RATE) / u.pps > 0) {
      u.scroll(u.origin + (velocity * RATE) / u.pps)
      move(last)
    }
    handle = requestAnimationFrame(animate)
  }
  drag(
    e,
    (m) => {
      if (!last) handle = requestAnimationFrame(animate)
      last = m
      move(m)
    },
    (m) => {
      cancelAnimationFrame(handle)
      finish(m)
    },
    () => {
      cancelAnimationFrame(handle)
      cancel()
    },
    capture,
  )
}
