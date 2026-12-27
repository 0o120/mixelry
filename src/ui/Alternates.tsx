import { Btn, TextBox, type Props } from './common'
import type { MidiClip, Track } from '../model'
import { removeCurrentPattern, switchPattern, switchPlaylist } from '../alternates'
import { findClip, findTrack } from '../domain'
import { ListMusic } from 'lucide-react'

export function Playlists({ u, t }: Props & { t: Track }) {
  const disabled = !!t.locked || !!t.frozen || u.capture.busy || u.live.open || u.midi.recording
  function change(task: 'switch' | 'new' | 'duplicate', i = 0) {
    u.trackEdit(t.id, 'Switch playlist', (d) => switchPlaylist(d, i, task))
    const c = findTrack(u.song, t.id)?.clips[0]
    u.select(t.id, c?.id)
  }
  return (
    <details>
      <summary>Playlists · {t.playlistName ?? 'Playlist 1'}</summary>
      <div className="stack">
        <p>Keep several arrangements of this track. Its mixer and track automation are shared.</p>
        <TextBox
          label="Active playlist name"
          value={t.playlistName ?? 'Playlist 1'}
          onSet={(name) =>
            u.trackEdit(t.id, 'Name playlist', (d) => {
              d.playlistName = name.trim() || 'Playlist'
            })
          }
        />
        <div className="flex">
          <Btn title="New playlist" disabled={disabled} onClick={() => change('new')}>
            New
          </Btn>
          <Btn title="Duplicate playlist" disabled={disabled} onClick={() => change('duplicate')}>
            Duplicate
          </Btn>
        </div>
        {t.playlists?.map((list, i) => (
          <Btn
            key={list.id}
            title={'Open ' + list.name}
            disabled={disabled}
            onClick={() => change('switch', i)}
          >
            <ListMusic />
            {list.name}
          </Btn>
        ))}
      </div>
    </details>
  )
}
export function Patterns({ u, c, clear }: Props & { c: MidiClip; clear: () => void }) {
  const disabled = u.midi.recording || u.capture.busy || u.track?.locked
  function edit(fn: (clip: MidiClip) => void) {
    u.edit('Edit pattern', (s) => {
      const v = findClip(s, c.id)?.clip
      if (v?.kind === 'midi') fn(v)
    })
    clear()
  }
  return (
    <select
      aria-label="Pattern variation"
      value=""
      disabled={disabled}
      onChange={(e) => {
        const choice = e.target.value
        if (choice === 'new' || choice === 'duplicate') edit((v) => switchPattern(v, 0, choice))
        else if (choice === 'remove') edit(removeCurrentPattern)
        else if (choice.startsWith('use-')) edit((v) => switchPattern(v, +choice.slice(4), 'switch'))
      }}
    >
      <option value="">{c.patternName ?? 'Pattern 1'}</option>
      {c.variations?.map((p, i) => (
        <option key={i} value={'use-' + i}>
          {p.name}
        </option>
      ))}
      <option value="duplicate">Duplicate as variation</option>
      <option value="new">New blank variation</option>
      {c.variations?.length ? <option value="remove">Remove current variation</option> : null}
    </select>
  )
}
