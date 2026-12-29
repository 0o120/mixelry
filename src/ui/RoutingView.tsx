import { useMemo, useState } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react'
import { clamp, findTrack } from '../domain'
import { routing } from '../engine/graph'
import { addSend, connections, removeSend, submix, upstream, type Wire } from '../connections'
import type { Track } from '../model'
import { OutputBus } from './Mixer'
import { Btn, color, Meter, Slider, type Props } from './common'
import './routes.css'

type RoutingProps = Props & { query: string }
const match = (t: Track, q: string) =>
  [t.name, t.kind, t.group, t.folder].join(' ').toLowerCase().includes(q.toLowerCase().trim())
function Nodes({
  u,
  list,
  input,
  choose,
}: Props & { list: Wire[]; input: boolean; choose: (id: string) => void }) {
  const grouped = new Map<string, Wire[]>()
  for (const wire of list) {
    const key = input ? wire.from : wire.to
    const group = grouped.get(key) ?? []
    group.push(wire)
    grouped.set(key, group)
  }
  const height = Math.max(1, grouped.size) * 62
  return (
    <div className={'wire-nodes' + (input ? ' input' : ' output')} style={{ height }}>
      <svg aria-hidden="true" viewBox={'0 0 42 ' + height} preserveAspectRatio="none">
        {[...grouped.values()].map((members, i) => {
          const actual = members.some((m) => m.audio),
            mid = height / 2,
            node = i * 62 + 31
          const a = input ? node : mid,
            b = input ? mid : node
          return (
            <g key={i} stroke={actual ? '#8cd5c3' : '#efbd83'} fill="none" strokeWidth="1.5">
              <path
                d={'M0 ' + a + 'C21 ' + a + ' 21 ' + b + ' 42 ' + b}
                strokeDasharray={actual ? '' : '4 4'}
              />
              <path d={'M37 ' + (b - 4) + 'L41 ' + b + 'L37 ' + (b + 4)} />
            </g>
          )
        })}
      </svg>
      {!grouped.size && <small>{input ? 'No incoming routes' : 'No destinations'}</small>}
      {[...grouped].map(([id, links]) => {
        const t = findTrack(u.song, id)
        const name =
            t?.name ?? (id === '/cueB' ? u.song.cueB?.name || 'Cue B' : u.song.cue?.name || 'Cue mix'),
          caption = links.map((w) => w.text).join(' · ')
        return (
          <button
            key={id}
            className="wire-node"
            type="button"
            style={color(t?.color ?? '#e8b585')}
            title={name + ' · ' + caption}
            onClick={() => (t ? choose(id) : u.open('cue'))}
          >
            <strong>{name}</strong>
            <small>{caption}</small>
          </button>
        )
      })}
    </div>
  )
}

