import { useEffect, useRef, useState } from 'react'
import { Circle, Play, Square } from 'lucide-react'
import { cleanName } from '../domain'
import { choiceId, inputOptions } from '../inputs'
import { decode, mixdown } from '../media'
import { RATE } from '../model'
import { download } from '../session'
import { preference, remember } from '../preferences'
import { Btn, Field, type Props } from '../ui/common'
import {
  approve,
  availableTake,
  guideSong,
  importTake,
  printChoice,
  rateTake,
  resolveTake,
  takeSong,
} from './edit'
import { beforeZero, Prompt } from './Prompt'
import { dialogueRequest } from './record'
import type { AdrLine, AdrTake } from './state'
import { labelAt } from './table'

export function LinePanel({
  u,
  line,
  edit,
  lock,
  setPreparing,
}: Props & { line: AdrLine; edit: () => void; lock: boolean; setPreparing: (value: boolean) => void }) {
  const sheet = u.song.adr!
  const [seconds, setSeconds] = useState(() =>
    preference<number>('adrPreRoll', 3, (n) => [0, 1, 2, 3, 4, 5, 10].includes(n)),
  )
  const [channel, setChannel] = useState('pair')
  const [stamp, setStamp] = useState(false)
  const [playing, setPlaying] = useState('')
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const slate = useRef<{ until: number } | undefined>(undefined)
  const request = useRef<AbortController | undefined>(undefined)
  const preRoll = seconds * RATE
  const capture = u.capture
  const recording = capture.dialogueLine === line.id
  const active = u.pairOwner === 'adr' || !!request.current
  const busy = active || u.timingLocked || !!u.job
  const disabled = busy || lock
  const selected = availableTake(u.song, line)
  const routes = inputOptions(capture.stream ? capture.channels : capture.requestedChannels)
  const route = routes.find((r) => choiceId(r.choice) === channel) ?? routes[0]
  function stop() {
    request.current?.abort()
    u.endAudition('adr')
    if (capture.dialogueLine === line.id && !capture.finishing) u.stop()
  }
  useEffect(
    () => () => {
      request.current?.abort()
      u.endAudition('adr')
      if (capture.dialogueLine === line.id && !capture.finishing) u.stop()
    },
    [u, capture, line.id],
  )
  async function play(take?: AdrTake) {
    if (request.current || busy) return
    const controller = new AbortController()
    request.current = controller
    setPreparing(true)
    setPlaying(take?.id ?? 'guide')
    setError('')
    try {
      const plan = take ? takeSong(u.song, line, take) : guideSong(u.song, line)
      if (u.playing) u.stop()
      await u.transport.resume()
      if (!take) await beforeZero(controller.signal, slate, line.start, preRoll)
      if (controller.signal.aborted || u.panel !== 'adr') return
      await u.auditionPair(
        plan,
        plan,
        'a',
        0,
        { start: Math.max(0, line.start - (take ? 0 : preRoll)), end: line.end },
        'adr',
      )
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      if (request.current === controller) request.current = undefined
      setPreparing(false)
    }
  }
  async function record() {
    setError('')
    if (disabled || capture.dialogueLine) return
    try {
      const pending = dialogueRequest(
        u.song,
        line.id,
        preRoll,
        (signal, start) => beforeZero(signal, slate, start, preRoll),
        capture.busId,
        route.choice,
      )
      await capture.beginDialogue(pending)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function upload(f: File) {
    const before = u.project.head
    setError('')
    void u.work('Read dialogue take', async (job) => {
      try {
        const media = await decode(f, f.name, job)
        if (u.panel !== 'adr' || u.project.head !== before)
          throw Error('The arrangement changed. Import the take again.')
        job.signal?.throwIfAborted()
        let error = ''
        u.edit(
          'Import dialogue take',
          (song) => {
            try {
              importTake(song, line.id, media.asset, stamp)
            } catch (e) {
              error = (e as Error).message
              throw e
            }
          },
          [media],
        )
        if (before === u.project.head) setError(error || 'The take could not be added.')
      } catch (e) {
        setError((e as Error).message)
      }
    })
  }
  function print() {
    setError('')
    void u.work('Print approved dialogue', async (job) => {
      try {
        const { plan, options } = printChoice(u.song, line)
        const file = await mixdown(plan, u.sources, options, job)
        job.signal?.throwIfAborted()
        download(file, cleanName(line.code + ' · ' + line.character) + '.wav')
      } catch (e) {
        setError((e as Error).message)
      }
    })
  }
  const recordTitle = capture.busId ? 'Record internal take' : 'Record microphone take'
  return (
    <section className="adr-stack" aria-label="Dialogue line">
      <div className="adr-between">
        <h3>
          {line.code} · {line.character}
        </h3>
        <span className="mono">
          {labelAt(line.start, sheet)} – {labelAt(line.end, sheet)}
        </span>
        <Btn title="Edit line" disabled={disabled} onClick={edit}>
          Edit line
        </Btn>
      </div>
      <div className="adr-stage">
        <Prompt
          u={u}
          clock={sheet}
          idle={line.start}
          line={line}
          running={recording || active}
          recording={recording}
          roll={preRoll}
          slate={slate}
        />
        <div className="adr-script">
          <small>
            {line.actor || line.character} · {((line.end - line.start) / RATE).toFixed(2)} s
          </small>
          <p>{line.text || 'No script text'}</p>
        </div>
      </div>
      <div className="adr-row">
        {active || recording ? (
          <Btn
            title={recording ? 'Stop recording' : 'Stop rehearsal'}
            className="adr-stop"
            disabled={capture.finishing}
            onClick={stop}
          >
            <Square />
            {recording ? 'Stop recording' : 'Stop rehearsal'}
          </Btn>
        ) : (
          <>
            <Btn title="Rehearse" disabled={busy} className="primary" onClick={() => void play()}>
              <Play /> Rehearse
            </Btn>
            <Btn title={recordTitle} disabled={disabled} className="adr-rec" onClick={() => void record()}>
              <Circle />
              {recordTitle}
            </Btn>
          </>
        )}
        <Btn title="Go to in" disabled={busy} onClick={() => u.seekVisible(line.start)}>
          Go to in
        </Btn>
        <label className="adr-check">
          Countdown
          <select
            aria-label="Countdown"
            disabled={busy}
            value={seconds}
            onChange={(e) => {
              setSeconds(+e.target.value)
              remember('adrPreRoll', +e.target.value)
            }}
          >
            {[0, 1, 2, 3, 4, 5, 10].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' s' : 'Off'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="adr-inputs">
        <Field label="Line input">
          <select
            aria-label="Line input"
            value={capture.busId ?? ''}
            disabled={busy || !!capture.armed.size || capture.permissionPending}
            onChange={(e) => capture.chooseBus(e.target.value)}
          >
            <option value="">Microphone · selected device</option>
            <optgroup label="Internal · post-fader">
              {[...u.song.tracks, u.song.master].map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          </select>
        </Field>
        {!capture.busId && (
          <Field label="Input channels">
            <select
              aria-label="Input channels"
              value={choiceId(route.choice)}
              disabled={busy}
              onChange={(e) => setChannel(e.target.value)}
            >
              {routes.map((r) => (
                <option key={choiceId(r.choice)} value={choiceId(r.choice)}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Btn title="Recording input" disabled={busy} onClick={() => u.open('input')}>
          Recording input
        </Btn>
      </div>
      <small>
        {capture.armed.size
          ? 'This take uses a dedicated track. Disarm other inputs to change the source. '
          : ''}
        Visual countdown only.{' '}
        {capture.busId ? 'Records the selected channel.' : 'Use headphones to prevent guide bleed.'} New takes
        stay muted until approval.
      </small>
      {error && <p role="alert">{error}</p>}
      {recording && (
        <div role="status" className="adr-note">
          {capture.finishing
            ? 'Saving dialogue…'
            : capture.starting
              ? 'Preparing input…'
              : 'Recording with automatic stop'}
          {capture.recoveryLimited ? ' · Storage warning' : ''}
        </div>
      )}
      {active && (
        <small role="status">
          {playing === 'guide'
            ? 'Rehearsing with the guide'
            : 'Listening to take ' + (1 + line.takes.findIndex((t) => t.id === playing))}
        </small>
      )}
      <div className="adr-between">
        <h3>Takes · {line.takes.length}</h3>
        <div className="adr-row">
          <input
            hidden
            type="file"
            aria-label="Dialogue audio file"
            ref={file}
            accept="audio/*,.wav,.bwf,.aiff,.flac"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) upload(f)
            }}
          />
          <label className="adr-check">
            <input
              type="checkbox"
              checked={stamp}
              disabled={disabled}
              onChange={(e) => setStamp(e.target.checked)}
            />
            Use BWF stamp
          </label>
          <Btn title="Import take" disabled={disabled} onClick={() => file.current?.click()}>
            Import take
          </Btn>
          <Btn title="Print approved BWF" disabled={!selected || busy} onClick={print}>
            Print approved BWF
          </Btn>
        </div>
      </div>
      {line.takes.length > 0 && (
        <div className="adr-takes">
          {line.takes.map((take, i) => {
            const entry = resolveTake(u.song, line, take)
            const approved = line.approved === take.id
            const chosen = approved && !!selected
            const blocked = !!entry && (entry.track.locked || !!entry.track.frozen)
            const action = chosen ? 'Revoke' : approved && !entry ? 'Clear approval' : 'Approve'
            const source = u.project.assets[take.assetId]
            return (
              <div key={take.id} className={'adr-take' + (chosen ? ' chosen' : '')}>
                <div className="adr-take-name">
                  <b>
                    Take {i + 1} {chosen ? ' · Approved' : approved ? ' · Review' : ''}
                  </b>
                  <small title={source?.name}>
                    {!entry
                      ? 'Moved or missing'
                      : source?.incomplete
                        ? 'Interrupted · check audio'
                        : blocked
                          ? 'Track locked'
                          : entry.clip.length < line.end - line.start - 1
                            ? 'Short take'
                            : source?.name}
                  </small>
                </div>
                <select
                  aria-label={'Rate take ' + (i + 1)}
                  disabled={disabled}
                  value={take.rating}
                  onChange={(e) => {
                    const n = +e.target.value
                    u.edit('Rate dialogue take', (s) => rateTake(s, line.id, take.id, n))
                  }}
                >
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <option value={n} key={n}>
                      {n ? n + ' / 5' : 'Unrated'}
                    </option>
                  ))}
                </select>
                <Btn
                  title={'Listen to take ' + (i + 1)}
                  disabled={busy || !entry}
                  onClick={() => void play(take)}
                >
                  Listen
                </Btn>
                <Btn
                  title={action + ' take ' + (i + 1)}
                  active={chosen}
                  disabled={disabled || blocked || (!entry && !approved)}
                  onClick={() =>
                    u.edit('Set dialogue approval', (s) =>
                      approve(s, line.id, chosen || !entry ? undefined : take.id),
                    )
                  }
                >
                  {action}
                </Btn>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
