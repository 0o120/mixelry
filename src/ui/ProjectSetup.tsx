import { useState } from 'react'
import { SendMatrix, SignalFlow, Submix } from './RoutingView'
import { folders as folderNames, folderPath, toggleFolder, within } from '../folders'
import {
  ArrowDown,
  ArrowUp,
  ArrowRight,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  Lock,
  Unlock,
  Folder,
  FolderOpen,
} from 'lucide-react'
import { Btn, Dialog, Field, Num, TextBox, color, type Props } from './common'
import { OutputBus } from './Mixer'
import { effectName } from './Rack'
import { findTrack, id, newProject, palette, songTemplate } from '../domain'
import { templateSong, templateTrack, validTemplate } from '../templates'
import { preference, remember } from '../studio'
import { type Song, type Track } from '../model'

const projects = () => preference<Song[]>('templates', []).filter(validTemplate)
const tracks = () =>
  preference<Track[]>('trackPresets', []).filter((t) => validTemplate({ ...songTemplate(), tracks: [t] }))
export function NewProject({ u }: Props) {
  const [name, setName] = useState('Untitled session'),
    [template, setTemplate] = useState('empty')
  const [templates, setTemplates] = useState(projects)
  const [error, setError] = useState('')
  const saved = template.startsWith('local:') ? templates[+template.slice(6)] : undefined
  const [tempo, setTempo] = useState(120),
    [beats, setBeats] = useState(4),
    [unit, setUnit] = useState(4)
  async function create() {
    try {
      if (saved) {
        await u.files.safeToLeave()
        u.replace(newProject({ ...structuredClone(saved), name: name.trim() }), [])
        u.files.changed()
        u.notify()
      } else {
        await u.files.create(template as 'empty' | 'record' | 'beat' | 'mix', name.trim())
        if (tempo !== 120 || beats !== 4 || unit !== 4)
          u.edit('Project settings', (s) => {
            s.tempo = [{ tick: 0, bpm: tempo }]
            s.meters = [{ tick: 0, beats, unit }]
            for (const t of s.tracks)
              for (const c of t.clips)
                if (c.kind === 'midi') {
                  c.lengthTicks = (beats * 2 * 960 * 4) / unit
                  c.length = Math.round((48000 * 60 * c.lengthTicks) / (960 * tempo))
                }
          })
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Dialog u={u} title="New project">
      <Field label="Name">
        <input
          data-dialog-focus=""
          aria-label="New project name"
          value={name}
          maxLength={140}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim()) void create()
          }}
        />
      </Field>
      <Field label="Template">
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="empty">Empty arrangement</option>
          <option value="record">Vocal and backing</option>
          <option value="beat">Drum session</option>
          <option value="mix">Mix buses</option>
          {templates.map((t, i) => (
            <option value={'local:' + i} key={i}>
              {t.name} · local
            </option>
          ))}
        </select>
      </Field>
      {saved ? (
        <div className="between">
          <p>
            {saved.tracks.length} tracks · {saved.tempo[0].bpm} BPM · {saved.meters[0].beats}/
            {saved.meters[0].unit}
          </p>
          <Btn
            title="Delete local template"
            onClick={() => {
              const next = templates.filter((v) => v !== saved)
              remember('templates', next)
              setTemplates(next)
              setTemplate('empty')
            }}
          >
            <Trash2 />
          </Btn>
        </div>
      ) : (
        <div className="time-grid">
          <Field label="BPM">
            <Num label="New project tempo" value={tempo} min={20} max={400} step={0.01} onSet={setTempo} />
          </Field>
          <Field label="Beats">
            <Num label="Beats" value={beats} min={1} max={32} onSet={setBeats} />
          </Field>
          <Field label="Unit">
            <select value={unit} onChange={(e) => setUnit(+e.target.value)}>
              {[2, 4, 8, 16].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
        </div>
      )}
      <p>48 kHz timeline. Imported files retain their original sample rates.</p>
      {error && (
        <p className="hot" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <Btn
          title="Save template from current project"
          onClick={() => {
            try {
              const next = templateSong(u.song)
              const list = [next, ...templates.filter((v) => v.name !== next.name)]
              remember('templates', list)
              const checked = projects()
              if (!checked.length || checked[0].name !== next.name)
                throw Error('Template could not be saved in this browser.')
              setTemplates(checked)
              setTemplate('local:0')
            } catch (e) {
              setError((e as Error).message)
            }
          }}
        >
          Save template
        </Btn>
        <Btn className="primary" title="Create project" disabled={!name.trim()} onClick={() => void create()}>
          Create project
        </Btn>
      </div>
    </Dialog>
  )
}
export function TrackSettings({ u }: Props) {
  const t = u.track ?? u.song.master
  const index = u.song.tracks.findIndex((o) => o.id === t.id)
  const [error, setError] = useState('')
  const [presets, setPresets] = useState(tracks)
  const edit = (fn: (d: Track) => void) => u.trackEdit(t.id, 'Track settings', fn)
  const move = (amount: number) =>
    u.edit('Move track', (s) => {
      const [v] = s.tracks.splice(index, 1)
      s.tracks.splice(index + amount, 0, v)
    })
  return (
    <Dialog u={u} title="Track settings">
      <Field label="Track name">
        <TextBox
          label="Edit track name"
          value={t.name}
          onSet={(n) =>
            edit((d) => {
              d.name = n.trim() || d.name
            })
          }
        />
      </Field>
      <div className="flex wrap">
        {palette.map((hex) => (
          <button
            className="swatch"
            key={hex}
            title={'Track color ' + hex}
            aria-pressed={hex === t.color}
            style={{ background: hex }}
            onClick={() =>
              edit((d) => {
                d.color = hex
              })
            }
          />
        ))}
        <input
          aria-label="Custom track color"
          type="color"
          value={/^#[0-9A-Fa-f]{6}$/.test(t.color) ? t.color : palette[0]}
          onChange={(e) =>
            edit((d) => {
              d.color = e.target.value
            })
          }
        />
      </div>
      {t.kind !== 'master' && (
        <>
          <div className="time-grid">
            <Field label="Folder">
              <TextBox
                label="Folder"
                value={t.folder ?? ''}
                placeholder="Band/Keys"
                onSet={(n) =>
                  edit((d) => {
                    d.folder = folderPath(n)
                  })
                }
              />
            </Field>
            <Field label="Fader group">
              <TextBox
                label="Fader group"
                value={t.faderGroup ?? ''}
                placeholder="Independent"
                onSet={(n) =>
                  edit((d) => {
                    d.faderGroup = n.trim()
                  })
                }
              />
            </Field>
            <Field label="Edit group">
              <TextBox
                label="Edit group"
                value={t.group ?? ''}
                placeholder="Independent"
                onSet={(n) =>
                  edit((d) => {
                    d.group = n.trim()
                  })
                }
              />
            </Field>
            <Field label="Height">
              <Num
                label="Track height"
                value={t.height ?? u.rowHeight}
                min={70}
                max={360}
                onSet={(n) =>
                  edit((d) => {
                    d.height = n
                  })
                }
              />
            </Field>
            <Field label="Track icon">
              <select
                value={t.icon ?? ''}
                onChange={(e) =>
                  edit((d) => {
                    d.icon = e.target.value
                  })
                }
              >
                <option value="">Automatic</option>
                {['Mic', 'Guitar', 'Bass', 'Keys', 'Drums', 'Strings', 'Audio'].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
          </div>
          <small>
            Use / for nested folders. An edit group selects clips with matching starts and lengths. Fader
            groups move channel levels by the same number of decibels.
          </small>
          <div className="flex wrap">
            <Btn title="Move up" disabled={index <= 0} onClick={() => move(-1)}>
              <ArrowUp />
              Up
            </Btn>
            <Btn title="Move down" disabled={index >= u.song.tracks.length - 1} onClick={() => move(1)}>
              <ArrowDown />
              Down
            </Btn>
            <Btn
              title="Lock track"
              disabled={!!t.frozen}
              active={!!t.locked}
              onClick={() =>
                edit((d) => {
                  d.locked = !d.locked
                })
              }
            >
              {t.locked ? <Lock /> : <Unlock />}Lock
            </Btn>
            <Btn
              title="Hide track"
              active={!!t.hidden}
              onClick={() =>
                edit((d) => {
                  d.hidden = !d.hidden
                })
              }
            >
              {t.hidden ? <EyeOff /> : <Eye />}Hide
            </Btn>
          </div>
          <Field label="Track output">
            <OutputBus u={u} t={t} />
          </Field>
          <details>
            <summary>Reusable track setup</summary>
            <p>Includes instrument and effect settings. Clips, automation and other tracks are omitted.</p>
            <Btn
              title="Save track template"
              onClick={() => {
                try {
                  const saved = templateTrack(t)
                  remember('trackPresets', [saved, ...presets.filter((o) => o.name !== t.name)])
                  const list = tracks()
                  setPresets(list)
                  if (list[0]?.name !== saved.name) throw Error('Track template was not saved.')
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              Save track template
            </Btn>
            {presets.map((p, i) => (
              <div className="between" key={i}>
                <Btn
                  title={'Add ' + p.name + ' template'}
                  onClick={() => {
                    const next = { ...structuredClone(p), id: id() }
                    u.edit('Add from template', (s) => {
                      s.tracks.push(next)
                    })
                    u.select(next.id)
                    u.open()
                  }}
                >
                  <Plus />
                  {p.name}
                </Btn>
                <Btn
                  title="Delete track template"
                  onClick={() => {
                    remember(
                      'trackPresets',
                      presets.filter((_, j) => i !== j),
                    )
                    setPresets(tracks())
                  }}
                >
                  <Trash2 />
                </Btn>
              </div>
            ))}
            {error && <small role="alert">{error}</small>}
          </details>
        </>
      )}
      <Field label="Track notes">
        <textarea
          key={t.id}
          maxLength={4096}
          rows={3}
          defaultValue={t.notes}
          onBlur={(e) =>
            edit((d) => {
              d.notes = e.target.value
            })
          }
        />
      </Field>
      <div className="actions">
        <Btn title="Manage tracks" onClick={() => u.open('routing')}>
          Tracks and routing
        </Btn>
        <Btn title="Done" className="primary" onClick={() => u.open()}>
          Done
        </Btn>
      </div>
    </Dialog>
  )
}
export function Routing({ u }: Props) {
  const [query, setQuery] = useState('')
  const [view, setView] = useState('Tracks')
  const [issue, setIssue] = useState('')
  const folders = folderNames(u.song)
  return (
    <Dialog u={u} title="Tracks and routing" wide>
      <div className="flex wrap">
        <input
          type="search"
          placeholder="Search tracks or routes"
          aria-label="Search routing"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <Btn title="New bus" onClick={() => u.addTrack('bus')}>
          <Plus />
          New bus
        </Btn>
        <Btn title="New effects return" onClick={() => u.addTrack('return')}>
          <Plus />
          Return
        </Btn>
        <Btn
          title="Show all tracks"
          onClick={() =>
            u.edit('Show all tracks', (s) => {
              delete s.collapsedFolders
              for (const d of s.tracks) d.hidden = false
            })
          }
        >
          <Eye />
          Show all
        </Btn>
      </div>
      <div className="route-tabs">
        {['Tracks', 'Signal flow', 'Sends', 'Create bus'].map((v) => (
          <Btn
            title={v + ' view'}
            key={v}
            active={view === v}
            onClick={() => {
              setView(v)
              setIssue('')
            }}
          >
            {v}
          </Btn>
        ))}
      </div>
      {view === 'Signal flow' ? (
        <SignalFlow u={u} query={query} clearFilter={() => setQuery('')} />
      ) : view === 'Sends' ? (
        <SendMatrix u={u} query={query} />
      ) : view === 'Create bus' ? (
        <Submix u={u} query={query} />
      ) : (
        <>
          {!!folders.length && (
            <div className="flex wrap">
              {folders.map((name) => {
                const collapsed = u.song.collapsedFolders?.includes(name)
                return (
                  <Btn
                    key={name}
                    title={'Toggle folder ' + name}
                    active={!collapsed}
                    onClick={() => u.edit('Toggle folder', (s) => toggleFolder(s, name))}
                  >
                    {collapsed ? <Folder /> : <FolderOpen />}
                    {name} · {u.song.tracks.filter((t) => within(t, name)).length}
                  </Btn>
                )
              })}
            </div>
          )}
          <div
            className="routing-diagram"
            onChangeCapture={() => setIssue('')}
            onChange={() => {
              if (u.toast?.alert) setIssue(u.toast.text)
            }}
          >
            {[...u.song.tracks, u.song.master].map((t) => {
              const label = (key: string) => findTrack(u.song, key)?.name
              const via = [
                ...t.effects.map((f) => effectName(f.type) + (f.sidechain ? ' ← ' + label(f.sidechain) : '')),
                ...t.sends.map((s) => '↗ ' + label(s.to) + ' ' + s.db + ' dB'),
              ].join('  ·  ')
              if (
                ![t.name, t.folder, t.group, via, label(t.output)]
                  .join(' ')
                  .toLowerCase()
                  .includes(query.toLowerCase())
              )
                return null
              return (
                <div className="route-node" key={t.id} style={color(t.color)}>
                  {t.kind === 'master' ? (
                    <Eye />
                  ) : (
                    <button
                      title={t.hidden ? 'Show ' + t.name : 'Hide ' + t.name}
                      onClick={() =>
                        u.trackEdit(t.id, 'Toggle visibility', (d) => {
                          d.hidden = !d.hidden
                        })
                      }
                    >
                      {t.hidden ? <EyeOff /> : <Eye />}
                    </button>
                  )}
                  <button
                    className="route-name"
                    onClick={() => {
                      u.select(t.id)
                      u.open('track')
                    }}
                  >
                    {t.name}
                    <small>
                      {t.kind} {t.folder ? ' · ' + t.folder : ''}
                    </small>
                  </button>
                  <button
                    className="route-detail"
                    onClick={() => {
                      u.select(t.id)
                      u.inspector = true
                      u.open()
                    }}
                  >
                    {via || 'Open channel'}
                  </button>
                  <ArrowRight />
                  <OutputBus t={t} u={u} />
                </div>
              )
            })}
          </div>
          {issue && (
            <p role="alert" className="hot">
              {issue}
            </p>
          )}
          <p>
            Choose a track name to edit its settings, or the chain to open its inspector. Sidechain arrows
            identify the source that controls a processor.
          </p>
        </>
      )}
    </Dialog>
  )
}
