import { useState } from 'react'
import { ChevronUp, ChevronDown, Trash2 } from 'lucide-react'
import { clamp } from '../domain'
import {
  CHANCE,
  drawStroke,
  editExpression,
  expressionRange,
  noteValue,
  RELEASE,
  VELOCITY,
} from '../expression'
import { noteName } from '../notes'
import type { MidiClip, Note } from '../model'
import { Btn, drag, Num, type Props } from './common'

type Options = Props & {
  c: MidiClip
  cc: number
  setCC: (v: number) => void
  channel: number
  setChannel: (v: number) => void
  step: number
  available: number
  begin: number
  end: number
  tickAt: (x: number) => number
  x: (tick: number) => number
  change: (label: string, fn: (c: MidiClip, selected: Note[]) => void, preview?: boolean) => void
  picked: Set<string>
}

const popular: [number, string][] = [
  [-1, 'Bend'],
  [-3, 'Pressure'],
  [74, 'Timbre'],
  [1, 'Mod'],
  [7, 'Volume'],
  [11, 'Express'],
  [64, 'Pedal'],
  [10, 'Pan'],
  [0, 'Bank MSB'],
  [32, 'Bank LSB'],
  [-2, 'Program'],
]
export function Expression({
  u,
  c,
  cc,
  setCC,
  channel,
  setChannel,
  step,
  available,
  begin,
  end,
  tickAt,
  x,
  change,
  picked,
}: Options) {
  const [expanded, expand] = useState(false)
  const [tick, selectTick] = useState(begin)
  const [last, setLast] = useState(0)
  const [min, max] = expressionRange(cc)
  const [lo, hi] = [begin, Math.max(begin, end - 1)]
  const at = clamp(tick, lo, hi)
  const notes = cc <= CHANCE
  const first = c.notes.find((n) => picked.has(n.id))
  const points = notes
    ? c.notes.map((n) => ({ tick: n.tick, value: noteValue(n, cc), selected: picked.has(n.id) }))
    : c.controllers
        .filter((n) => n.channel === channel && n.cc === cc)
        .map((n) => ({ ...n, selected: n.tick === at }))
  const exact = points.find((n) => n.tick === at)
  const value = exact?.value ?? points.findLast((n) => n.tick <= at)?.value ?? (cc === -1 ? 0 : last)
  const ratio = (n: number) => (n - min) / (max - min)
  function put(tick: number, v: number) {
    selectTick(tick)
    setLast(v)
    change('Set expression', (item) => editExpression(item, cc, channel, step, new Map([[tick, v]]), picked))
  }
  function remove() {
    change('Delete expression', (item) => {
      item.controllers = item.controllers.filter((e) => e.cc !== cc || e.channel !== channel || e.tick !== at)
    })
  }
  return (
    <>
      {expanded && (
        <div className="piano-tools expression-settings">
          {notes ? (
            <small>
              {picked.size ? 'Selected notes only' : 'All visible notes'} · Drag across the bars to shape
              values.
            </small>
          ) : (
            <>
              <label>
                Ch{' '}
                <Num
                  label="Expression channel"
                  min={1}
                  max={16}
                  value={channel + 1}
                  onSet={(n) => setChannel(n - 1)}
                />
              </label>
              {cc >= 0 && cc < 128 && (
                <label>
                  CC <Num label="Controller number" min={0} max={127} value={cc} onSet={setCC} />
                </label>
              )}
              {cc >= 128 && (
                <label>
                  Poly pressure{' '}
                  <Num
                    label="Pressure pitch"
                    min={0}
                    max={127}
                    value={cc - 128}
                    onSet={(v) => setCC(128 + v)}
                  />{' '}
                  {noteName(cc - 128)}
                </label>
              )}
              <label>
                Tick <Num label="Expression tick" min={lo} max={hi} value={at} onSet={selectTick} />
              </label>
              <label>
                Value{' '}
                <Num label="Expression value" min={min} max={max} value={value} onSet={(v) => put(at, v)} />
              </label>
              <Btn title="Set controller at tick" onClick={() => put(at, value)}>
                Set
              </Btn>
              <Btn title="Delete controller at tick" disabled={!exact} onClick={remove}>
                <Trash2 />
              </Btn>
              <small>
                {points.length} {points.length === 1 ? 'event' : 'events'}
              </small>
            </>
          )}
        </div>
      )}
      <div className={'expression' + (expanded ? ' expanded-expression' : '')}>
        <select
          aria-label="Note expression"
          title={
            cc >= 128
              ? 'Polyphonic pressure on ' + noteName(cc - 128)
              : 'Choose velocity, release, chance or a MIDI control'
          }
          value={cc}
          onChange={(e) => {
            setCC(+e.target.value)
            setLast(0)
          }}
        >
          <option value={VELOCITY}>Velocity</option>
          <option value={RELEASE}>Release</option>
          <option value={CHANCE}>Chance</option>
          {popular.map(([num, name]) => (
            <option key={num} value={num}>
              {name}
            </option>
          ))}
          <option value={cc >= 128 ? cc : 128 + (first?.pitch ?? 60)}>Key AT</option>
          <optgroup label="Continuous controllers">
            {Array.from({ length: 128 }, (_, i) => i)
              .filter((v) => !popular.some(([n]) => n === v))
              .map((n) => (
                <option key={n} value={n}>
                  CC {n}
                </option>
              ))}
          </optgroup>
        </select>
        <div
          className="cc-lane"
          style={{ width: available }}
          role="group"
          aria-label={'Expression lane · ' + points.length + ' events'}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            const bounds = e.currentTarget.getBoundingClientRect()
            const previous = tick
            const values = new Map<number, number>()
            let from = tickAt(e.clientX)
            if (!notes && (from < begin || from >= end)) {
              u.alert('Draw controllers inside the writing part.')
              return
            }
            function draw(px: number, py: number) {
              const pct = clamp(1 - (py - bounds.top) / bounds.height, 0, 1)
              const next = notes ? tickAt(px) : clamp(tickAt(px), lo, hi)
              const v = min + pct * (max - min)
              drawStroke(values, from, next, v, step)
              from = next
              change(
                'Draw expression',
                (item) => editExpression(item, cc, channel, step, values, picked),
                true,
              )
              selectTick(next)
              setLast(Math.round(v))
            }
            draw(e.clientX, e.clientY)
            drag(
              e,
              (m) => draw(m.clientX, m.clientY),
              u.commitPreview,
              () => {
                selectTick(previous)
                u.cancel()
              },
            )
          }}
        >
          {cc === -1 && <div className="zero-bend" />}
          {points
            .filter((p) => x(p.tick) >= -5 && x(p.tick) < available + 6)
            .map((p, i) => {
              const a = ratio(p.value),
                base = cc === -1 ? 0.5 : 0
              return (
                <i
                  key={i}
                  className={p.selected ? 'chosen' : ''}
                  style={{
                    left: x(p.tick),
                    bottom: Math.min(a, base) * 100 + '%',
                    height: 'max(1px,' + Math.abs(a - base) * 100 + '%)',
                  }}
                />
              )
            })}
        </div>
        <Btn title="Expression settings" active={expanded} onClick={() => expand(!expanded)}>
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </Btn>
      </div>
    </>
  )
}
