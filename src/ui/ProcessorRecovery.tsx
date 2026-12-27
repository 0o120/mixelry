import { useState } from 'react'
import { effectSpecs } from '../engine/effects'
import { instrumentSpecs } from '../engine/instruments'
import { processorIssues, resolveProcessor, safeMode, type ProcessorIssue } from '../processors'
import { findTrack } from '../domain'
import { Btn, Dialog, type Props } from './common'
import type { ReactNode } from 'react'

function description(v: ProcessorIssue) {
  const { location } = v
  const label =
    location.kind === 'effect'
      ? 'Insert'
      : location.layers.length
        ? 'Layer ' + location.layers.map((n) => n + 1).join('.')
        : 'Instrument'
  return label + ' · ' + v.type + (v.version === undefined ? '' : ' · v' + v.version)
}
export function MissingProcessors({ u, items }: Props & { items: ProcessorIssue[] }) {
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  if (!items.length) return null
  function apply(item: ProcessorIssue, type?: string) {
    const before = u.project.head
    u.edit((type ? 'Replace ' : 'Upgrade ') + item.type, (s) => resolveProcessor(s, item, type))
    setError(before === u.project.head ? (u.toast?.text ?? 'Could not restore the processor.') : '')
  }
  return (
    <section className="processor-issues stack">
      <h3>State retained in history</h3>
      {items.map((item) => {
        const inst = item.location.kind === 'instrument'
        const target = item.location
        const track = findTrack(u.song, item.trackId)
        const locked =
          track?.locked ||
          (target.kind === 'effect' && track?.effects.find((e) => e.id === target.id)?.locked)
        const disabled = u.files.readOnly || u.capture.busy || safeMode(u.song) || !!locked
        const choices = inst ? instrumentSpecs : effectSpecs
        return (
          <div className="processor-issue" key={item.key}>
            <div>
              <strong>
                {item.name} · {description(item)}
              </strong>
              <small>
                {item.status === 'upgrade'
                  ? 'Using converted parameters. Save this state to edit them.'
                  : (item.status === 'missing' ? 'Unavailable. ' : 'Unsupported state. ') +
                    (inst ? 'This voice is silent.' : 'This effect is bypassed.')}
              </small>
              {locked && <small>Unlock the insert or track first.</small>}
            </div>
            {item.status === 'upgrade' ? (
              <Btn title={'Upgrade ' + item.type} disabled={disabled} onClick={() => apply(item)}>
                Upgrade to v{item.latest}
              </Btn>
            ) : (
              <>
                <select
                  aria-label={'Replacement for ' + item.type}
                  disabled={disabled}
                  value={chosen[item.key] ?? ''}
                  onChange={(e) => setChosen({ ...chosen, [item.key]: e.target.value })}
                >
                  <option value="">Choose replacement…</option>
                  {Object.entries(choices)
                    .filter(([kind]) => kind !== 'sampler')
                    .map(([kind, v]) => (
                      <option key={kind} value={kind}>
                        {v.name}
                      </option>
                    ))}
                </select>
                <Btn
                  title={'Replace ' + item.type}
                  disabled={disabled || !chosen[item.key]}
                  onClick={() => apply(item, chosen[item.key])}
                >
                  Replace
                </Btn>
              </>
            )}
          </div>
        )
      })}
      <small>
        Replacement uses new defaults and removes incompatible automation links. Undo or reopen the previous
        version to recover the original state.
      </small>
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
    </section>
  )
}

export function ReviewProcessors({ u, children }: Props & { children: ReactNode }) {
  const [ok, confirm] = useState(false)
  const missing = processorIssues(u.song).filter((v) => v.status !== 'upgrade' && v.active)
  if (ok || !missing.length) return children
  return (
    <Dialog u={u} title="Review unavailable processors">
      <p>
        These processors cannot run in this build. Affected instruments will be silent and effects bypassed in
        this render.
      </p>
      <ul>
        {missing.map((item) => (
          <li key={item.key}>
            {item.name} · {description(item)}
          </li>
        ))}
      </ul>
      <Btn title="Review processors" onClick={() => u.open('plugin')}>
        Review processors
      </Btn>
      <Btn title="Continue with bypasses" onClick={() => confirm(true)}>
        Continue with bypasses
      </Btn>
    </Dialog>
  )
}
