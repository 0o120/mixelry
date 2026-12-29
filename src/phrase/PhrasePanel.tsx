import { useEffect, useMemo, useState } from 'react'
import { ListMusic, Music2, Play, RefreshCw, Square } from 'lucide-react'
import { clock } from '../domain'
import { RATE } from '../model'
import { Btn, Dialog, Field, type Props } from '../ui/common'
import { inputs, type Input } from './history'
import { performanceTake, preparePhrase, phrasePlans, type Draft, type Placement } from './prepare'
import './phrase.css'

const labels: Record<Input, string> = {
  device: 'MIDI device',
  typing: 'Typing keyboard',
  touch: 'On-screen keys and pads',
}

export function PhraseSettings({ u }: Props) {
  const history = u.midi.phrase
  return (
    <section className="stack phrase-settings">
      <label>
        <input
          type="checkbox"
          checked={history.enabled}
          onChange={(e) => history.configure('enabled', e.target.checked)}
        />{' '}
        Remember recent MIDI
      </label>
      <small>
        Up to five minutes or 32,768 events in this tab. Changing these inputs clears the history. The
        microphone is never used.
      </small>
      {inputs.map((source) => (
        <label key={source}>
          <input
            type="checkbox"
            checked={history.selected(source)}
            disabled={!history.enabled}
            onChange={(e) => history.configure(source, e.target.checked)}
          />{' '}
          {labels[source]}
          {source === 'device' ? (u.midi.inputConnected ? ' · connected' : ' · no connected input') : ''}
        </label>
      ))}
      <div className="flex">
        <Btn
          title="Clear MIDI history"
          onClick={() => {
            history.clear()
            u.alert('Recent MIDI events cleared.')
          }}
        >
          Clear MIDI history
        </Btn>
        {history.enabled && (
          <Btn title="Turn off and clear MIDI history" onClick={history.disable}>
            Turn off and clear
          </Btn>
        )}
      </div>
    </section>
  )
}

function Roll({ draft }: { draft: Draft }) {
  const rows = draft.parts.flatMap((p) => p.clip.notes)
  const lo = rows.reduce((p, n) => Math.min(p, n.pitch), 127)
  const hi = rows.reduce((p, n) => Math.max(p, n.pitch), 0)
  const span = Math.max(12, hi - lo)
  const width = 620 / draft.parts[0].clip.lengthTicks
  const stride = Math.max(1, Math.ceil(rows.length / 1400))
  return (
    <div className="phrase-roll">
      <div>
        <strong>
          {draft.notes.toLocaleString()} {draft.notes === 1 ? 'note' : 'notes'}
        </strong>
        <span>{draft.controls.toLocaleString()} control events</span>
        <span>{clock(draft.end - draft.start)}</span>
      </div>
      <svg viewBox="0 0 640 108" preserveAspectRatio="none" aria-hidden="true">
        {Array.from({ length: 17 }, (_, i) => (
          <path key={i} d={'M' + (10 + i * 38.75) + ' 0v108'} stroke={i % 4 ? '#242a31' : '#323a44'} />
        ))}
        {rows.map((n, i) =>
          i % stride ? null : (
            <rect
              key={n.id}
              x={10 + n.tick * width}
              y={48 - ((n.pitch - (hi + lo) / 2) / span) * 82}
              rx={1.4}
              width={Math.max(2, n.duration * width)}
              height={Math.min(7, Math.max(2, 75 / span))}
              fill="var(--accent)"
              stroke="#15181c"
              strokeWidth={0.65}
              opacity={0.45 + n.velocity / 240}
            />
          ),
        )}
        {draft.parts.map((p) =>
          p.clip.controllers.map((e, i) =>
            i % Math.max(1, Math.ceil(p.clip.controllers.length / 240)) ? null : (
              <rect key={i} x={10 + e.tick * width} y={99} width={2} height={6} fill="#7fc8eb" />
            ),
          ),
        )}
      </svg>
      <div>
        <span>{draft.playing ? 'Played on timeline' : 'Played while stopped'}</span>
        <span>{draft.sources.map((i) => labels[i]).join(' · ')}</span>
      </div>
    </div>
  )
}