export function SignalFlow({ u, query, clearFilter }: RoutingProps & { clearFilter: () => void }) {
  const [focus, setFocus] = useState(u.trackId || 'master')
  const all = [...u.song.tracks, u.song.master]
  const options = all.filter((t) => match(t, query))
  const t = options.find((o) => o.id === focus) ?? options[0]
  const wires = useMemo(() => connections(u.song), [u.song])
  const graph = useMemo(() => routing(u.song), [u.song])
  if (!t) return <p>No matching channel. Clear the filter to see the routing graph.</p>
  const linksIn = wires.filter((v) => v.to === t.id),
    linksOut = wires.filter((v) => v.from === t.id)
  const state = graph.find((v) => v.track.id === t.id)
  const choose = (key: string) => {
    clearFilter()
    setFocus(key)
  }
  const count = t.effects.filter((e) => e.enabled).length
  return (
    <div className="stack">
      <div className="flex wrap">
        <label>
          Follow{' '}
          <select aria-label="Channel to trace" value={t.id} onChange={(e) => setFocus(e.target.value)}>
            {options.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        <Btn
          title="Inspect channel"
          onClick={() => {
            u.inspector = true
            u.select(t.id)
            u.open()
          }}
        >
          Inspect channel
        </Btn>
        <small>Solid · audio / dashed · control or cue</small>
      </div>
      <div className="route-flow">
        <div className="wire-grid">
          <Nodes u={u} list={linksIn} input={true} choose={choose} />
          <section style={color(t.color)} className="wire-focus">
            <small>
              {t.kind} ·{' '}
              {state?.audible ? (t.muted ? 'Muted' : 'In mix') : state?.trigger ? 'Key only' : 'Outside solo'}
            </small>
            <strong>{t.name}</strong>
            <Meter id={t.id} label={'Signal flow ' + t.name} />
            <span>
              {Number(t.gainDb.toFixed(2))} dB · {count} {count === 1 ? 'insert' : 'inserts'}
            </span>
            <OutputBus u={u} t={t} />
          </section>
          {t.id === 'master' ? (
            <div className="wire-device">
              <ArrowRight />
              <span>Device output</span>
            </div>
          ) : (
            <Nodes u={u} list={linksOut} input={false} choose={choose} />
          )}
        </div>
      </div>
      {t.id === 'master' && (
        <small>Listen through the current device. A separate cue can receive its own mix.</small>
      )}
    </div>
  )
}

export function SendMatrix({ u, query }: RoutingProps) {
  const [from, selectSource] = useState(u.trackId)
  const [to, selectTarget] = useState('')
  const [row, setRow] = useState(0),
    [column, setColumn] = useState(0)
  const wires = useMemo(() => connections(u.song), [u.song])
  const sources = u.song.tracks.filter((t) => match(t, query))
  const targets = u.song.tracks.filter((t) => t.kind === 'bus' || t.kind === 'return')
  const page = clamp(row, 0, Math.max(0, Math.ceil(sources.length / 24) - 1))
  const group = clamp(column, 0, Math.max(0, Math.ceil(targets.length / 8) - 1))
  const rows = sources.slice(page * 24, page * 24 + 24)
  const columns = targets.slice(group * 8, group * 8 + 8)
  const source = findTrack(u.song, from),
    dest = findTrack(u.song, to)
  const send = source?.sends.find((v) => v.to === to)
  const [error, setError] = useState('')
  const select = (t: Track, b: Track) => {
    selectSource(t.id)
    selectTarget(b.id)
    setError('')
    if (!t.sends.some((v) => v.to === b.id)) {
      const before = u.project.head
      u.edit('Start post-fader send', (s) => addSend(s, t.id, b.id))
      if (u.project.head === before) setError(u.toast?.text ?? 'Send could not be added.')
    }
  }
  if (!targets.length) return <p>Add a bus or return above to use the send matrix.</p>
  return (
    <div className="stack">
      <div className="flex wrap">
        <p>Choose + to add a post-fader send at −12 dB. A crossed cell would cause feedback.</p>
        {sources.length > 24 && (
          <>
            <Btn title="Previous send rows" disabled={!page} onClick={() => setRow(page - 1)}>
              <ChevronLeft />
            </Btn>
            <Btn
              title="Next send rows"
              disabled={page * 24 + 24 >= sources.length}
              onClick={() => setRow(page + 1)}
            >
              <ChevronRight />
            </Btn>
          </>
        )}
        {targets.length > 8 && (
          <>
            <Btn title="Previous send columns" disabled={!group} onClick={() => setColumn(group - 1)}>
              <ChevronLeft />
            </Btn>
            <Btn
              title="Next send columns"
              disabled={group * 8 + 8 >= targets.length}
              onClick={() => setColumn(group + 1)}
            >
              <ChevronRight />
            </Btn>
          </>
        )}
      </div>
      <div className="wire-table">
        <table aria-label="Send matrix">
          <thead>
            <tr>
              <th scope="col">Source ↓</th>
              {columns.map((t) => (
                <th key={t.id} scope="col" style={color(t.color)}>
                  {t.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const blocked = upstream(wires, t.id)
              return (
                <tr key={t.id}>
                  <th scope="row" style={color(t.color)}>
                    {t.name}
                  </th>
                  {columns.map((b) => {
                    const s = t.sends.find((v) => v.to === b.id)
                    const reason = blocked.has(b.id)
                      ? 'Feedback blocked'
                      : b.id === t.output && !s
                        ? 'Main output'
                        : ''
                    const text = s
                      ? (s.pre ? 'Pre ' : 'Post ') + Number(s.db.toFixed(1)) + ' dB'
                      : reason || '+'
                    return (
                      <td key={b.id}>
                        <button
                          type="button"
                          className={'wire-cell' + (s ? ' on' : '')}
                          disabled={!!reason || u.files.readOnly}
                          title={reason || t.name + ' to ' + b.name}
                          aria-label={t.name + ' to ' + b.name + ' · ' + text}
                          aria-pressed={from === t.id && to === b.id}
                          onClick={() => select(t, b)}
                        >
                          {s ? (
                            text
                          ) : (
                            <span aria-hidden="true">
                              {reason === 'Feedback blocked' ? '×' : reason ? 'Main' : '+'}
                            </span>
                          )}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {error && (
        <div className="hot" role="alert">
          {error}
        </div>
      )}
      {send && source && dest && (
        <div className="wire-edit" style={color(source.color)}>
          <strong>
            {source.name} → {dest.name}
          </strong>
          <Slider
            u={u}
            label="Send level"
            unit="dB"
            min={-60}
            max={12}
            value={send.db}
            change={(db, p) =>
              u.trackEdit(
                source.id,
                'Send level',
                (t) => {
                  t.sends.find((s) => s.to === to)!.db = db
                },
                p,
              )
            }
          />
          <Btn
            title="Pre-fader send"
            active={send.pre}
            onClick={() =>
              u.trackEdit(source.id, 'Send position', (t) => {
                t.sends.find((s) => s.to === to)!.pre = !send.pre
              })
            }
          >
            Pre-fader
          </Btn>
          <Btn
            title="Automate send"
            onClick={() => {
              u.select(from)
              u.automationParam = 'send:' + to + ':db'
              u.dock = 'automation'
              u.open()
            }}
          >
            Automate
          </Btn>
          <Btn
            title="Remove selected send"
            onClick={() => u.trackEdit(source.id, 'Remove send', (d) => removeSend(d, to))}
          >
            <Trash2 />
          </Btn>
        </div>
      )}
      {!sources.length && <p>No matching source.</p>}
    </div>
  )
}

export function Submix({ u, query }: RoutingProps) {
  const [selected, set] = useState<string[]>(u.track && u.track.kind !== 'master' ? [u.track.id] : [])
  const [name, rename] = useState('Submix')
  const [issue, warn] = useState('')
  const rows = u.song.tracks.filter((t) => match(t, query))
  const channels = u.song.tracks.filter((t) => selected.includes(t.id))
  const bus = channels.length ? findTrack(u.song, channels[0].output) : undefined
  const mismatch = channels.some((t) => t.output !== bus?.id)
  return (
    <div className="stack">
      <p>
        Insert a unity bus between the selected channels and their current output. Existing sends and
        sidechains stay in place.
      </p>
      <div className="flex wrap">
        <input
          aria-label="Submix name"
          value={name}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
        <Btn
          title="Select visible sources"
          onClick={() => set(rows.filter((t) => !t.locked).map((t) => t.id))}
        >
          Select visible sources
        </Btn>
        <Btn title="Clear selected sources" onClick={() => set([])}>
          Clear
        </Btn>
      </div>
      <div className="bus-sources">
        {rows.map((t) => (
          <label key={t.id}>
            <input
              type="checkbox"
              aria-label={'Group ' + t.name}
              disabled={t.locked}
              checked={selected.includes(t.id)}
              onChange={(e) =>
                set(e.target.checked ? [...selected, t.id] : selected.filter((k) => k !== t.id))
              }
            />
            <span>{t.name}</span>
            <small>→ {findTrack(u.song, t.output)?.name}</small>
          </label>
        ))}
      </div>
      <div className="between">
        <p>
          {mismatch
            ? 'Select channels with the same output.'
            : channels.length + ' channels · ' + (bus?.name ?? 'Choose sources')}
        </p>
        <Btn
          className="primary"
          title="Create submix"
          disabled={mismatch || !channels.length || !name.trim() || u.files.readOnly}
          onClick={() => {
            let key = ''
            u.edit('Group into submix', (s) => {
              key = submix(s, selected, name)
            })
            if (!key || !findTrack(u.song, key)) {
              warn(u.toast?.text ?? 'Could not add submix.')
              return
            }
            u.inspector = true
            u.select(key)
            u.open()
          }}
        >
          Create submix
        </Btn>
      </div>
      {issue && (
        <p className="hot" role="alert">
          {issue}
        </p>
      )}
    </div>
  )
}
