import { ArrowDown, ArrowUp, Minus, Plus, Power } from 'lucide-react'
import { useState } from 'react'
import { Btn, Field, Num } from '../ui/common'
import { newStep } from './project'
import { MAX_STEPS, type GrooveTemplate, type NoteChain, type NoteStep } from './state'

const names = {
  groove: 'Groove',
  quantize: 'Quantize',
  swing: 'Swing',
  humanize: 'Humanize',
  transpose: 'Transpose',
  chord: 'Chord',
  ratchet: 'Ratchet',
  arpeggio: 'Arpeggio',
  echo: 'Echo',
}
type Kind = Exclude<NoteStep['type'], 'groove'>
const kinds = Object.keys(names).filter((name): name is Kind => name !== 'groove')
const chords: [string, number[]][] = [
  ['Major', [4, 7]],
  ['Minor', [3, 7]],
  ['Suspended 2', [2, 7]],
  ['Suspended 4', [5, 7]],
  ['Open fifth', [7]],
  ['Octave', [12]],
  ['Major 7', [4, 7, 11]],
  ['Minor 7', [3, 7, 10]],
  ['Dominant 7', [4, 7, 10]],
  ['Diminished', [3, 6]],
]
const grids: [number, string][] = [
  [1920, '1/2'],
  [960, '1/4'],
  [640, '1/4T'],
  [480, '1/8'],
  [320, '1/8T'],
  [240, '1/16'],
  [160, '1/16T'],
  [120, '1/32'],
  [80, '1/32T'],
  [60, '1/64'],
]
export function Grid({
  label,
  value,
  set,
  disabled,
}: {
  label: string
  value: number
  set: (n: number) => void
  disabled: boolean
}) {
  return (
    <Field label={label}>
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => set(+e.target.value)}>
        {!grids.some(([n]) => n === value) && <option value={value}>{value} ticks</option>}
        {grids.map(([n, name]) => (
          <option value={n} key={n}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  )
}

type Settings = {
  step: NoteStep
  set: (patch: Partial<NoteStep>) => void
  disabled: boolean
  templates: GrooveTemplate[]
}
function Settings({ step, set, disabled, templates }: Settings) {
  const number = (
    label: string,
    value: number,
    min: number,
    max: number,
    accept: (n: number) => void,
    unit = '',
  ) => (
    <Field label={label}>
      <div className="groove-number">
        <Num label={label} min={min} max={max} value={value} onSet={accept} disabled={disabled} />
        {unit}
      </div>
    </Field>
  )
  const percent = (label: string, value: number, accept: (n: number) => void, min = 0, max = 100) =>
    number(label, Math.round(value * 100), min, max, (v) => accept(v / 100), '%')
  return (
    <div className="groove-settings">
      {'stepTicks' in step && (
        <Grid
          label="Step grid"
          value={step.stepTicks}
          set={(stepTicks) => set({ stepTicks })}
          disabled={disabled}
        />
      )}
      {step.type === 'groove' && (
        <>
          <Field label="Template for this step">
            <select
              aria-label="Template for this step"
              className="groove-source"
              disabled={disabled}
              value={step.templateId}
              onChange={(e) => set({ templateId: e.target.value })}
            >
              {templates.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
          {percent('Groove timing', step.timing, (timing) => set({ timing }))}
          {percent('Groove velocity', step.velocity, (velocity) => set({ velocity }))}
        </>
      )}
      {step.type === 'quantize' &&
        percent('Quantize strength', step.strength, (strength) => set({ strength }))}
      {step.type === 'swing' && percent('Swing amount', step.amount, (amount) => set({ amount }), -95, 95)}
      {step.type === 'humanize' && (
        <>
          {number('Timing variation', step.timing, 0, 3840, (timing) => set({ timing }), 'ticks')}
          {number('Velocity variation', step.velocity, 0, 126, (velocity) => set({ velocity }))}
        </>
      )}
      {step.type === 'transpose' &&
        number('Semitones', step.semitones, -127, 127, (semitones) => set({ semitones }))}
      {step.type === 'ratchet' && number('Repeats', step.count, 2, 16, (count) => set({ count }))}
      {step.type === 'echo' && (
        <>
          {number('Echo count', step.count, 1, 16, (count) => set({ count }))}
          {percent('Echo velocity', step.decay, (decay) => set({ decay }))}
        </>
      )}
      {step.type === 'arpeggio' && (
        <>
          <Field label="Direction">
            <select
              value={step.direction}
              disabled={disabled}
              aria-label="Arpeggio direction"
              onChange={(e) => set({ direction: e.target.value as typeof step.direction })}
            >
              <option value="up">Up</option>
              <option value="down">Down</option>
              <option value="bounce">Bounce</option>
            </select>
          </Field>
          {number('Octaves', step.octaves, 1, 4, (octaves) => set({ octaves }))}
          {percent('Gate', step.gate, (gate) => set({ gate }), 1)}
        </>
      )}
      {step.type === 'chord' && (
        <Field label="Voicing">
          <select
            aria-label="Chord voicing"
            value={step.intervals.join(',')}
            disabled={disabled}
            onChange={(e) => set({ intervals: e.target.value.split(',').map(Number) })}
          >
            {!chords.some(([, intervals]) => intervals.join(',') === step.intervals.join(',')) && (
              <option value={step.intervals.join(',')}>Custom</option>
            )}
            {chords.map(([name, intervals]) => (
              <option value={intervals.join(',')} key={name}>
                {name}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  )
}
type Props = {
  templates: GrooveTemplate[]
  chain?: NoteChain
  disabled: boolean
  selected: number
  select: (index: number) => void
  edit: (label: string, fn: (value: NoteChain) => void) => void
}
export function Steps({ templates, chain, disabled, edit, selected, select }: Props) {
  const [kind, setKind] = useState<Kind>('quantize')
  const steps = chain?.steps ?? []
  const active = Math.min(steps.length - 1, Math.max(0, selected))
  const current = steps[active]
  const label = (step: NoteStep) =>
    step.type === 'groove'
      ? (templates.find((t) => t.id === step.templateId)?.name ?? 'Groove')
      : names[step.type]
  function move(at: number, to: number) {
    edit('Reorder note chain', (c) => {
      const [step] = c.steps.splice(at, 1)
      c.steps.splice(to, 0, step)
    })
    select(to)
  }
  return (
    <>
      <div className="groove-row">
        <select
          aria-label="Note effect"
          value={kind}
          disabled={disabled}
          onChange={(e) => setKind(e.target.value as Kind)}
        >
          {kinds.map((k) => (
            <option value={k} key={k}>
              {names[k]}
            </option>
          ))}
        </select>
        <Btn
          title="Add note effect"
          disabled={disabled || steps.length >= MAX_STEPS}
          onClick={() => {
            edit('Add ' + names[kind], (c) => {
              c.steps.push(newStep(kind))
            })
            select(steps.length)
          }}
        >
          <Plus />
          Add
        </Btn>
        <Btn
          title="Bypass note chain"
          active={!!chain?.bypass}
          disabled={disabled || !steps.length}
          onClick={() =>
            edit('Toggle note chain', (c) => {
              c.bypass = !c.bypass
            })
          }
        >
          Bypass
        </Btn>
      </div>
      {!steps.length ? (
        <p className="groove-blank">
          Add a note effect or assign a groove. The piano roll keeps your source notes.
        </p>
      ) : (
        <ol className={'groove-steps' + (chain?.bypass ? ' bypass' : '')} aria-label="Note chain order">
          {steps.map((step, i) => (
            <li key={i} className={step.bypass ? 'bypass' : ''}>
              <Btn
                title={'Bypass step ' + (i + 1)}
                active={!!step.bypass}
                disabled={disabled}
                onClick={() =>
                  edit('Toggle ' + label(step), (c) => {
                    c.steps[i].bypass = !c.steps[i].bypass
                  })
                }
              >
                <Power />
              </Btn>
              <Btn
                title={'Edit step ' + (i + 1) + ' ' + label(step)}
                className="groove-step-name"
                active={active === i}
                onClick={() => select(i)}
              >
                <span>
                  {i + 1}. {label(step)}
                </span>
              </Btn>
              <Btn
                title={'Move step ' + (i + 1) + ' up'}
                disabled={disabled || i === 0}
                onClick={() => move(i, i - 1)}
              >
                <ArrowUp />
              </Btn>
              <Btn
                title={'Move step ' + (i + 1) + ' down'}
                disabled={disabled || i === steps.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown />
              </Btn>
              <Btn
                title={'Remove step ' + (i + 1)}
                disabled={disabled}
                onClick={() =>
                  edit('Remove ' + label(step), (c) => {
                    c.steps.splice(i, 1)
                  })
                }
              >
                <Minus />
              </Btn>
            </li>
          ))}
        </ol>
      )}
      {current && (
        <Settings
          step={current}
          set={(patch) =>
            edit('Adjust ' + label(current), (c) => {
              Object.assign(c.steps[active], patch)
            })
          }
          disabled={disabled}
          templates={templates}
        />
      )}
      {chain && steps.some((s) => s.type === 'humanize') && (
        <div className="groove-row">
          <Field label="Random seed">
            <Num
              label="Random seed"
              min={0}
              max={0xffffffff}
              value={chain.seed}
              disabled={disabled}
              onSet={(seed) =>
                edit('Set note chain seed', (c) => {
                  c.seed = seed
                })
              }
            />
          </Field>
          <Btn
            title="Next random seed"
            disabled={disabled}
            onClick={() =>
              edit('Change note chain seed', (c) => {
                c.seed = (c.seed + 1) >>> 0
              })
            }
          >
            Next seed
          </Btn>
        </div>
      )}
    </>
  )
}
