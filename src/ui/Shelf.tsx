import { catalogAssets } from '../library/catalog'
import { memo, useMemo, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  Drum,
  FileMusic,
  Flag,
  Folder,
  FolderOpen,
  Mic,
  Music2,
  Piano,
  Plus,
  Search,
  Upload,
} from 'lucide-react'
import { Btn, type Props } from './common'
import { clock, frameRateText, id } from '../domain'
import { RATE, type Asset, type PCM } from '../model'
import { Waveform } from './waveform'
import { instrumentPresets } from '../engine/instruments'
import { audioClip } from '../domain'

export function Shelf({ u }: Props) {
  const [search, setSearch] = useState('')
  const filter = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase())
  const assets = catalogAssets(u)
  const projects = u.files.recent
  return (
    <aside className="shelf">
      <div className="shelf-title">
        <button
          title="Open local audio library"
          aria-label="Open local audio library"
          onClick={() => u.open('library')}
        >
          <strong>Library</strong>
          <ChevronRight />
        </button>
        <Btn title="Import to timeline" onClick={() => u.files.choose()}>
          <Upload />
        </Btn>
      </div>
      <label className="search">
        <Search />
        <input
          type="search"
          aria-label="Search library"
          value={search}
          placeholder="Search library"
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <nav>
        {(
          [
            ['files', 'Audio files', AudioLines],
            ['instruments', 'Instruments', Piano],
            ['markers', 'Markers', Flag],
            ['projects', 'Projects', Folder],
          ] as const
        ).map(([key, label, Icon]) => (
          <div className="shelf-link" key={key}>
            <Btn
              title={label}
              active={u.sidebar === key}
              onClick={() => {
                u.sidebar = key
                u.notify()
              }}
            >
              <Icon />
              {label}
            </Btn>
            <span>
              {key === 'files' ? (
                assets.length
              ) : key === 'projects' ? (
                projects.length
              ) : key === 'markers' ? (
                u.song.markers.length
              ) : (
                <ChevronRight />
              )}
            </span>
          </div>
        ))}
      </nav>
      <div className="shelf-body">
        {u.sidebar === 'files' && (
          <>
            <h3>Project audio</h3>
            <Btn title="Browse &amp; preview audio library" onClick={() => u.open('library')}>
              <FolderOpen />
              Browse &amp; preview
            </Btn>
            {!assets.length && (
              <button className="empty-files" onClick={() => u.files.choose()}>
                <Plus /> Add local files
              </button>
            )}
            {assets
              .filter((a) => filter(a.name))
              .slice(0, 100)
              .map((asset) => (
                <FileRow u={u} asset={asset} source={u.sources[asset.id]} key={asset.id} />
              ))}
            {assets.length > 100 && (
              <Btn title="Show all library files" onClick={() => u.open('library')}>
                All files…
              </Btn>
            )}
          </>
        )}
        {u.sidebar === 'instruments' && (
          <>
            <Btn title="Browse sounds" onClick={() => u.open('instruments')}>
              <Piano />
              Browse sounds
            </Btn>
            <Btn title="Instrument packs" onClick={() => u.open('packs')}>
              <FolderOpen />
              Instrument packs
            </Btn>
            <h3>Built-in</h3>
            {filter('Prism synth') && (
              <Btn title="Prism synth" onClick={() => u.addTrack('instrument')}>
                <Piano />
                Prism synth
              </Btn>
            )}
            {filter('Studio drums') && (
              <Btn title="Studio drums" onClick={() => u.addTrack('instrument', 'drums')}>
                <Drum />
                Studio drums
              </Btn>
            )}
            {instrumentPresets
              .filter((p) => filter(p.name + ' ' + p.tags.join(' ')))
              .map((p) => (
                <Btn title={'Create ' + p.name} key={p.id} onClick={() => u.addTrack('instrument', p.id)}>
                  <Music2 />
                  {p.name}
                </Btn>
              ))}
            {!!assets.length && <h3>Sampler sources</h3>}
            {assets
              .filter((a) => filter(a.name))
              .map((a) => (
                <Btn
                  key={a.id}
                  title={'Play ' + a.name}
                  onClick={() => u.useSample(a.id, () => u.addTrack('instrument', 'sampler', a.id))}
                >
                  <Music2 />
                  {a.name}
                </Btn>
              ))}
          </>
        )}
        {u.sidebar === 'projects' && (
          <>
            <Btn title="New project" onClick={() => void u.run(() => u.files.create())}>
              <Plus />
              New project
            </Btn>
            <Btn title="Open project" onClick={() => u.files.choose()}>
              <FolderOpen />
              Open project
            </Btn>
            <h3>Recent</h3>
            {projects
              .filter((p) => filter(p.name))
              .map((p) => (
                <Btn key={p.id} title={'Open ' + p.name} onClick={() => void u.files.open(p.id)}>
                  <Folder />
                  {p.name}
                </Btn>
              ))}
          </>
        )}
        {u.sidebar === 'markers' && (
          <>
            <Btn
              title="Add marker"
              onClick={() =>
                u.edit('Add marker', (s) => {
                  s.markers.push({ id: id(), frame: u.cursor(), name: 'Marker ' + (s.markers.length + 1) })
                })
              }
            >
              <Plus />
              Add marker
            </Btn>
            {u.song.markers
              .filter((m) => filter(m.name))
              .map((m) => (
                <Btn key={m.id} title={m.name} onClick={() => u.seekVisible(m.frame)}>
                  {clock(m.frame)} {m.name}
                </Btn>
              ))}
          </>
        )}
      </div>
      {!u.song.tracks.length && (
        <div className="template-list">
          <h3>Quick start</h3>
          <Btn
            title="Vocal session template"
            onClick={() => void u.run(() => u.files.create('record', 'Recording'))}
          >
            <Mic />
            Vocal session
          </Btn>
          <Btn
            title="Drum session template"
            onClick={() => void u.run(() => u.files.create('beat', 'Drum session'))}
          >
            <Drum />
            Drum session
          </Btn>
          <Btn title="Open project file" onClick={() => u.files.choose()}>
            <FolderOpen />
            Open project
          </Btn>
        </div>
      )}
    </aside>
  )
}

const FileRow = memo(function FileRow({ u, asset, source }: Props & { asset: Asset; source?: PCM }) {
  const c = useMemo(() => audioClip(asset), [asset])
  return (
    <button
      className="asset"
      draggable
      onDragStart={(e) => e.dataTransfer.setData('application/x-mixelry-id', asset.id)}
      title={'Add ' + asset.name + ' at playhead'}
      onClick={() => u.addAudio([asset])}
    >
      <strong>
        <FileMusic />
        {!source ? 'Missing · ' : ''}
        {asset.name}
      </strong>
      <Waveform
        w={160}
        h={32}
        tint="#90d4c7"
        c={c}
        pcm={source}
        pps={(160 * RATE) / c.length}
        offset={0}
        map={u.map}
      />
      <small>
        {asset.codec} · {frameRateText(asset.rate)}
      </small>
    </button>
  )
})
