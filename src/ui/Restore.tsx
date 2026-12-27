import { useMemo, useState } from 'react'
import { targets } from '../automation'
import { clock, findTrack } from '../domain'
import { missingTracks, restorePart, type PickKind } from '../history'
import type { Revision } from '../model'
import { Btn, type Props } from './common'

export function Restore({ u, saved }: Props & { saved: Revision }) {
  const [kind, setKind] = useState<PickKind>('track')
  const [target, setTarget] = useState(u.trackId)
  const [clip, setClip] = useState(''),
    [lane, setLane] = useState('')
  const [keepBoth, setKeepBoth] = useState(false)
  const [error, setError] = useState('')
  const song = saved.song
  const track = findTrack(song, target) ?? song.tracks[0] ?? song.master
  const receiving = findTrack(u.song, track.id)
  const missing = useMemo(() => {
    try {
      return missingTracks(u.song, song, track, kind, lane)
    } catch {
      return undefined
    }
  }, [u.song, song, track, kind, lane])
  const options = useMemo(() => targets(track), [track])
  const unavailable = u.files.readOnly || u.capture.busy || u.live.recording || u.midi.recording || !missing
  const blocked = !!receiving?.locked || (!receiving && kind !== 'track')
  function restore() {
    u.compare()
    const before = u.project.head
    let outcome: { added: number; copied: number } | undefined
    u.edit('Restore ' + kind + ' from ' + (saved.snapshot ?? saved.label), (s) => {
      outcome = restorePart(s, song, kind, track.id, clip, { copyConflicts: keepBoth, lane })
    })
    if (before === u.project.head || !outcome) {
      setError(u.toast?.text ?? 'No changes to restore.')
      return
    }
    u.select(track.id)
    u.open()
    u.alert(
      'Restored ' +
        track.name +
        (outcome.added ? ' · ' + outcome.added + ' dependencies added' : '') +
        (outcome.copied ? ' · kept both clips' : ''),
    )
  }
  return (
    <details className="restore-targets">
      <summary>Restore one part</summary>
      <div className="stack map-expand">
        <select
          aria-label="Restore track"
          value={track.id}
          onChange={(e) => {
            setTarget(e.target.value)
            setClip('')
            setLane('')
            setError('')
          }}
        >
          {[...song.tracks, song.master].map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Restore scope"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PickKind)
            setError('')
          }}
        >
          <option value="track">Entire track</option>
          <option value="effects">Effects and effect automation</option>
          <option value="automation">All automation</option>
          <option value="lane">One automation lane</option>
          <option value="clip">One clip</option>
        </select>
        {kind === 'clip' && (
          <select aria-label="Saved clip" value={clip} onChange={(e) => setClip(e.target.value)}>
            <option value="">{track.clips.length ? 'Choose clip' : 'No clips in this track'}</option>
            {track.clips.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {clock(c.start)}
              </option>
            ))}
          </select>
        )}
        {kind === 'lane' && (
          <select aria-label="Saved automation lane" value={lane} onChange={(e) => setLane(e.target.value)}>
            <option value="">
              {track.automation.length ? 'Choose lane' : 'No automation on this track'}
            </option>
            {track.automation.map((l, i) => (
              <option key={i} value={l.param}>
                {options.find((t) => t.param === l.param)?.name ?? l.param} · {l.points.length} points
              </option>
            ))}
          </select>
        )}
        {receiving?.locked ? (
          <p>Unlock or unfreeze this track first.</p>
        ) : !receiving && kind !== 'track' ? (
          <p>Restore this whole track before restoring a single part.</p>
        ) : (
          <>
            <p>
              {receiving ? 'Updates ' + receiving.name : 'Adds ' + track.name}. Current routing destinations
              keep their own settings.
            </p>
            {missing === undefined ? (
              <p>Missing routing information. Open a complete version instead.</p>
            ) : (
              missing.length > 0 && (
                <p>Also adds {missing.map((t) => t.name).join(', ')} from this version.</p>
              )
            )}
            {kind === 'effects' && <p>Existing macro links to replaced effects are cleared.</p>}
            {kind === 'clip' && <p>The restored clip is independent of other linked copies.</p>}
            {(kind === 'clip' || kind === 'track' || !!missing?.length) && (
              <label>
                <input type="checkbox" checked={keepBoth} onChange={(e) => setKeepBoth(e.target.checked)} />{' '}
                Keep both copies if a clip moved to another track or playlist
              </label>
            )}
          </>
        )}
        {error && (
          <p className="hot" role="alert">
            {error}
          </p>
        )}
        <Btn
          title="Restore part"
          disabled={unavailable || blocked || (kind === 'lane' && !lane) || (kind === 'clip' && !clip)}
          onClick={restore}
        >
          Restore part
        </Btn>
      </div>
    </details>
  )
}
