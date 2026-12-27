import {
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { useWheelControl } from './wheel'
import { keyLabel, ariaShortcut, type DefaultAction } from '../shortcuts'
import { clamp } from '../domain'
import type { Studio } from '../studio'

export type Props = { u: Studio }
export const color = (value: string): CSSProperties => ({ '--track': value }) as CSSProperties
export function Btn({
  title,
  children,
  active,
  command,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string; active?: boolean; command?: DefaultAction }) {
  const key = command && keyLabel(command)
  return (
    <button
      type="button"
      aria-label={title}
      aria-keyshortcuts={command ? ariaShortcut(command) : undefined}
      title={key ? title + ' (' + key + ')' : title}
      aria-pressed={active}
      className={'btn ' + (isValidElement(children) ? 'icon ' : '') + className + (active ? ' active' : '')}
      {...props}
    >
      {children}
    </button>
  )
}
/** Position a keyboard menu near its focused control, including compact and
 * clipped rows where the native event can have zero client coordinates. */
export function menuKey(
  e: ReactKeyboardEvent,
  u: Studio,
  kind: NonNullable<Studio['contextMenu']>['kind'],
  select?: () => void,
) {
  if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return false
  e.preventDefault()
  e.stopPropagation()
  const box = e.currentTarget.getBoundingClientRect()
  select?.()
  u.contextMenu = {
    kind,
    x: Math.max(0, box.left) + Math.min(28, box.width / 2),
    y: box.top + Math.min(32, box.height),
  }
  u.notify()
  return true
}

export function Dialog({
  u,
  title,
  children,
  footer,
  wide = false,
}: {
  u: Studio
  title: string
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  // Close before React detaches the dialog so native focus restoration
  // can still return the user to the invoking control.
  useLayoutEffect(() => {
    const el = ref.current!
    // React's autoFocus runs on mount, when the native dialog is still
    // closed. Give showModal its target first and confirm focus afterward.
    const initial = el.querySelector<HTMLElement>('[data-dialog-focus]')
    if (initial) initial.autofocus = true
    el.showModal()
    if (initial && document.activeElement !== initial) initial.focus({ preventScroll: true })
    return () => el.close()
  }, [])
  return (
    <dialog
      className={wide ? 'wide' : ''}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        u.open()
      }}
      onClick={(e) => {
        if (e.target !== ref.current) return
        const r = ref.current.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) u.open()
      }}
    >
      <div className="dialog-title">
        <h2>{title}</h2>
        <Btn title="Close" onClick={() => u.open()}>
          <X />
        </Btn>
      </div>
      <div className="dialog-content">{children}</div>
      {footer && <div className="dialog-footer">{footer}</div>}
    </dialog>
  )
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  )
}
type EditProps = {
  label: string
  value: string
  onSet: (v: string) => void
  className?: string
  placeholder?: string
  maxLength?: number
}
export function TextBox({ label, value, onSet, className, placeholder, maxLength = 160 }: EditProps) {
  const [draft, setDraft] = useState<string>()
  const cancel = useRef(false)
  return (
    <input
      aria-label={label}
      title={label}
      className={className}
      type="text"
      placeholder={placeholder}
      maxLength={maxLength}
      value={draft ?? value}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onFocus={(e) => {
        cancel.current = false
        e.currentTarget.select()
      }}
      onBlur={() => {
        if (!cancel.current && draft !== undefined && draft !== value) onSet(draft)
        setDraft(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.stopPropagation()
          cancel.current = e.key === 'Escape'
          e.currentTarget.blur()
        }
      }}
    />
  )
}
type NumProps = {
  label: string
  value: number
  onSet: (n: number) => void
  min?: number
  max?: number
  step?: number
  digits?: number
  disabled?: boolean
  className?: string
}
export function Num({
  label,
  value,
  onSet,
  min = -1e12,
  max = 1e12,
  step = 1,
  digits = 4,
  disabled = false,
  className = '',
}: NumProps) {
  const [draft, setDraft] = useState<string>()
  const cancel = useRef(false)
  return (
    <input
      aria-label={label}
      title={label}
      className={'num ' + className}
      disabled={disabled}
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft ?? Number(value.toFixed(digits))}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onFocus={(e) => {
        cancel.current = false
        e.currentTarget.select()
      }}
      onBlur={() => {
        if (!cancel.current && draft !== undefined && draft.trim() && Number.isFinite(Number(draft))) {
          const n = clamp(step === 1 ? Math.round(+draft) : +draft, min, max)
          if (n !== value) onSet(n)
        }
        setDraft(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.stopPropagation()
          cancel.current = e.key === 'Escape'
          e.currentTarget.blur()
        }
      }}
    />
  )
}
export function Slider({
  u,
  label,
  value: baseValue,
  write,
  min,
  max,
  step = 0.1,
  change: edit,
  unit = '',
  vertical = false,
  reset,
  log = false,
  compact = false,
}: Props & {
  label: string
  write?: { trackId: string; param: string; scale?: number }
  value: number
  min: number
  max: number
  step?: number
  change: (value: number, preview: boolean) => void
  unit?: string
  vertical?: boolean
  reset?: number
  log?: boolean
  compact?: boolean
}) {
  const recording = !!write && u.writer.accepts(write.trackId, write.param)
  const value = recording ? u.writer.controlValue() * (write.scale ?? 1) : baseValue
  const cancelled = useRef(false)
  const change = (next: number, preview: boolean) => {
    if (!recording) {
      edit(next, preview)
      return
    }
    u.writer.ride(next / (write.scale ?? 1))
    if (!preview) u.writer.release()
  }
  const commit = () => (recording ? u.writer.release() : u.commitPreview())
  const cancel = () => {
    cancelled.current = true
    if (recording) u.writer.cancel()
    else u.cancel()
  }
  const dragging = useRef(false),
    fine = useRef(false)
  const pct = clamp(log ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min), 0, 1)
  const display = Number(value.toFixed(4)) + ' ' + unit
  const wheelRemainder = useRef({ steps: 0, time: 0, fine: false })
  const wheel = useWheelControl((amount, precise) => {
    if (dragging.current || fine.current || step <= 0) return
    const now = performance.now(),
      prior = wheelRemainder.current
    if (now - prior.time > 210 || prior.fine !== precise || Math.sign(amount) !== Math.sign(prior.steps))
      prior.steps = 0
    prior.fine = precise
    prior.time = now
    const db = unit === 'dB' || (min === -60 && max === 12)
    const movement = log
      ? value * (2 ** (amount / (precise ? 120 : 12)) - 1)
      : amount * (precise ? step : db ? Math.max(1, step) : Math.max(step, (max - min) * 0.02))
    prior.steps += movement / step
    const ticks = Math.trunc(prior.steps + Math.sign(prior.steps) * 1e-8)
    if (!ticks) return
    prior.steps -= ticks
    const n = clamp(Number((value + ticks * step).toFixed(8)), min, max)
    if (n !== value) change(n, true)
  })
  const range = (
    <input
      ref={wheel}
      data-write={recording ? 'surface' : undefined}
      aria-description={
        recording
          ? 'Writing the armed ' + u.writer.armed?.mode + ' automation lane during playback.'
          : undefined
      }
      type="range"
      aria-label={label}
      aria-valuetext={display}
      title={label + ' · ' + display + ' · Wheel to adjust, Shift for fine control, double-click to reset'}
      className={vertical ? 'vertical' : ''}
      style={{ '--value': pct * 100 + '%' } as CSSProperties}
      value={log ? Math.round(pct * 10000) : value}
      min={log ? 0 : min}
      max={log ? 10000 : max}
      step={log ? 1 : step}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        cancelled.current = false
        if (e.shiftKey) {
          const rect = e.currentTarget.getBoundingClientRect()
          const length = Math.max(1, vertical ? rect.height : rect.width)
          fine.current = true
          drag(
            e,
            (m) => {
              const delta = vertical ? e.clientY - m.clientY : m.clientX - e.clientX
              const pos = clamp(pct + delta / (length * 10), 0, 1)
              const v = log ? min * (max / min) ** pos : min + (max - min) * pos
              const next = clamp(Number((Math.round(v / step) * step).toFixed(8)), min, max)
              change(next, true)
            },
            () => {
              fine.current = false
              commit()
            },
            () => {
              fine.current = false
              cancel()
            },
          )
          return
        }
        e.stopPropagation()
        dragging.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onChange={(e) => {
        if (fine.current || cancelled.current) return
        const raw = +e.currentTarget.value
        const v = log ? clamp(Math.round((min * (max / min) ** (raw / 10000)) / step) * step, min, max) : raw
        change(v, dragging.current)
      }}
      onPointerCancel={() => {
        if (dragging.current) cancel()
        dragging.current = false
      }}
      onPointerUp={() => {
        if (dragging.current) commit()
        dragging.current = false
      }}
      onLostPointerCapture={() => {
        if (dragging.current) cancel()
        dragging.current = false
      }}
      onDoubleClick={() => change(reset ?? clamp(0, min, max), false)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (dragging.current || recording)) {
          e.preventDefault()
          e.stopPropagation()
          dragging.current = false
          cancel()
        } else if (e.key !== 'Escape') cancelled.current = false
      }}
    />
  )
  if (compact || vertical) return range
  return (
    <div className="slider-control">
      <div className="between">
        <span>{label}</span>
        <div>
          <Num
            label={label + ' value'}
            value={value}
            min={min}
            max={max}
            step={step}
            onSet={(v) => change(v, false)}
          />
          <small>{unit}</small>
        </div>
      </div>
      {range}
    </div>
  )
}
export function drag(
  e: ReactPointerEvent,
  move: (event: PointerEvent) => void,
  end?: (event: PointerEvent) => void,
  cancel?: () => void,
  capture?: Element,
) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const target = capture ?? e.currentTarget,
    pointer = e.pointerId
  target.setPointerCapture(pointer)
  function stop() {
    window.removeEventListener('pointermove', moving)
    window.removeEventListener('pointerup', done)
    window.removeEventListener('pointercancel', abort)
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', abort)
    target.removeEventListener('lostpointercapture', lost)
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer)
  }
  function moving(event: PointerEvent) {
    if (event.pointerId === pointer) move(event)
  }
  function done(event: PointerEvent) {
    if (event.pointerId === pointer) {
      stop()
      end?.(event)
    }
  }
  function abort(event?: Event) {
    if (event instanceof PointerEvent && event.pointerId !== pointer) return
    stop()
    cancel?.()
  }
  function lost() {
    if (target.isConnected) abort()
  }
  function key(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      abort()
    }
  }
  window.addEventListener('pointermove', moving)
  window.addEventListener('pointerup', done)
  window.addEventListener('pointercancel', abort)
  window.addEventListener('keydown', key, true)
  window.addEventListener('blur', abort)
  target.addEventListener('lostpointercapture', lost)
}
function clearMeter(el: HTMLElement) {
  el.classList.remove('over')
  el.setAttribute('aria-pressed', 'false')
  el.removeAttribute('aria-description')
}
export function clearLevels() {
  document.querySelectorAll<HTMLElement>('[data-level]').forEach(clearMeter)
  for (const peak of document.querySelectorAll<HTMLElement>('[data-peak]')) {
    peak.dataset.hold = '0'
    peak.classList.remove('hot')
    peak.textContent = '−∞'
  }
}
export function Meter({
  id,
  vertical = false,
  label = 'Level',
  inputTrack,
}: {
  id: string
  vertical?: boolean
  label?: string
  inputTrack?: string
}) {
  return (
    <button
      className={'meter' + (vertical ? ' upright' : '')}
      aria-label={label + ' · reset clip indicator'}
      data-level={id}
      data-input-track={inputTrack}
      aria-pressed={false}
      title={label + ' · click to clear overload'}
      onClick={(e) => clearMeter(e.currentTarget)}
    >
      <span>
        <i />
      </span>
      <span>
        <i />
      </span>
    </button>
  )
}
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [{ w, h }, setSize] = useState({ w: 1, h: 1 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    function size() {
      const w = el!.clientWidth,
        h = el!.clientHeight
      setSize((old) => (old.w === w && old.h === h ? old : { w, h }))
    }
    size()
    const observer = new ResizeObserver(size)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return { ref, w, h }
}
export function canvasContext(el: HTMLCanvasElement, w: number, h: number) {
  const ratio = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(w * ratio)),
    height = Math.max(1, Math.round(h * ratio))
  if (el.width !== width) el.width = width
  if (el.height !== height) el.height = height
  const g = el.getContext('2d')!
  g.setTransform(ratio, 0, 0, ratio, 0, 0)
  g.clearRect(0, 0, w, h)
  return g
}