export function PhrasePanel({ u }: Props) {
  return <Review key={u.midi.phrase.generation} u={u} />
}

function Review({ u }: Props) {
  const history = u.midi.phrase
  const [snapshot, setSnapshot] = useState(() => history.snapshot())
  const [bars, setBars] = useState(0)
  const [placement, setPlacement] = useState<Placement>('original')
  const [cursor, setCursor] = useState(() => u.cursor())
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState('')
  const take = useMemo(() => snapshot && performanceTake(snapshot), [snapshot])
  const result = useMemo(() => {
    if (!take) return
    try {
      const draft = preparePhrase(take, u.song, bars, placement, cursor)
      const missing = draft.parts.some((part) => part.missing)
      const plans = fresh || !missing ? phrasePlans(u.song, draft, fresh) : undefined
      return { draft, plans, missing }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [take, u.song, bars, placement, cursor, fresh])
  const { draft, plans, missing } = result ?? {}
  const audition = u.pairOwner === 'phrase'
  const blocked =
    u.booting ||
    u.capture.busy ||
    u.live.recording ||
    u.live.capturing ||
    u.midi.recording ||
    u.stretches.busy ||
    !!u.job ||
    u.scrub.active ||
    !!u.edgePreview ||
    (!audition && !!u.audition)
  const stop = () => u.endAudition('phrase')
  useEffect(() => () => u.endAudition('phrase'), [u])
  function reset() {
    stop()
    setError('')
  }
  function refresh() {
    reset()
    setCursor(u.cursor())
    setSnapshot(history.snapshot())
  }
  async function listen(mode: 'a' | 'b') {
    if (!draft || !plans || blocked) return
    if (audition && u.auditionMode === mode) return stop()
    setError('')
    try {
      await u.auditionPair(
        plans.solo,
        plans.mix,
        mode,
        0,
        { start: draft.start, end: Math.min(1e12, draft.end + Math.floor(RATE * 0.25)) },
        'phrase',
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function keep() {
    if (!draft || !plans || blocked || u.files.readOnly) return
    reset()
    if (!u.writable()) return
    const project = u.project
    if (u.playing) u.stop()
    if (u.project !== project) {
      setError('The project changed. Review the phrase again.')
      return
    }
    u.edit('Keep last phrase', (song) => {
      for (const [i, t] of plans.targets.entries()) {
        if (fresh) song.tracks.push(t)
        else {
          const owner = song.tracks.find((track) => track.id === t.id)
          if (!owner || owner.locked || owner.frozen || owner.kind !== 'instrument')
            throw Error('The instrument changed. Choose new tracks or refresh.')
          owner.clips.push(draft.parts[i].clip)
        }
      }
    })
    if (u.project.head === project.head) {
      setError('Could not add the phrase. The history remains available.')
      return
    }
    const clip = draft.parts[0].clip
    u.open()
    u.dock = 'piano'
    u.select(plans.targets[0].id, clip.id)
    u.selected = draft.parts.map((p) => p.clip.id)
    u.seekVisible(draft.start)
    u.alert(
      'Kept ' + draft.notes + ' MIDI ' + (draft.notes === 1 ? 'note' : 'notes') + '. Undo removes this edit.',
    )
  }
  const play = (mode: 'a' | 'b', name: string) => {
    const active = audition && u.auditionMode === mode
    return (
      <Btn
        title={active ? 'Stop phrase audition' : name}
        active={active}
        disabled={blocked || !plans}
        onClick={() => void listen(mode)}
      >
        {active ? <Square /> : <Play />}
        {active ? 'Stop' : mode === 'a' ? 'Audition' : 'With song'}
      </Btn>
    )
  }
  const footer = (
    <div className="phrase-footer">
      {draft && play('a', 'Audition phrase')}
      {draft && play('b', 'Audition phrase with song')}
      <Btn title="Refresh MIDI phrase" onClick={refresh} disabled={!history.available}>
        <RefreshCw />
        Refresh
      </Btn>
      {draft && (
        <Btn
          title="Insert MIDI phrase"
          className="primary"
          disabled={!plans || blocked || u.files.readOnly}
          onClick={keep}
        >
          <ListMusic />
          Insert MIDI phrase
        </Btn>
      )}
    </div>
  )
  return (
    <Dialog u={u} title="Keep last phrase" wide footer={footer}>
      <div className="phrase-body">
        {draft && <Roll draft={draft} />}
        {!take && (
          <div className="phrase-empty">
            <Music2 />
            <strong>
              {!history.participating
                ? 'MIDI history is off'
                : history.available
                  ? 'A phrase is available'
                  : 'No recent MIDI notes'}
            </strong>
            <p>
              {!history.participating
                ? 'Select the inputs you want to remember below.'
                : history.available
                  ? 'Refresh to review the latest performance.'
                  : 'Play an instrument with on-screen keys, the typing keyboard or a connected MIDI input. Return here before the next project or reload.'}
            </p>
          </div>
        )}
        {take && (
          <div className="phrase-fields">
            <Field label="Range">
              <select
                aria-label="Phrase range"
                value={bars}
                onChange={(e) => {
                  reset()
                  setBars(+e.target.value)
                }}
              >
                <option value="0">Last phrase</option>
                {[1, 2, 4, 8, 16, 32, 64].map((n) => (
                  <option value={n} key={n}>
                    Last {n} {n === 1 ? 'bar' : 'bars'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Placement">
              <select
                aria-label="Phrase placement"
                value={placement}
                onChange={(e) => {
                  reset()
                  setPlacement(e.target.value === 'cursor' ? 'cursor' : 'original')
                }}
              >
                <option value="original">{take.passage.playing ? 'As played' : 'Original playhead'}</option>
                <option value="cursor">Current playhead</option>
              </select>
            </Field>
            <Field label="Destination">
              <select
                aria-label="Phrase destination"
                value={fresh ? 'new' : 'original'}
                onChange={(e) => {
                  reset()
                  setFresh(e.target.value === 'new')
                }}
              >
                <option value="original">Original instruments</option>
                <option value="new">New instrument tracks</option>
              </select>
            </Field>
          </div>
        )}
        {draft && (
          <>
            <div className="phrase-summary">
              <strong>{draft.parts.map((p) => p.name).join(' · ')}</strong>
              <span>
                {clock(draft.start)} → {clock(draft.end)}
              </span>
            </div>
            {draft.wraps > 0 && (
              <p>Loop passes are laid out in order. Playback may extend beyond your existing loop.</p>
            )}
            {(draft.closed > 0 || draft.released > 0) && (
              <p>Held keys and sustain are released at the end of this preview.</p>
            )}
            {draft.truncated && (
              <p role="status">The oldest events expired. Check the beginning before inserting.</p>
            )}
            {missing && !fresh && (
              <p role="alert">
                An original instrument is missing, frozen or locked. Choose new instrument tracks.
              </p>
            )}
            {u.files.readOnly && <p role="status">{u.files.readOnlyReason}</p>}
            {blocked && (
              <p role="status">Finish the current recording or edit before reviewing the phrase.</p>
            )}
          </>
        )}
        {(error || result?.error) && <p role="alert">{error || result?.error}</p>}
        {take && (
          <p className="phrase-privacy">
            Refresh to include new input. Only Insert adds notes to the project. Your tempo stays unchanged.
          </p>
        )}
        <details open={!take || undefined}>
          <summary>
            MIDI history · {history.participating ? 'On · ' : 'Off'}
            {history.participating &&
              inputs
                .filter((s) => history.selected(s))
                .map((i) => labels[i])
                .join(', ')}
          </summary>
          <PhraseSettings u={u} />
        </details>
      </div>
    </Dialog>
  )
}
