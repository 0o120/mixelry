import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2, Keyboard, Play } from 'lucide-react'
import { commands, keyName } from '../commands'
import { bindingIssue, bindings, setBinding, shortcut } from '../shortcuts'
import { remember } from '../preferences'
import {
  getSequences,
  actionStep,
  operations,
  freshSequence,
  sequenceId,
  sequenceScope,
  saveSequences,
  runSequence,
  limit,
  type Sequence,
  type EditOp,
  type EditStep,
} from '../edit-sequence'
import { Btn, Field, Dialog, Num, type Props } from './common'
import './sequences.css'

export function Sequences({ u }: Props) {
  const items = getSequences()
  const [seq, change] = useState(freshSequence)
  const [key, bind] = useState('')
  const [info, note] = useState('')
  const [error, warn] = useState('')
  const [dirty, mark] = useState(false)
  const code = sequenceId(seq)
  const current = items.find((s) => s.id === seq.id)
  const choices = commands(u)
  const conflict = bindingIssue(choices, code, key)
  const name = seq.name.trim()
  const collision = choices.find((c) => c.id !== code && c.title.toLowerCase() === name.toLowerCase())
  const validation =
    conflict || (!name ? 'Enter a name.' : collision ? 'That command name is already in use.' : '')
  let scope: string,
    targets = ''
  try {
    const { tracks, ids, cuts } = sequenceScope(u.song, seq, u)
    targets = tracks.join(', ')
    scope =
      ids.length + (ids.length === 1 ? ' clip' : ' clips') + ' · ' + cuts + (cuts === 1 ? ' cut' : ' cuts')
  } catch (e) {
    scope = e instanceof Error ? e.message : String(e)
  }
  const ready =
    !!targets &&
    !u.timingLocked &&
    !u.editing &&
    !u.writer.active &&
    !u.stretches.busy &&
    !u.files.readOnly &&
    !u.audition

  const select = (s?: Sequence) => {
    change(s ?? freshSequence())
    bind(s ? shortcut({ id: sequenceId(s) }) : '')
    warn('')
    note('')
    mark(false)
  }
  const edit = (patch: Partial<Sequence>) => {
    change((prior) => ({ ...prior, ...patch }))
    warn('')
    note('')
    mark(true)
  }
  const step = (i: number, value: EditStep) => edit({ steps: seq.steps.map((k, j) => (i === j ? value : k)) })
  const move = (from: number, to: number) => {
    const list = seq.steps.slice()
    list.splice(to, 0, ...list.splice(from, 1))
    edit({ steps: list })
  }
  const save = () => {
    try {
      if (validation) return
      const next = { ...seq, name }
      saveSequences(current ? items.map((s) => (s === current ? next : s)) : [...items, next])
      const written = setBinding(code, key)
      select(next)
      if (!written) warn('Sequence saved. Shortcut available in this tab only.')
      else note('Saved in this browser. Run by name with Ctrl+K or use the assigned shortcut.')
      u.notify()
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e))
    }
  }
  const remove = () => {
    try {
      saveSequences(items.filter((s) => s !== current))
      delete bindings[code]
      const written = remember('keymap', bindings)
      select()
      note(written ? 'Sequence removed.' : 'Sequence removed. Could not update saved shortcuts.')
      u.notify()
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <Dialog
      u={u}
      title="Command sequences"
      wide
      footer={
        <div className="sequence-actions">
          <Btn title="Back to commands" onClick={() => u.open('palette')}>
            Back
          </Btn>
          {current && (
            <Btn title="Delete sequence" onClick={remove}>
              <Trash2 />
              Delete
            </Btn>
          )}
          <span className="spacer" />
          <Btn
            title="Run sequence"
            disabled={!ready || !!validation}
            onClick={() => {
              u.open()
              void u.run(() => runSequence(u, seq))
            }}
          >
            <Play />
            Run sequence
          </Btn>
          <Btn title="Save sequence" className="primary" disabled={!!validation} onClick={save}>
            Save sequence
          </Btn>
        </div>
      }
    >
      <div className="sequence-app">
        <div className="sequence-settings">
          <Field label="Sequence">
            <select
              aria-label="Choose sequence"
              value={current?.id ?? ''}
              onChange={(e) => select(items.find((s) => s.id === e.target.value))}
            >
              <option value="">New sequence</option>
              {items.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Command name">
            <input
              aria-label="Command name"
              maxLength={72}
              value={seq.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </Field>
          <Field label="Shortcut · Backspace clears">
            <span className="sequence-bind">
              <Keyboard />
              <input
                aria-label="Sequence shortcut"
                readOnly
                value={key}
                placeholder="Press keys"
                onKeyDown={(e) => {
                  if (
                    ['Tab', 'Shift', 'Alt', 'Control', 'Meta', 'Escape'].includes(e.key) ||
                    e.nativeEvent.isComposing
                  )
                    return
                  e.preventDefault()
                  e.stopPropagation()
                  const k = keyName(e)
                  if (k) {
                    bind(k === 'Backspace' ? '' : k)
                    note('')
                    warn('')
                    mark(true)
                  }
                }}
              />
            </span>
          </Field>
        </div>
        <Field label="Apply to">
          <select
            aria-label="Sequence scope"
            value={seq.scope}
            onChange={(e) => edit({ scope: e.target.value as Sequence['scope'] })}
          >
            <option value="span">Time selection on selected audio clips</option>
            <option value="track">Time selection on the active track</option>
            <option value="clips">Entire selected audio clips</option>
          </select>
        </Field>
        {seq.scope !== 'clips' && (
          <small>
            Split at both ends of the time selection and edit only the overlapping portions. The rest of each
            recording stays in place.
          </small>
        )}
        <ol className="sequence-list">
          {seq.steps.map((value, i) => {
            const op = operations[value.op]
            return (
              <li key={i}>
                <span>{i + 1}</span>
                <select
                  aria-label={'Step ' + (i + 1)}
                  value={value.op}
                  onChange={(e) => step(i, actionStep(e.target.value as EditOp))}
                >
                  {Object.entries(operations).map(([key, v]) => (
                    <option key={key} value={key}>
                      {v.title}
                    </option>
                  ))}
                </select>
                <div className="sequence-value">
                  {'value' in op && (
                    <>
                      <Num
                        label={'Step ' + (i + 1) + ' ' + op.unit}
                        value={value.value!}
                        min={op.min}
                        max={op.max}
                        step={value.op === 'nudge' ? 1 : 0.1}
                        onSet={(v) => step(i, { ...value, value: v })}
                      />
                      <small>{op.unit}</small>
                    </>
                  )}
                </div>
                <div className="sequence-actions">
                  <Btn title={'Move step ' + (i + 1) + ' up'} disabled={!i} onClick={() => move(i, i - 1)}>
                    <ArrowUp />
                  </Btn>
                  <Btn
                    title={'Move step ' + (i + 1) + ' down'}
                    disabled={i + 1 === seq.steps.length}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown />
                  </Btn>
                  <Btn
                    title={'Remove step ' + (i + 1)}
                    disabled={seq.steps.length === 1}
                    onClick={() => edit({ steps: seq.steps.filter((_, j) => j !== i) })}
                  >
                    <Trash2 />
                  </Btn>
                </div>
              </li>
            )
          })}
        </ol>
        <div className="sequence-actions">
          <Btn
            title="Add step"
            disabled={seq.steps.length >= limit}
            onClick={() => edit({ steps: [...seq.steps, actionStep('gain')] })}
          >
            <Plus />
            Add step
          </Btn>
          <small>One undo restores the whole edit. Fades shorten to fit short clips.</small>
        </div>
        <div className="sequence-scope">
          <h3>Current targets</h3>
          <span>{scope}</span>
          {targets && <strong>{targets}</strong>}
          {targets && !ready && (
            <small>Finish the current operation or switch to an editable project before running.</small>
          )}
        </div>
        {error || validation ? (
          <p role="alert" className="hot">
            {error || validation}
          </p>
        ) : (
          <small role="status">
            {info ||
              (dirty
                ? 'Unsaved sequence. Save before switching or closing.'
                : 'Only saved sequences are available from command search.')}
          </small>
        )}
      </div>
    </Dialog>
  )
}
