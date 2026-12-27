import { useEffect, useMemo, useRef } from 'react'
import { lane } from '../domain'
import type { Target } from '../automation'
import { Envelope } from '../engine/math'
import type { Clip, Lane, Modulation, Track } from '../model'
import type { WriteMode } from '../write'
import { Btn, Num, type Props } from './common'

function Readout({
  u,
  target,
  env,
  origin,
  trackId,
}: Props & { target: Target; env?: Lane; origin: number; trackId?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const base = useMemo(
    () => new Envelope(env?.points.length ? env.points : [{ frame: 0, value: target.value, curve: 0 }]),
    [env, target.value],
  )
  const lfo = useMemo(
    () =>
      env?.lfo
        ? new Envelope(
            env.points.length ? env.points : [{ frame: 0, value: target.value, curve: 0 }],
            env.lfo,
            u.map,
            origin,
          )
        : undefined,
    [env, target.value, u.map, origin],
  )
  useEffect(() => {
    const el = ref.current!
    const show = (value: number) =>
      Number(Math.min(target.max, Math.max(target.min, value)).toFixed(3)) + ' ' + target.unit
    function display() {
      const f = Math.max(0, u.cursor() - origin)
      const sample = trackId ? u.levels.current['mod:' + trackId + ':' + target.param] : undefined
      const live = u.transport.playing && sample && Number.isFinite(sample[0])
      const text = env?.disabled
        ? 'Off · ' + show(target.value)
        : 'Base ' +
          show(base.at(f)) +
          (lfo ? ' · LFO ' + show(lfo.at(f)) : '') +
          (live ? ' · Actual ' + show(sample[0]) : '')
      if (el.textContent !== text) el.textContent = text
    }
    display()
    const timer = window.setInterval(display, 85)
    return () => window.clearInterval(timer)
  }, [u, env, origin, trackId, target.param, target.max, target.min, target.unit, target.value, base, lfo])
  return (
    <span
      ref={ref}
      className="lane-readout"
      title="Base envelope, LFO and the last measured modulated value during playback"
    />
  )
}

export function WriteTools({ u, t, target, clip }: Props & { t: Track; target: Target; clip?: Clip }) {
  const writer = u.writer
  const pointer = useRef<number | undefined>(undefined)
  const cancelled = useRef(false)
  function cancelWrite() {
    cancelled.current = true
    pointer.current = undefined
    writer.cancel()
  }
  const env = (clip ? clip.automation : t.automation)?.find(
    (l) => l.param === (clip ? 'gainDb' : target.param),
  )
  const mode =
    writer.armed?.trackId === t.id &&
    writer.armed?.target.param === target.param &&
    writer.armed.clipId === clip?.id
      ? writer.armed.mode
      : env?.disabled
        ? 'off'
        : 'read'
  const trim = mode === 'trim'
  const min = trim ? -(target.max - target.min) / 2 : target.min,
    max = trim ? -min : target.max
  const value = writer.value
  const mod = env?.mod
  const sourceTracks = u.song.tracks.filter((o) => o.kind === 'instrument')
  const allowed = u.song.tracks.filter((o) => o.id !== t.id)
  const first = allowed[0]
  const canFollow = first && !target.param.startsWith('instrument:')
  function map(change: Partial<Modulation>) {
    u.trackEdit(t.id, 'Set modulation', (d) => {
      const l = lane(d, target.param)
      l.mod = {
        source: 'cc',
        trackId: sourceTracks[0]?.id ?? t.id,
        depth: (target.max - target.min) * 0.1,
        ...l.mod,
        ...change,
      }
    })
  }
  useEffect(
    () => () => {
      if (writer.armed?.trackId !== t.id || writer.armed.target.param !== target.param) return
      // A strip fader or pan control continues the same armed lane in the
      // mixer. Other editors keep the original disarm-on-close behavior.
      if (u.dock === 'mixer' && !writer.armed.clipId && (target.param === 'gainDb' || target.param === 'pan'))
        return
      writer.disarm()
    },
    [u, writer, t.id, target.param, clip?.id],
  )
  return (
    <div className="piano-tools automation-write">
      <select
        aria-label="Automation mode"
        disabled={!!t.locked || !!u.audition || u.capture.busy || u.midi.recording}
        value={mode}
        onChange={(e) => {
          const action = e.target.value as WriteMode
          writer.disarm()
          const off = action === 'off'
          if (off !== !!env?.disabled)
            u.trackEdit(t.id, off ? 'Suspend automation' : 'Enable automation', (d) => {
              if (clip) {
                const c = d.clips.find((c) => c.id === clip.id)
                if (!c) throw Error('Select a clip first.')
                const list = (c.automation ??= [])
                let l = list.find((l) => l.param === 'gainDb')
                if (!l) {
                  l = { param: 'gainDb', points: [] }
                  list.push(l)
                }
                l.disabled = off
              } else lane(d, target.param).disabled = off
            })
          writer.arm(t.id, target, action, clip?.id)
        }}
      >
        <option value="off">Off</option>
        <option value="read">Read</option>
        <option value="touch">Touch</option>
        <option value="latch">Latch</option>
        <option value="write">Write</option>
        <option value="trim">Trim</option>
      </select>
      <Readout u={u} trackId={clip ? undefined : t.id} target={target} env={env} origin={clip?.start ?? 0} />
      {mode !== 'read' && mode !== 'off' ? (
        <>
          <label className={writer.active ? 'hot' : ''}>
            {trim ? 'Offset' : target.name}
            <input
              aria-label="Write value"
              data-write=""
              type="range"
              min={min}
              max={max}
              step={target.step}
              value={value}
              onChange={(e) => {
                // A native range can emit a final rollback input after Escape.
                // Keep that event out of the next automation gesture.
                if (!cancelled.current) writer.move(+e.target.value)
              }}
              onPointerDown={(e) => {
                if (e.button !== 0 || pointer.current !== undefined) return
                cancelled.current = false
                pointer.current = e.pointerId
                e.currentTarget.setPointerCapture(e.pointerId)
                writer.begin()
              }}
              onPointerUp={(e) => {
                if (e.pointerId !== pointer.current) return
                pointer.current = undefined
                if (!cancelled.current) writer.release()
              }}
              onPointerCancel={(e) => {
                if (e.pointerId === pointer.current) cancelWrite()
              }}
              onLostPointerCapture={(e) => {
                if (e.pointerId === pointer.current) cancelWrite()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  cancelWrite()
                } else if (
                  [
                    'Home',
                    'End',
                    'PageUp',
                    'PageDown',
                    'ArrowLeft',
                    'ArrowRight',
                    'ArrowUp',
                    'ArrowDown',
                  ].includes(e.key)
                ) {
                  cancelled.current = false
                }
              }}
              onKeyUp={(e) => {
                if (e.key !== 'Escape' && !cancelled.current && pointer.current === undefined)
                  writer.release()
              }}
              onBlur={() => {
                if (pointer.current !== undefined) cancelWrite()
                else if (!cancelled.current) writer.release()
              }}
            />
            {Number(value.toFixed(4))} {target.unit}
          </label>
          {u.range && (
            <label>
              <input
                type="checkbox"
                aria-label="Write only inside time selection"
                checked={writer.restrict}
                disabled={writer.active || writer.waiting}
                onChange={(e) => {
                  writer.restrict = e.target.checked
                  u.notify()
                }}
              />
              In selection
            </label>
          )}
          {trim && !clip && t.group && (
            <label>
              <input
                type="checkbox"
                aria-label="Trim entire edit group"
                checked={writer.groupTrim}
                disabled={writer.active}
                onChange={(e) => {
                  writer.groupTrim = e.target.checked
                  u.notify()
                }}
              />
              Group · {t.group}
            </label>
          )}
          <Btn title="Finish writing" onClick={() => writer.disarm()}>
            Finish
          </Btn>
          <Btn
            title="Cancel writing"
            onClick={() => {
              writer.cancel()
              writer.disarm()
            }}
          >
            Cancel
          </Btn>
          <small>
            {writer.waiting
              ? 'Waiting for the selected interval.'
              : !u.playing
                ? mode === 'write'
                  ? 'Press Play to start writing.'
                  : clip
                    ? 'Press Play, then move this slider.'
                    : 'Press Play, then move this slider or the matching channel control.'
                : mode === 'touch' || mode === 'trim'
                  ? 'Release to return to the existing curve.'
                  : 'Writes until Finish, Stop or a loop wrap.'}
          </small>
        </>
      ) : (
        <>
          {!clip && !target.param.startsWith('macro:') && (
            <select
              aria-label="Modulation source"
              value={mod?.source ?? ''}
              onChange={(e) => {
                const source = e.target.value as Modulation['source']
                if (!source) {
                  u.trackEdit(t.id, 'Remove modulation', (d) => {
                    delete lane(d, target.param).mod
                  })
                  return
                }
                map({ source, trackId: source === 'follower' ? first.id : sourceTracks[0].id, cc: 1 })
              }}
            >
              <option value="">No modulation</option>
              {canFollow && <option value="follower">Envelope follower</option>}
              {!!sourceTracks.length && (
                <>
                  <option value="cc">MIDI CC</option>
                  <option value="notes">Note envelope</option>
                </>
              )}
            </select>
          )}
          {mod && (
            <>
              <select
                aria-label="Modulation input"
                value={mod.trackId}
                onChange={(e) => map({ trackId: e.target.value })}
              >
                {(mod.source === 'follower' ? allowed : sourceTracks).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <label>
                Depth{' '}
                <Num
                  label="Modulation depth"
                  value={mod.depth}
                  min={target.min - target.max}
                  max={target.max - target.min}
                  step={target.step}
                  onSet={(depth) => map({ depth })}
                />
              </label>
              {mod.source === 'cc' && (
                <label>
                  CC{' '}
                  <Num label="CC number" min={0} max={127} value={mod.cc ?? 1} onSet={(cc) => map({ cc })} />
                </label>
              )}
              {mod.source !== 'follower' && (
                <label>
                  Ch{' '}
                  <select
                    aria-label="Modulation MIDI channel"
                    value={mod.channel ?? -1}
                    onChange={(e) => map({ channel: +e.target.value === -1 ? undefined : +e.target.value })}
                  >
                    <option value={-1}>All</option>
                    {Array.from({ length: 16 }, (_, i) => (
                      <option key={i} value={i}>
                        {i + 1}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Attack{' '}
                <Num
                  label="Modulation attack"
                  value={mod.attack ?? 0.003}
                  min={0}
                  max={10}
                  step={0.001}
                  onSet={(attack) => map({ attack })}
                />
                s
              </label>
              <label>
                Release{' '}
                <Num
                  label="Modulation release"
                  value={mod.release ?? 0.08}
                  min={0}
                  max={10}
                  step={0.001}
                  onSet={(release) => map({ release })}
                />
                s
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!mod.bipolar}
                  onChange={(e) => map({ bipolar: e.target.checked })}
                />{' '}
                Bipolar
              </label>
            </>
          )}
          {env?.disabled && <small>Automation is off.</small>}
        </>
      )}
    </div>
  )
}
