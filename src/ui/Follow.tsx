import { useEffect, useState } from 'react'
import { CornerDownRight, Trash2 } from 'lucide-react'
import { bbt } from '../domain'
import { launchable, type FollowDecision } from '../scenes'
import type { Cell, FollowAction, LiveSet, Scene } from '../model'
import { Btn, Num, type Props } from './common'

const value = (action: FollowAction) => (action.kind === 'scene' ? 'to:' + action.sceneId : action.kind)
export function PendingCapture({ u }: Props) {
  const [confirm, ask] = useState(false)
  return (
    <div className="follow-pending capture-retry">
      <span role="alert">
        Capture is held in memory. Restore deleted tracks with Undo, show hidden tracks and unlock the
        destinations. Then retry before closing this tab.
      </span>
      {confirm ? (
        <>
          <strong>Discard this unsaved performance?</strong>
          <Btn title="Discard unsaved capture" className="danger" onClick={() => u.live.discardPending()}>
            Discard unsaved capture
          </Btn>
          <Btn title="Keep capture" onClick={() => ask(false)}>
            Keep capture
          </Btn>
        </>
      ) : (
        <Btn title="Discard capture" onClick={() => ask(true)}>
          Discard capture
        </Btn>
      )}
    </div>
  )
}
function parse(raw: string): FollowAction {
  if (raw === 'next' || raw === 'stop') return { kind: raw }
  return { kind: 'scene', sceneId: raw.slice(3) }
}
function Choices({
  set,
  track,
  action,
  label,
  weight,
  change,
}: {
  set: LiveSet
  track: string
  action: FollowAction
  label: string
  weight?: number
  change: (v: FollowAction) => void
}) {
  const missing = action.kind === 'scene' && !set.scenes.some((sc) => sc.id === action.sceneId)
  return (
    <label className="follow-choice">
      {label}
      {weight === undefined ? '' : ' · ' + weight + '%'}
      <select aria-label={label} value={value(action)} onChange={(e) => change(parse(e.target.value))}>
        {weight !== undefined && (
          <>
            <option value="next">Next scene</option>
            <option value="stop">Stop</option>
          </>
        )}
        {missing && <option value={value(action)}>Missing target · stop</option>}
        {set.scenes.map((sc) => (
          <option key={sc.id} value={'to:' + sc.id}>
            {sc.name}
            {sc.cells.some((v) => v.trackId === track) ? '' : ' · empty'}
          </option>
        ))}
      </select>
    </label>
  )
}
export function FollowEditor({ u, set, scene, cell }: Props & { set: LiveSet; scene: Scene; cell: Cell }) {
  const launch = u.live
  const change = (fn: (c: Cell) => void) =>
    launch.edit('Edit follow action', (_set, _scene, c) => {
      if (c) fn(c)
    })
  const rule = cell.followRule
  const mode = rule?.b
    ? 'weighted'
    : rule?.a.kind === 'scene'
      ? 'target'
      : (rule?.a.kind ?? cell.follow ?? '')
  const first =
    set.scenes.find((sc) => sc.id !== scene.id && sc.cells.some((c) => c.trackId === cell.trackId)) ??
    set.scenes.find((sc) => sc.id !== scene.id) ??
    scene
  const available = scene.cells.filter((v) => launchable(u.song, v.trackId))
  const targetAbsent = (action?: FollowAction) =>
    action?.kind === 'scene' &&
    !set.scenes.find((v) => v.id === action.sceneId)?.cells.some((c) => c.trackId === cell.trackId)
  const unavailable = targetAbsent(rule?.a) || targetAbsent(rule?.b)
  const repeating = cell.loop && cell.mode !== 'once'
  return (
    <section className="follow-editor" aria-label="Cell follow actions">
      <div className="flex wrap">
        <select
          aria-label="Follow action"
          value={mode}
          onChange={(e) => {
            const kind = e.target.value
            change((c) => {
              delete c.follow
              delete c.followRule
              if (kind === 'next' || kind === 'stop') c.follow = kind
              if (kind === 'target') c.followRule = { a: { kind: 'scene', sceneId: first.id }, weight: 100 }
              if (kind === 'weighted')
                c.followRule = {
                  a: rule?.a ?? { kind: 'scene', sceneId: first.id },
                  b: { kind: 'stop' },
                  weight: 50,
                }
            })
          }}
        >
          <option value="">No follow</option>
          <option value="next">Next scene</option>
          <option value="stop">Stop</option>
          <option value="target">Go to scene</option>
          <option value="weighted">Weighted choice</option>
        </select>
        {!!mode && repeating && (
          <label>
            After{' '}
            <Num
              label="Cell cycles"
              value={cell.cycles}
              min={1}
              max={128}
              onSet={(n) =>
                change((c) => {
                  c.cycles = n
                })
              }
            />{' '}
            cycles
          </label>
        )}
      </div>
      {rule && (mode === 'target' || mode === 'weighted') && (
        <>
          <Choices
            set={set}
            track={cell.trackId}
            label={rule.b ? 'Action A' : 'Target scene'}
            action={rule.a}
            weight={rule.b ? rule.weight : undefined}
            change={(a) =>
              change((c) => {
                c.followRule!.a = a
              })
            }
          />
          {rule.b && (
            <>
              <label>
                Chance of A{' '}
                <Num
                  label="Chance of A"
                  value={rule.weight}
                  min={0}
                  max={100}
                  onSet={(weight) =>
                    change((c) => {
                      c.followRule!.weight = weight
                    })
                  }
                />
                %
              </label>
              <Choices
                set={set}
                track={cell.trackId}
                label="Action B"
                action={rule.b}
                weight={100 - rule.weight}
                change={(b) =>
                  change((c) => {
                    c.followRule!.b = b
                  })
                }
              />
            </>
          )}
          {unavailable && (
            <small role="alert" className="hot">
              An empty or missing target stops this track.
            </small>
          )}
        </>
      )}
      {!!mode && (
        <>
          <small>
            {repeating ? 'At the end of the selected cycles.' : 'After this one pass.'} Each track follows its
            own slot. Aligned launches share the same draw.
          </small>
          {available.length > 1 && (
            <Btn
              title="Copy follow to scene"
              onClick={() =>
                launch.edit('Set scene follow', (_, sc) => {
                  for (const other of sc.cells)
                    if (other.id !== cell.id && launchable(u.song, other.trackId)) {
                      delete other.follow
                      delete other.followRule
                      if (cell.follow) other.follow = cell.follow
                      if (cell.followRule) other.followRule = structuredClone(cell.followRule)
                      other.cycles = cell.cycles
                    }
                })
              }
            >
              Copy follow to scene
            </Btn>
          )}
        </>
      )}
    </section>
  )
}
export function RemoveScene({ u, set, scene }: Props & { set: LiveSet; scene: Scene }) {
  const [confirm, ask] = useState(false)
  if (set.scenes.length < 2) return null
  const disabled = u.live.recording || scene.cells.some((v) => !launchable(u.song, v.trackId))
  function remove() {
    if (disabled) return
    u.live.edit('Remove scene', (current, row) => {
      if (current.scenes.length > 1) current.scenes = current.scenes.filter((sc) => sc.id !== row.id)
    })
  }
  return (
    <div className="flex wrap">
      {confirm ? (
        <>
          <Btn title="Remove this scene" className="danger" disabled={disabled} onClick={remove}>
            Remove this scene
          </Btn>
          <Btn title="Keep scene" onClick={() => ask(false)}>
            Keep scene
          </Btn>
        </>
      ) : (
        <Btn title="Remove scene" disabled={disabled} onClick={() => ask(true)}>
          <Trash2 />
          Remove scene
        </Btn>
      )}
      {disabled && <small>Check recording, hidden or locked tracks.</small>}
    </div>
  )
}
type FollowStatus = { track: string; next: FollowDecision; pass: number }
export function PendingFollow({ u }: Props) {
  const l = u.live
  const [pending, setPending] = useState<FollowStatus>()
  const [target, change] = useState('')
  const open = l.open
  useEffect(() => {
    function poll() {
      const frame = u.cursor()
      let earliest: FollowStatus | undefined
      for (const track of l.active.keys()) {
        const row = l.playingCell(track, frame)
        if (!row?.next) continue
        if (!earliest || track === l.chosenTrack || row.next.frame < earliest.next.frame)
          earliest = { track, next: row.next, pass: row.pass }
        if (track === l.chosenTrack) break
      }
      setPending((old) =>
        old?.track === earliest?.track && old?.next === earliest?.next && old?.pass === earliest?.pass
          ? old
          : earliest,
      )
    }
    poll()
    if (!open) return
    const timer = window.setInterval(poll, u.transport.diagnostics.pressure ? 125 : 50)
    return () => clearInterval(timer)
  }, [u, l, l.active, open, l.chosenTrack, u.song])
  if (!pending || !open) return null
  const { track, next, pass } = pending
  const set = u.song.liveSets?.find((s) => s.id === next.set)
  const name = u.song.tracks.find((t) => t.id === track)?.name
  const dest = set?.scenes.find((v) => v.id === next.scene)
  const label =
    next.reason === 'missing'
      ? 'Missing target · stop'
      : next.reason === 'empty'
        ? 'Empty cell · stop'
        : next.target
          ? dest?.name
          : 'Stop'
  const choice = set?.scenes.find((s) => s.id === target)
  const manual = l.queued?.cues.find((c) => c.trackId === track)
  const queuedName = manual?.cell
    ? set?.scenes.find((scene) => scene.cells.some((c) => c.id === manual.cell?.id))?.name
    : manual?.release
      ? 'Arrangement'
      : manual
        ? 'Stop'
        : undefined
  return (
    <div className="follow-pending">
      <CornerDownRight />
      <span role="status">
        {name} · Pass {pass} {next.branch ? ' · ' + next.branch.toUpperCase() : ''} → <strong>{label}</strong>{' '}
        · {bbt(next.frame, u.map, u.meter)} · {next.frame} fr
      </span>
      <span className="spacer" />
      {!l.queued ? (
        <>
          <select
            aria-label="Override follow destination"
            value={choice?.id ?? ''}
            onChange={(e) => change(e.target.value)}
          >
            <option value="">Stop at boundary</option>
            {set?.scenes
              .filter((sc) => sc.cells.some((c) => c.trackId === track))
              .map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
          </select>
          <Btn title="Override follow" onClick={() => void l.override(track, choice?.id)}>
            Override
          </Btn>
        </>
      ) : (
        <strong>
          Manual launch queued{queuedName ? ' · ' + queuedName : ''} · {l.queued.frame} fr
        </strong>
      )}
    </div>
  )
}
