import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Headphones, LockKeyhole, Pause, Play, Square } from 'lucide-react'
import { clamp, clock } from '../domain'
import { RATE } from '../model'
import { message } from '../studio'
import { Btn, Dialog, type Props } from '../ui/common'
import { Waveform } from '../ui/waveform'
import { rolesFor, type Role } from './model'
import {
  canReplace,
  defaultFolder,
  folderError,
  insertSources,
  previewPair,
  fileFor,
  stillCurrent,
  titles,
  type SourcePreview,
} from './project'

type Listen = 'original' | Role
const colors = {
  vocals: '#c0f376',
  accompaniment: '#edb190',
  drums: '#edb190',
  bass: '#92dacf',
  other: '#bda4fc',
}

export function SourceReview({ u, preview, back }: Props & { preview: SourcePreview; back: () => void }) {
  const { input, report } = preview
  const roles = rolesFor(preview.set)
  const rows: { mode: Listen; role?: Role; label: string; color: string }[] = [
    { mode: 'original', label: 'Original', color: '#abd0ff' },
    ...roles.map((role) => ({ mode: role, role, label: titles[role], color: colors[role] })),
  ]
  const { clip } = input
  // Keep the exact renderer identities for the lifetime of this review,
  // including when a background save seals the same project media.
  const [state] = useState(() => {
    try {
      return { pair: previewPair(preview, u.sources) }
    } catch (error) {
      return { error: message(error) }
    }
  })
  const [chosen, setChosen] = useState<Partial<Record<Role, boolean>>>({ vocals: true })
  const [replace, setReplace] = useState(false)
  const [folder, setFolder] = useState(() => defaultFolder(input.song, clip.name))
  const [mode, setMode] = useState<Listen>('vocals')
  const isolated = useRef<Role>('vocals')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const first = clip.start,
    end = clip.start + clip.length
  const [resume, setResume] = useState(() => (u.position >= first && u.position < end ? u.position : first))
  const [live, setLive] = useState(first)
  const generation = useRef(0)
  const playingRange = useRef({ start: first, end })
  const active = u.pairOwner === 'separation'
  const cursor = active ? live : resume
  const current = stillCurrent(u, input)
  const available = canReplace(input.song, clip.id)
  const selected = roles.filter((role) => chosen[role])
  const folderProblem = folderError(input.song, folder)
  const problem = !current
    ? 'The selection or project changed. Discard this preview and separate the current clip.'
    : u.files.readOnly
      ? u.files.readOnlyReason
      : folderProblem || (!selected.length ? 'Select a part to insert.' : '')
  const insertedBytes = new Map(
    selected.map((role) => {
      const file = fileFor(preview, role)
      return [file.asset.id, file.blob.size]
    }),
  )
  let bytes = 0
  for (const [key, size] of insertedBytes) if (!Object.hasOwn(input.project.assets, key)) bytes += size

  useLayoutEffect(
    () => () => {
      generation.current++
      u.endAudition('separation')
    },
    [u],
  )
  useLayoutEffect(() => {
    if (!active) return
    if (!current) {
      u.endAudition('separation')
      return
    }
    const timer = window.setInterval(() => {
      if (u.pairOwner === 'separation' && u.transport.playing) setLive(clamp(u.cursor(), first, end - 1))
    }, 65)
    return () => window.clearInterval(timer)
  }, [active, current, u, first, end])

  function stop(next = first) {
    generation.current++
    u.endAudition('separation')
    setResume(next)
    setBusy(false)
  }
  async function listen(next: Listen) {
    if (!state.pair || busy || !current) return
    setError('')
    if (active && next === mode) {
      stop(clamp(u.cursor(), first, end - 1))
      return
    }
    const serial = ++generation.current
    const { a, alternatives, additional } = state.pair
    if (next !== 'original' && next !== 'accompaniment') isolated.current = next
    const b = alternatives.get(isolated.current)!
    const mix = next === 'original' ? 'a' : next === 'accompaniment' ? 'difference' : 'b'
    if (!active) {
      playingRange.current = { start: cursor, end }
      setLive(cursor)
      setResume(first)
    }
    setMode(next)
    setBusy(true)
    try {
      await u.auditionPair(a, b, mix, 0, playingRange.current, 'separation', additional)
    } catch (error) {
      if (serial === generation.current) {
        setResume(cursor)
        setError(message(error))
      }
    } finally {
      if (serial === generation.current) setBusy(false)
    }
  }
  function insert() {
    if (problem || busy) return
    stop()
    try {
      if (insertSources(u, preview, { roles: selected, folder, replace: available && replace })) u.open()
      else setError('Could not insert these parts. Check the session and retry.')
    } catch (error) {
      setError(message(error))
    }
  }
  const cannotPlay = !current || !!state.error || busy
  return (
    <Dialog
      title="Separate source"
      u={u}
      wide
      footer={
        <div className="separation-footer">
          <Btn
            title="Discard preview"
            onClick={() => {
              stop()
              back()
            }}
          >
            <ArrowLeft />
            Discard preview
          </Btn>
          <small>{(bytes / 1024 ** 2).toFixed(1)} MiB of new audio</small>
          <Btn
            title="Insert selected parts"
            className="primary"
            disabled={!!problem || busy}
            onClick={insert}
          >
            <Check />
            Insert selected parts
          </Btn>
        </div>
      }
    >
      <div className="source-review">
        <div className="source-review-title">
          <div>
            <h3>Preview &amp; choose</h3>
            <small>
              {clip.name} · {clock(first)} – {clock(end)}
            </small>
          </div>
          <small role="status">
            {report.provider === 'webgpu' ? 'WebGPU' : 'CPU'} · {(report.elapsedMs / 1000).toFixed(1)} s
            {report.fallback ? ' · ' + report.fallback : ''}
          </small>
        </div>
        <div className="source-monitor">
          <div className="source-toolbar">
            <Btn
              title={active ? 'Pause preview' : 'Play preview'}
              disabled={cannotPlay}
              onClick={() => void listen(mode)}
            >
              {active ? <Pause /> : <Play />}
            </Btn>
            <Btn title="Stop preview" onClick={() => stop()}>
              <Square />
            </Btn>
            <input
              type="range"
              min={first}
              max={end - 1}
              step="1"
              value={cursor}
              aria-label="Preview position"
              aria-valuetext={clock(cursor)}
              onChange={(event) => stop(+event.currentTarget.value)}
              disabled={busy || !current}
            />
            <span className="mono">{clock(cursor)}</span>
          </div>
          <div className="source-audition-row source-heading">
            <small>Listen</small>
            <small>Clip waveform</small>
            <small>Insert</small>
          </div>
          {rows.map((row) => {
            const role = row.role
            const file = role ? fileFor(preview, role) : input.original
            const listening = mode === row.mode
            return (
              <div key={row.mode} className={'source-audition-row' + (listening ? ' monitored' : '')}>
                <Btn
                  title={'Listen to ' + row.label.toLowerCase()}
                  active={listening}
                  disabled={cannotPlay}
                  data-dialog-focus={row.mode === 'vocals' ? '' : undefined}
                  onClick={() => void listen(row.mode)}
                >
                  {listening && active ? <Headphones /> : <Play />}
                  {row.label}
                </Btn>
                <div className="source-trace">
                  <Waveform
                    c={clip}
                    pcm={file.pcm}
                    map={u.map}
                    offset={0}
                    pps={(RATE * 300) / clip.length}
                    w={300}
                    h={40}
                    tint={row.color}
                  />
                  <i style={{ left: ((cursor - first) / clip.length) * 100 + '%' }} />
                </div>
                {role ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={!!chosen[role]}
                      aria-label={'Insert ' + row.label.toLowerCase()}
                      onChange={(e) => setChosen({ ...chosen, [role]: e.target.checked })}
                    />
                  </label>
                ) : (
                  <LockKeyhole aria-label="Original retained" />
                )}
              </div>
            )
          })}
        </div>
        <small>
          Switch parts while playing to stay in sync. Seeking pauses the preview. Clip edits are included.
          {state.pair ? ' Dry monitor at −' + Math.abs(state.pair.trim) + ' dB.' : ''} Track and master
          processing are bypassed.
        </small>
        <div className="source-insert">
          <label>
            Group name
            <input
              aria-label="Group name"
              value={folder}
              maxLength={80}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
          {available && (
            <label>
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              Mute original clip and play selected parts
            </label>
          )}
          <small>
            {available && replace
              ? 'Only the original clip will be muted. Undo restores it and removes the new tracks.'
              : 'The original stays unchanged. Selected tracks start muted inside a new folder. Undo removes them together.'}
          </small>
        </div>
        {(problem || error || state.error) && (
          <div role="alert" className="hot">
            {problem || error || state.error}
          </div>
        )}
      </div>
    </Dialog>
  )
}
