import { useState, useRef, useLayoutEffect, useMemo } from 'react'
import { ArrowRight, MoveHorizontal } from 'lucide-react'
import { clock } from '../domain'
import { RATE } from '../model'
import { scaleAtEdge, stretchBounds, type Edge } from '../stretch-edit'
import { clipTiming } from '../clip-time'
import { stretchSelection } from '../stretch-command'
import { stretchInputs } from './stretch'
import { Btn, Dialog, Field, type Props } from './common'
import { message } from '../studio'

type Unit = 'percent' | 'seconds' | 'frames'
const percent = (ratio: number) => Number((ratio * 100).toFixed(6))
function format(n: number, unit: Unit, basis: number) {
  if (unit === 'frames') return String(n)
  if (unit === 'seconds') return String(Number((n / RATE).toFixed(9)))
  return String(Number(((n * 100) / basis).toFixed(10)))
}
export function StretchDialog({ u }: Props) {
  const [unit, setUnit] = useState<Unit>('percent'),
    [value, setValue] = useState<string>()
  const [edge, setEdge] = useState<Edge>('end')
  const [failure, setFailure] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const selection = useMemo(() => {
    try {
      return { clips: stretchInputs(u, u.selected) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [u, u.selected, u.song, u.timingLocked, u.files.readOnly, u.sources, u.stretches.visible])
  const clips = selection.clips,
    anchor = clips?.[0]
  if (!clips || !anchor)
    return (
      <Dialog u={u} title="Stretch selected clips">
        <p role="alert">{selection.error ?? 'Select clips in the arrangement first.'}</p>
      </Dialog>
    )
  const single = clips.length === 1 && anchor.kind === 'audio' ? clipTiming(anchor) : undefined
  const basis = anchor.length / (single?.stretch ?? 1)
  const input = value ?? format(anchor.length, unit, basis)
  const n = Number(input)
  const requested = unit === 'percent' ? (n * basis) / 100 : unit === 'seconds' ? n * RATE : n
  const frames = Math.round(requested)
  const { lo, hi } = stretchBounds(clips, edge)
  const ratio = frames / anchor.length
  const limit = ratio > hi + 1e-12 || ratio < lo - 1e-12
  const error =
    !(Number.isFinite(n) && n > 0 && Number.isSafeInteger(frames) && frames > 0) ||
    (unit === 'frames' && !Number.isInteger(n))
      ? 'Enter a positive length of at least one whole frame.'
      : limit
        ? edge === 'start' && ratio > hi && hi < 16
          ? 'A clip would begin before the project. Keep the left edge fixed or shorten the duration.'
          : 'Choose a duration between ' +
            percent((lo * anchor.length) / basis) +
            '% and ' +
            percent((hi * anchor.length) / basis) +
            '%.'
        : ''
  const original = single?.originalLength ?? anchor.length
  const count = clips.length
  const start = edge === 'start' ? anchor.start + anchor.length - frames : anchor.start
  function changeUnit(next: Unit) {
    setValue(format(error ? anchor!.length : frames, next, basis))
    setUnit(next)
    setFailure('')
  }
  function apply() {
    if (error || !anchor || frames === anchor.length || !u.writable()) return
    try {
      if (u.writer.armed) u.writer.disarm()
      u.commitPreview()
      const original = stretchInputs(u, u.selected)
      const c = original[0]
      if (c.id !== anchor.id || c.start !== anchor.start || c.length !== anchor.length)
        throw Error('The selection changed. Reopen the stretch dialog.')
      const dest = edge === 'start' ? c.start + c.length - frames : c.start + frames
      const result = scaleAtEdge(original, c, edge, dest, u.map)
      if (result.length !== frames) throw Error('That duration is outside the available range.')
      const preview = { ...result, side: edge, x: 0, y: 0 }
      u.edgePreview = preview
      u.open()
      void stretchSelection(u, original, preview)
    } catch (e) {
      setFailure(message(e))
    }
  }
  return (
    <Dialog
      u={u}
      title="Stretch selected clips"
      footer={
        <div className="flex">
          {single && original !== anchor.length && (
            <Btn
              title="Original duration"
              onClick={() => {
                setValue(String(original))
                setUnit('frames')
                setFailure('')
              }}
            >
              Original duration
            </Btn>
          )}
          <span className="spacer" />
          <Btn title="Cancel" onClick={() => u.open()}>
            Cancel
          </Btn>
          <Btn
            title="Apply stretch"
            className="primary"
            disabled={!!error || frames === anchor.length}
            onClick={apply}
          >
            <MoveHorizontal />
            Apply stretch
          </Btn>
        </div>
      }
    >
      <div className="stretch-summary">
        <div>
          {count === 1 ? '1 clip' : count + ' clips'} · <strong>{anchor.name}</strong>
        </div>
        <div className="stretch-times">
          <span>{clock(anchor.length)}</span>
          <ArrowRight size={15} />
          <strong>{error ? '—' : clock(frames)}</strong>
        </div>
        <span>
          {error
            ? 'Check the duration'
            : frames.toLocaleString() + ' frames · ' + percent(frames / basis) + '%'}
          {single && !error && ' · ' + ((single.varispeed * basis) / frames).toFixed(3) + '× effective speed'}
        </span>
      </div>
      <div className="stretch-input">
        <Field
          label={
            unit === 'percent'
              ? single
                ? 'Time stretch (% of original)'
                : 'Length (% of current)'
              : 'New length'
          }
        >
          <input
            ref={field}
            type="number"
            step={unit === 'frames' ? 1 : 'any'}
            value={input}
            aria-label="New clip length"
            aria-invalid={!!error}
            onChange={(e) => {
              setValue(e.target.value)
              setFailure('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                apply()
              }
            }}
          />
        </Field>
        <Field label="Units">
          <select
            aria-label="Stretch units"
            value={unit}
            onChange={(e) => changeUnit(e.target.value as Unit)}
          >
            <option value="percent">Percent</option>
            <option value="seconds">Seconds</option>
            <option value="frames">Frames</option>
          </select>
        </Field>
      </div>
      <Field label="Keep fixed">
        <select
          aria-label="Fixed clip edge"
          value={edge}
          onChange={(e) => {
            setEdge(e.target.value as Edge)
            setFailure('')
          }}
        >
          <option value="end">Left edge · start</option>
          <option value="start">Right edge · end</option>
        </select>
      </Field>
      {error || failure ? (
        <p role="alert" className="hot">
          {error || failure}
        </p>
      ) : (
        <p role="status">
          From {clock(start)} to {clock(start + frames)}.{' '}
          {count > 1
            ? 'Each clip scales from its current length and keeps its own pitch mode.'
            : !single
              ? 'MIDI notes and controllers follow the new timing.'
              : (single.preservePitch ? 'Pitch stays fixed.' : 'Pitch follows the speed change.') +
                (Math.abs(single.varispeed - 1) > 0.00005
                  ? ' Varispeed stays at ' + Number(single.varispeed.toFixed(4)) + '×.'
                  : '')}
        </p>
      )}
    </Dialog>
  )
}
