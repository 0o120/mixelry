import { useState, type CSSProperties } from 'react'
import { ArrowUpRight, RotateCcw } from 'lucide-react'
import { Btn, Num } from '../ui/common'
import type { Controls, Parameter } from './device'

type Props = {
  params: Parameter[]
  values: Controls
  ramp: Controls
  change: (values: Controls, ramp: Controls) => void
}
function Value({
  p,
  value,
  label,
  set,
}: {
  p: Parameter
  value: number
  label: string
  set: (x: number) => void
}) {
  const { min, max } = p
  if (p.readonly) return <span>{p.formatted || Number(value.toPrecision(5))}</span>
  if (p.choices)
    return (
      <select aria-label={label} value={value} onChange={(e) => set(+e.target.value)}>
        {p.choices.map((n, i) => (
          <option value={i + min} key={i}>
            {n}
          </option>
        ))}
      </select>
    )
  const step = p.stepped ? 1 : (max - min) / 1000
  return (
    <div className="wc-value">
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--value': (100 * (value - min)) / (max - min) + '%' } as CSSProperties}
        onChange={(e) => set(Math.max(min, Math.min(max, +e.target.value)))}
      />
      <Num
        label={label + ' value'}
        min={min}
        max={max}
        step={step}
        digits={6}
        value={value}
        onSet={(v) => set(p.stepped ? Math.round(v) : v)}
      />
    </div>
  )
}
export function Parameters({ params, values, ramp, change }: Props) {
  const [query, search] = useState('')
  const [mode, pick] = useState('All')
  const have = Object.keys(ramp).length
  const filtered = params.filter(
    (p) =>
      (mode === 'All' ||
        (mode === 'Ramps' && Object.hasOwn(ramp, p.id)) ||
        (mode === 'Modified' && (values[p.id] ?? p.value) !== p.initial)) &&
      (p.name + ' ' + p.group).toLowerCase().includes(query.trim().toLowerCase()),
  )
  if (!params.length) return <p>This device exposes no controls. It will run with its own settings.</p>
  return (
    <>
      <div className="wc-param-head">
        <input
          type="search"
          placeholder="Find a parameter"
          aria-label="Find a plug-in parameter"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="Show parameters" value={mode} onChange={(e) => pick(e.target.value)}>
          <option value="All">All · {params.length}</option>
          <option value="Modified">Modified</option>
          <option value="Ramps">Ramps · {have}</option>
        </select>
        <Btn
          title="Reset controls"
          onClick={() => {
            change(Object.fromEntries(params.filter((p) => !p.readonly).map((p) => [p.id, p.initial])), {})
          }}
        >
          <RotateCcw size={14} />
          Reset
        </Btn>
      </div>
      <div role="group" className="wc-parameters" aria-label="Plug-in controls">
        {filtered.map((p) => {
          const key = p.id,
            v = values[key] ?? p.value,
            active = Object.hasOwn(ramp, key)
          const toggle = () => {
            const next = { ...ramp }
            if (active) delete next[key]
            else next[key] = v
            change(values, next)
          }
          return (
            <div key={key} className={'wc-param' + (active ? ' wc-ramp-on' : '')}>
              <div className="wc-setting">
                <div className="wc-name" title={p.group + ' · ' + p.name}>
                  <span>{p.name}</span>
                  <small>{[p.group, v === p.value ? p.formatted : ''].filter(Boolean).join(' · ')}</small>
                </div>
                <Value p={p} value={v} label={p.name} set={(x) => change({ ...values, [key]: x }, ramp)} />
                {p.automatable && !p.readonly ? (
                  <Btn
                    title={'Ramp ' + p.name}
                    active={active}
                    disabled={!active && have >= 8}
                    onClick={toggle}
                  >
                    <ArrowUpRight />
                  </Btn>
                ) : (
                  <span />
                )}
              </div>
              {active && (
                <div className="wc-setting">
                  <span className="wc-end">End value</span>
                  <Value
                    p={p}
                    value={ramp[key]}
                    label={p.name + ' end'}
                    set={(x) => change(values, { ...ramp, [key]: x })}
                  />
                </div>
              )}
            </div>
          )
        })}
        {!filtered.length && <small>No matching controls.</small>}
      </div>
      <small>Use ↗ to ramp from the current value to an end value over the clip. Up to eight ramps.</small>
    </>
  )
}
