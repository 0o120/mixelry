import { useState } from 'react'
import { placeSection, ripple } from '../arrange'
import { clock, id } from '../domain'
import { regions, folders, within } from '../folders'
import { Btn, Dialog, Field, Num, type Props } from './common'

export function Section({ u }: Props) {
  const [range, setRange] = useState(u.range ?? u.song.loop),
    [at, setAt] = useState(range.end)
  const [action, setAction] = useState('duplicate')
  const [linked, setLinked] = useState(false),
    [automation, setAuto] = useState(true),
    [markers, setMarkers] = useState(true),
    [tempo, setTempo] = useState(false)
  const [harmony, setHarmony] = useState(false)
  const [picture, setPicture] = useState(!!u.song.picture?.length),
    [signatures, setSignatures] = useState(false)
  const initial =
    u.range && u.song.markers.find((m) => m.frame === u.range?.start && m.end === u.range.end)?.trackIds
  const [scope, setScope] = useState(initial ? 'picked' : 'all'),
    [custom, setCustom] = useState<string[]>(initial ?? [])
  const [name, setName] = useState(''),
    [issue, setIssue] = useState('')
  const section = action === 'duplicate' || action === 'move'
  const rows = u.song.tracks
  const groups = [...new Set(rows.flatMap((t) => (t.group ? [t.group] : [])))]
  const paths = folders(u.song)
  const active =
    scope === 'all'
      ? rows
      : rows.filter((t) =>
          scope === 'picked'
            ? custom.includes(t.id)
            : scope === 'track'
              ? t.id === u.trackId
              : scope.startsWith('group:')
                ? t.group === scope.slice(6)
                : within(t, scope.slice(7)),
        )
  const tracks = scope === 'all' ? undefined : active.map((t) => t.id)
  const saved = regions(u.song)
  const locked = active.filter((t) => t.locked)
  const clipCount = active.reduce(
    (n, t) => n + t.clips.filter((c) => c.start < range.end && c.start + c.length > range.start).length,
    0,
  )
  const disabled = u.files.readOnly || u.capture.busy || u.midi.recording || u.live.recording || !!u.audition
  const same = section && at === range.start
  function choose(key: string) {
    const m = saved.find((v) => v.marker.id === key)?.marker
    if (!m) return
    setRange({ start: m.frame, end: m.end })
    setAt(m.end)
    if (m.trackIds) {
      setScope('picked')
      setCustom(m.trackIds)
    } else setScope('all')
    setIssue('')
  }
  function save() {
    const key = id(),
      before = u.project.head
    u.edit('Name arrangement region', (song) => {
      song.markers.push({
        id: key,
        name: name.trim(),
        frame: range.start,
        end: range.end,
        ...(tracks ? { trackIds: tracks } : {}),
      })
      song.markers.sort((a, b) => a.frame - b.frame)
    })
    if (u.project.head === before) setIssue(u.toast?.text ?? 'Region was not saved.')
    else {
      setIssue('')
      setName('')
      u.range = range
      u.notify()
    }
  }
  function apply() {
    const before = u.project.head
    let placed: string[] = []
    u.edit('Arrange section', (s) => {
      if (section)
        placed = placeSection(
          s,
          range,
          at,
          {
            markers,
            automation,
            tempo,
            signatures,
            harmony,
            picture,
            linked,
            duplicate: action === 'duplicate',
            tracks,
          },
          u.project.assets,
        )
      else ripple(s, range, action === 'insert', u.project.assets, tracks)
    })
    if (before === u.project.head) {
      setIssue(u.toast?.alert ? u.toast.text : 'There are no changes to apply in this range.')
      return
    }
    u.open()
    if (section) {
      u.selected = placed
      if (placed.length)
        u.trackId = u.song.tracks.find((t) => t.clips.some((c) => c.id === placed[0]))?.id ?? u.trackId
      u.range = { start: at, end: at + range.end - range.start }
      u.seekVisible(at)
    } else {
      u.range = action === 'insert' ? range : undefined
      u.seekVisible(range.start)
    }
    u.notify()
  }
  return (
    <Dialog u={u} title="Arrange section" wide>
      <div className="section-columns">
        <div className="stack">
          <h3>Selection</h3>
          {!!saved.length && (
            <select aria-label="Use region" value="" onChange={(e) => choose(e.target.value)}>
              <option value="">Choose region…</option>
              {saved.map(({ marker: m, depth }) => (
                <option key={m.id} value={m.id}>
                  {'↳ '.repeat(Math.min(5, depth))}
                  {m.name}
                  {m.trackIds ? ' · ' + m.trackIds.length + ' tracks' : ''}
                </option>
              ))}
            </select>
          )}
          <div className="section-fields">
            <Field label="From frame">
              <Num
                label="Section start"
                value={range.start}
                min={0}
                max={range.end - 1}
                onSet={(n) => setRange({ ...range, start: n })}
              />
            </Field>
            <Field label="To frame">
              <Num
                label="Section end"
                value={range.end}
                min={range.start + 1}
                onSet={(n) => {
                  if (at === range.end) setAt(n)
                  setRange({ ...range, end: n })
                }}
              />
            </Field>
          </div>
          <Field label="Scope">
            <select
              aria-label="Section tracks"
              value={scope}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'picked' && !custom.length) setCustom(active.map((t) => t.id))
                setScope(v)
              }}
            >
              <option value="all">All tracks</option>
              {u.track && u.track.kind !== 'master' && <option value="track">Track · {u.track.name}</option>}
              {groups.map((g) => (
                <option value={'group:' + g} key={g}>
                  Group · {g}
                </option>
              ))}
              {paths.map((f) => (
                <option value={'folder:' + f} key={'folder:' + f}>
                  Folder · {f}
                </option>
              ))}
              <option value="picked">Choose tracks…</option>
            </select>
          </Field>
          {scope === 'picked' && (
            <div className="section-track-list">
              {rows.map((t) => (
                <label key={t.id}>
                  <input
                    type="checkbox"
                    checked={custom.includes(t.id)}
                    onChange={(e) =>
                      setCustom(e.target.checked ? [...custom, t.id] : custom.filter((k) => k !== t.id))
                    }
                  />
                  {t.name}
                  {t.locked ? ' · locked' : ''}
                </label>
              ))}
            </div>
          )}
          <p>
            {clock(range.end - range.start)} · {active.length} tracks · {clipCount} clips in range
          </p>
          <div className="flex">
            <input
              aria-label="Arrangement region name"
              placeholder="Name this range"
              value={name}
              maxLength={160}
              onChange={(e) => setName(e.target.value)}
            />
            <Btn
              title="Save arrangement region"
              disabled={disabled || !name.trim() || (!!tracks && !tracks.length)}
              onClick={save}
            >
              Save region
            </Btn>
          </div>
          <small>Regions remember the selected tracks. Shorter ranges nest inside larger ones.</small>
        </div>
        <div className="stack">
          <h3>Placement</h3>
          <select
            aria-label="Section action"
            value={action}
            onChange={(e) => {
              setIssue('')
              setAction(e.target.value)
            }}
          >
            <option value="duplicate">Duplicate section</option>
            <option value="move">Move section</option>
            <option value="insert">Insert silence</option>
            <option value="delete">Remove time</option>
          </select>
          {section ? (
            <>
              <div className="flex">
                <Field label="Destination frame">
                  <Num label="Section destination" value={at} min={0} onSet={setAt} />
                </Field>
                <Btn title="Place at playhead" onClick={() => setAt(u.cursor())}>
                  Playhead
                </Btn>
              </div>
              <label>
                <input type="checkbox" checked={automation} onChange={(e) => setAuto(e.target.checked)} />{' '}
                Automation
              </label>
              <label>
                <input type="checkbox" checked={markers} onChange={(e) => setMarkers(e.target.checked)} />{' '}
                Markers and nested regions
              </label>
              <label>
                <input type="checkbox" checked={tempo} onChange={(e) => setTempo(e.target.checked)} /> Global
                tempo changes
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={signatures}
                  onChange={(e) => setSignatures(e.target.checked)}
                />{' '}
                Global key and meter changes
              </label>
              {!!u.song.chords?.length && (
                <label>
                  <input type="checkbox" checked={harmony} onChange={(e) => setHarmony(e.target.checked)} />{' '}
                  Global chord changes
                </label>
              )}
              {!!u.song.picture?.length && (
                <label>
                  <input type="checkbox" checked={picture} onChange={(e) => setPicture(e.target.checked)} />{' '}
                  Independent pictures and titles
                </label>
              )}
              {action === 'duplicate' && (
                <label>
                  <input type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} />{' '}
                  Link content of complete copies
                </label>
              )}
              <p>
                Clips layer over the destination. Included automation replaces its destination range. Linked
                picture follows the audio.
              </p>
              {tempo && (
                <small>
                  Existing clips retain their starts. Beat-locked durations follow the new map. Moving a ramp
                  leaves its starting tempo behind.
                </small>
              )}
            </>
          ) : (
            <p>
              Clips and automation move together. The tempo map stays in place. An all-track edit also shifts
              markers, chords, picture and the loop.
            </p>
          )}
        </div>
      </div>
      {(issue || locked.length > 0 || same) && (
        <p className="hot" role="alert">
          {issue ||
            (same
              ? 'Choose a different destination.'
              : 'Unlock or exclude ' + locked.map((t) => t.name).join(', ') + '.')}
        </p>
      )}
      <div className="actions">
        <Btn
          title="Alternate arrangements"
          onClick={() => {
            u.range = { ...range }
            u.open('arrangements')
          }}
        >
          Alternate arrangements
        </Btn>
        <Btn title="Cancel" onClick={() => u.open()}>
          Cancel
        </Btn>
        <Btn
          title="Apply section edit"
          className="primary"
          disabled={disabled || same || !!locked.length || (!!tracks && !tracks.length)}
          onClick={apply}
        >
          Apply section edit
        </Btn>
      </div>
    </Dialog>
  )
}
