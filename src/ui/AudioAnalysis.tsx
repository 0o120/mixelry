import { References } from './Compare'
import { useState } from 'react'
import { AudioLines, Microscope, Split } from 'lucide-react'
import { clock } from '../domain'
import type { AudioClip } from '../model'
import { Sync } from '../analysis/sync/Sync'
import { Beats } from '../analysis/musical/Beats'
import { Pitch } from '../analysis/musical/Pitch'
import { Btn, color, type Props } from './common'
import { Spectrogram } from './Spectrogram'
import { Master } from './Master'

const clips = (u: Props['u']) =>
  u.song.tracks.flatMap((t) =>
    t.clips
      .filter((c): c is AudioClip => c.kind === 'audio' && !!u.sources[c.assetId])
      .map((c) => ({ clip: c, track: t })),
  )
export function AudioAnalysis({ u }: Props) {
  const options = clips(u)
  const pointed = u.sourceClip
  const active = pointed?.kind === 'audio' ? pointed : options[0]?.clip
  const [tab, setTab] = useState<'spectrum' | 'beats' | 'pitch' | 'align' | 'master' | 'reference'>(
    active ? (u.pitchRequest ? 'pitch' : u.drumRequest ? 'beats' : 'spectrum') : 'master',
  )
  return (
    <div className="audio-analysis" style={color(u.track?.color ?? '#bce678')}>
      <div className="piano-tools">
        <Microscope />
        {!!options.length && (
          <select
            aria-label="Analysis clip"
            value={active?.id ?? ''}
            onChange={(e) => {
              const item = options.find((i) => i.clip.id === e.target.value)
              if (item) {
                u.select(item.track.id, item.clip.id)
                u.fit({ start: item.clip.start, end: item.clip.start + item.clip.length })
              }
            }}
          >
            {options.map((i) => (
              <option value={i.clip.id} key={i.clip.id}>
                {i.track.name} · {i.clip.name} @ {clock(i.clip.start)}
              </option>
            ))}
          </select>
        )}
        {active && (
          <Btn
            title="Separate source"
            className="analysis-separate"
            onClick={() => {
              // The analysis picker can show a clip even when nothing is selected.
              if (u.clip?.id !== active.id || u.selected.length !== 1) {
                const source = options.find((i) => i.clip.id === active.id)
                if (source) u.select(source.track.id, active.id)
              }
              u.open('separation')
            }}
          >
            <Split /> Separate source
          </Btn>
        )}
        {(
          [
            ['master', 'Master'],
            ['spectrum', 'Spectrum'],
            ['beats', 'Beats'],
            ['pitch', 'Pitch'],
            ['align', 'Align'],
            ['reference', 'Reference'],
          ] as const
        ).map(([key, label]) => (
          <Btn key={key} title={label + ' analysis'} active={key === tab} onClick={() => setTab(key)}>
            {label}
          </Btn>
        ))}
      </div>
      {tab === 'reference' ? (
        <div className="analysis-page">
          <References u={u} />
        </div>
      ) : tab === 'master' ? (
        <Master u={u} />
      ) : active ? (
        <div
          className="analysis-page"
          key={active.id + ':' + active.assetId + ':' + active.length + ':' + active.start}
        >
          {tab === 'spectrum' ? (
            <Spectrogram u={u} c={active} />
          ) : tab === 'beats' ? (
            <Beats u={u} c={active} />
          ) : tab === 'pitch' ? (
            <Pitch u={u} c={active} />
          ) : (
            <Sync u={u} c={active} />
          )}
        </div>
      ) : (
        <div className="padded">
          <Btn title="Import source" onClick={() => u.files.choose()}>
            <AudioLines />
            Import a source to analyze
          </Btn>
        </div>
      )}
    </div>
  )
}
import '../analysis.css'
