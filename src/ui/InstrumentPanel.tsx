import { MidiRoute } from './MidiRoute'
import { useTouchKeys } from './keys'
import { runtimeState } from '../processor-state'
import { setChannels } from '../channels'
import { useState } from 'react'
import { ChevronLeft, ChevronRight, Layers, Plus, Save, Star, Trash2, X } from 'lucide-react'
import { findTrack, id } from '../domain'
import { drumPads, instrumentPresets, instrumentSpecs, makeInstrument } from '../engine/instruments'
import { cleanPreset, knownPreset, setSample, splitDrumOutputs } from '../soundbank'
import type { Instrument, Track, Zone } from '../model'
import { noteName } from '../notes'
import { preference, remember, type Studio } from '../studio'
import { Btn, Dialog, Field, Num, Slider, type Props } from './common'

type TrackProps = Props & { t: Track }
type Recipe = { id: string; name: string; tags: string[]; instrument: Instrument }
const spec = (i: Instrument) => (Object.hasOwn(instrumentSpecs, i.type) ? instrumentSpecs[i.type] : undefined)
function play(u: Studio, track: string, pitch: number) {
  if (!globalThis.AudioContext) {
    u.warn('Live preview needs Web Audio. You can still export audio.')
    return
  }
  void u.run(async () => {
    await u.transport.resume()
    u.transport.note(track, pitch, 105)
    window.setTimeout(() => u.transport.note(track, pitch, 0), 310)
  })
}

function Zones({ u, t }: TrackProps) {
  const inst = t.instrument!
  const audio = Object.values(u.project.assets).filter((a) => a.channels > 0 && u.canSample(a.id))
  const [index, setIndex] = useState(0)
  const zones = inst.zones ?? []
  const idx = Math.max(0, Math.min(zones.length - 1, index))
  const z = zones[idx],
    asset = z && u.project.assets[z.assetId]
  const change = (fn: (list: Zone[]) => void) =>
    u.trackEdit(t.id, 'Edit sample mapping', (d) => fn((d.instrument!.zones ??= [])))
  const set = (fn: (z: Zone) => void) => change((list) => fn(list[idx]))
  function add(copy = false) {
    const key = inst.assetId ?? audio[0]?.id
    if (!key) return
    u.useSample(key, () => {
      change((list) => {
        list.push(copy ? { ...z, roundRobin: list.length } : { assetId: key, root: 60, low: 0, high: 127 })
      })
      setIndex(zones.length)
    })
  }
  return (
    <div className="stack">
      <div className="between">
        <h3>Sample mapping</h3>
        <Btn title="Add zone" onClick={() => add()} disabled={!audio.length}>
          <Plus />
          Zone
        </Btn>
      </div>
      {!audio.length && <p>Import a short file, or bounce a shorter selection, then assign it to a zone.</p>}
      {!zones.length && inst.assetId && (
        <p>{u.project.assets[inst.assetId].name} is mapped across all notes. Add a zone to customize it.</p>
      )}
      {z && asset && (
        <>
          <div className="flex">
            <Btn title="Previous zone" disabled={!idx} onClick={() => setIndex(idx - 1)}>
              <ChevronLeft />
            </Btn>
            <select aria-label="Active zone" value={idx} onChange={(e) => setIndex(+e.target.value)}>
              {zones.map((zone, i) => (
                <option key={i} value={i}>
                  {i + 1} · {noteName(zone.low)} – {noteName(zone.high)}
                </option>
              ))}
            </select>
            <Btn title="Next zone" disabled={idx === zones.length - 1} onClick={() => setIndex(idx + 1)}>
              <ChevronRight />
            </Btn>
            <Btn title="Add alternate zone" onClick={() => add(true)}>
              Alternate
            </Btn>
            <Btn title="Remove zone" onClick={() => change((list) => list.splice(idx, 1))}>
              <Trash2 />
            </Btn>
          </div>
          <select
            aria-label="Sample file"
            value={z.assetId}
            onChange={(e) => {
              const key = e.target.value
              u.useSample(key, () => set((v) => setSample(v, key)))
            }}
          >
            {audio.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {asset.channels > 1 && (
            <div className="flex wrap">
              <Field label="Sample channels">
                <select
                  aria-label="Sample channels"
                  value={z.channelRight !== undefined ? 'pair' : z.channel === undefined ? 'auto' : 'mono'}
                  onChange={(e) =>
                    set((v) => {
                      const val = e.target.value
                      setChannels(
                        v,
                        asset.channels,
                        val === 'auto' ? undefined : (z.channel ?? 0),
                        val === 'pair' ? (z.channel === 1 ? 0 : 1) : undefined,
                      )
                    })
                  }
                >
                  <option value="auto">First stereo pair</option>
                  <option value="mono">Mono</option>
                  <option value="pair">Map pair</option>
                </select>
              </Field>
              {z.channel !== undefined && (
                <Field label={z.channelRight === undefined ? 'Source' : 'Left'}>
                  <select
                    aria-label="First sample channel"
                    value={z.channel}
                    onChange={(e) =>
                      set((v) => setChannels(v, asset.channels, +e.target.value, z.channelRight))
                    }
                  >
                    {Array.from({ length: asset.channels }, (_, i) => (
                      <option key={i} value={i} disabled={i === z.channelRight}>
                        {i + 1}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {z.channelRight !== undefined && (
                <Field label="Right">
                  <select
                    aria-label="Second sample channel"
                    value={z.channelRight}
                    onChange={(e) => set((v) => setChannels(v, asset.channels, z.channel, +e.target.value))}
                  >
                    {Array.from({ length: asset.channels }, (_, i) => (
                      <option key={i} value={i} disabled={i === z.channel}>
                        {i + 1}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
          )}
          <div className="zone-grid">
            <Field label="Low key">
              <Num
                label="Low pitch"
                value={z.low}
                min={0}
                max={z.high}
                onSet={(n) =>
                  set((v) => {
                    v.low = n
                  })
                }
              />
            </Field>
            <Field label="Root">
              <Num
                label="Sample root pitch"
                value={z.root}
                min={0}
                max={127}
                onSet={(n) =>
                  set((v) => {
                    v.root = n
                  })
                }
              />
            </Field>
            <Field label="High key">
              <Num
                label="High pitch"
                value={z.high}
                min={z.low}
                max={127}
                onSet={(n) =>
                  set((v) => {
                    v.high = n
                  })
                }
              />
            </Field>
            <Field label="Velocity from">
              <Num
                label="Low velocity"
                value={z.minVelocity ?? 1}
                min={0}
                max={z.maxVelocity ?? 127}
                onSet={(n) =>
                  set((v) => {
                    v.minVelocity = n
                  })
                }
              />
            </Field>
            <Field label="Velocity to">
              <Num
                label="High velocity"
                value={z.maxVelocity ?? 127}
                min={z.minVelocity ?? 1}
                max={127}
                onSet={(n) =>
                  set((v) => {
                    v.maxVelocity = n
                  })
                }
              />
            </Field>
            <Field label="Level (dB)">
              <Num
                label="Zone gain"
                value={z.gainDb ?? 0}
                min={-80}
                max={24}
                step={0.1}
                onSet={(n) =>
                  set((v) => {
                    v.gainDb = n
                  })
                }
              />
            </Field>
            <Field label="Choke group">
              <Num
                label="Choke group"
                value={z.group ?? 0}
                min={0}
                max={255}
                onSet={(n) =>
                  set((v) => {
                    v.group = n
                  })
                }
              />
            </Field>
            <Field label="Alternate">
              <Num
                label="Round robin"
                value={z.roundRobin ?? 0}
                min={0}
                max={255}
                onSet={(n) =>
                  set((v) => {
                    v.roundRobin = n
                  })
                }
              />
            </Field>
            <Field label="First frame">
              <Num
                label="Sample start"
                value={z.offset ?? 0}
                min={0}
                max={z.loopStart ?? (z.end ?? asset.frames) - 1}
                onSet={(n) =>
                  set((v) => {
                    v.offset = n
                  })
                }
              />
            </Field>
            <Field label="End frame">
              <Num
                label="Sample end"
                value={z.end ?? asset.frames}
                min={z.loopEnd ?? (z.offset ?? 0) + 1}
                max={asset.frames}
                onSet={(n) =>
                  set((v) => {
                    v.end = n
                  })
                }
              />
            </Field>
            <label>
              <input
                type="checkbox"
                checked={z.loopStart !== undefined}
                onChange={(e) =>
                  set((v) => {
                    if (e.target.checked) {
                      v.loopStart = v.offset ?? 0
                      v.loopEnd = v.end ?? asset.frames
                    } else {
                      delete v.loopStart
                      delete v.loopEnd
                    }
                  })
                }
              />{' '}
              Loop
            </label>
            {z.loopStart !== undefined && z.loopEnd !== undefined && (
              <>
                <Field label="Loop from">
                  <Num
                    label="Start loop"
                    value={z.loopStart}
                    min={z.offset ?? 0}
                    max={z.loopEnd - 1}
                    onSet={(n) =>
                      set((v) => {
                        v.loopStart = n
                      })
                    }
                  />
                </Field>
                <Field label="Loop to">
                  <Num
                    label="Stop loop"
                    value={z.loopEnd}
                    min={z.loopStart + 1}
                    max={z.end ?? asset.frames}
                    onSet={(n) =>
                      set((v) => {
                        v.loopEnd = n
                      })
                    }
                  />
                </Field>
              </>
            )}
          </div>
          <Btn title="Preview sample" onClick={() => play(u, t.id, z.root)}>
            Play {noteName(z.root)}
          </Btn>
        </>
      )}
    </div>
  )
}
function DrumRouting({ u, t }: TrackProps) {
  return (
    <div className="stack">
      <div className="between">
        <h3>Drum outputs</h3>
        <Btn
          title="Create drum buses"
          onClick={() => u.trackEdit(t.id, 'Route drum groups', (d, s) => splitDrumOutputs(s, d))}
        >
          Split to buses
        </Btn>
      </div>
      <p>
        Routed pads feed the selected bus before the kit channel's inserts and level controls. Process them
        independently in the mixer.
      </p>
      <div className="pad-grid">
        {drumPads.map((pad) => (
          <div key={pad.pitch}>
            <Btn title={'Hit ' + pad.name} onClick={() => play(u, t.id, pad.pitch)}>
              {pad.name}
            </Btn>
            <select
              value={t.instrument?.outputs?.[pad.pitch] ?? ''}
              aria-label={'Output for ' + pad.name}
              onChange={(event) =>
                u.trackEdit(t.id, 'Route pad', (d) => {
                  const outs = (d.instrument!.outputs ??= {})
                  if (event.target.value) outs[pad.pitch] = event.target.value
                  else delete outs[pad.pitch]
                })
              }
            >
              <option value="">Kit</option>
              {u.song.tracks
                .filter((v) => v.kind === 'bus')
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name.startsWith(t.name + ' · ') ? b.name.slice(t.name.length + 3) : b.name}
                  </option>
                ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  )
}

function Voice({ u, t, inst, layer }: { inst: Instrument; layer: number } & TrackProps) {
  const converted = runtimeState(inst)
  const metadata = converted === inst ? spec(inst) : undefined
  const change = (key: string, n: number, preview = false) =>
    u.trackEdit(
      t.id,
      'Set instrument ' + key,
      (d) => {
        const part = layer < 0 ? d.instrument! : d.instrument!.layers![layer]
        part.params[key] = n
      },
      preview,
    )
  return (
    <details open={layer < 0}>
      <summary>
        {layer < 0 ? 'Main' : 'Layer ' + (layer + 1)} · {metadata?.name ?? 'Unavailable instrument'}
      </summary>
      {!metadata && (
        <div className="stack">
          <small>
            {converted && converted !== inst
              ? 'Older parameters in use. Upgrade to edit them.'
              : 'This instrument is unavailable. Its state is retained.'}
          </small>
          <Btn title="Resolve instrument" onClick={() => u.open('plugin')}>
            Resolve instrument
          </Btn>
        </div>
      )}
      <div className="voice-grid">
        {Object.entries(metadata?.params ?? {}).map(([key, p]) =>
          key === 'wave' ? (
            <Field key={key} label="Waveform">
              <select value={inst.params[key] ?? p.default} onChange={(e) => change(key, +e.target.value)}>
                {['Sine', 'Saw', 'Pulse', 'Triangle'].map((label, i) => (
                  <option key={label} value={i}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Slider
              key={key}
              u={u}
              label={p.name}
              write={layer < 0 ? { trackId: t.id, param: 'instrument:' + key } : undefined}
              min={p.min}
              max={p.max}
              step={p.step}
              reset={p.default}
              log={p.log}
              unit={p.unit}
              value={inst.params[key] ?? p.default}
              change={(n, b) => change(key, n, b)}
            />
          ),
        )}
      </div>
      {layer >= 0 && (
        <Btn
          title={'Remove layer ' + (layer + 1)}
          onClick={() =>
            u.trackEdit(t.id, 'Remove layer', (d) => {
              d.instrument?.layers?.splice(layer, 1)
            })
          }
        >
          <X />
          Remove layer
        </Btn>
      )}
    </details>
  )
}
function userPresets(u: Studio) {
  const list = preference<Recipe[]>('instrument-library', [])
  return Array.isArray(list)
    ? list.filter(
        (r) =>
          typeof r?.name === 'string' &&
          Array.isArray(r.tags) &&
          r.tags.every((tag) => typeof tag === 'string') &&
          knownPreset(r.instrument, u.project.assets),
      )
    : []
}
export function InstrumentPanel({ u }: Props) {
  const [search, setSearch] = useState(''),
    [presetName, setPresetName] = useState(''),
    [tags, setTags] = useState('')
  const [favorites, setFavorites] = useState(() => [
    ...new Set(
      preference<string[]>('instrument-favorites', [])
        .filter((k) => typeof k === 'string')
        .map((k) => (k === 'mallet' ? 'bright-mallet' : k)),
    ),
  ])
  const [mine, setMine] = useState(() => userPresets(u))
  const [favoriteOnly, setFavoriteOnly] = useState(false),
    [status, setStatus] = useState('')
  const [layer, setLayer] = useState(false)

  const track = u.track
  const t = track?.kind === 'instrument' ? track : undefined
  const inst = t?.instrument
  const touch = useTouchKeys(u, t?.id, 94)
  function choose(p: Recipe) {
    if (!t) {
      const trackId = u.addTrack('instrument', instrumentPresets.includes(p) ? p.id : 'synth')
      if (trackId && !instrumentPresets.includes(p))
        u.trackEdit(trackId, 'Choose instrument', (d) => {
          d.instrument = structuredClone(p.instrument)
        })
    } else {
      u.trackEdit(t.id, layer ? 'Layer instrument' : 'Change instrument', (d) => {
        const voice = structuredClone(p.instrument)
        if (!layer || !d.instrument) d.instrument = voice
        else (d.instrument.layers ??= []).push(voice)
      })
    }
    setStatus((layer ? 'Added layer · ' : 'Selected · ') + p.name)
  }
  function save() {
    if (!inst || !presetName.trim()) return
    const next = {
      id: id(),
      name: presetName.trim(),
      instrument: cleanPreset(inst),
      tags: tags
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    }
    const stored = preference<Recipe[]>('instrument-library', [])
    remember('instrument-library', [next, ...(Array.isArray(stored) ? stored : [])])
    const all = userPresets(u)
    setMine(all)
    setStatus(
      all.some((a) => a.id === next.id)
        ? 'Preset saved in this browser. Sample presets need the same media in the open project.'
        : 'Preset could not be saved.',
    )
    setPresetName('')
  }
  const filtered = [...mine, ...instrumentPresets].filter(
    (p) =>
      (!favoriteOnly || favorites.includes(p.id)) &&
      (p.name + ' ' + p.tags.join(' ') + ' ' + p.instrument.type)
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  return (
    <Dialog u={u} title="Instruments" wide>
      <div className="between">
        <input
          type="search"
          aria-label="Find instrument"
          placeholder="Search sounds or tags"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Btn title="Favorites" active={favoriteOnly} onClick={() => setFavoriteOnly(!favoriteOnly)}>
          <Star />
          Favorites
        </Btn>
        <Btn title="Playable instrument patch" onClick={() => u.open('patch')}>
          Patch
        </Btn>
        {t && (
          <Btn title="Layer next instrument" active={layer} onClick={() => setLayer(!layer)}>
            <Layers />
            Layer
          </Btn>
        )}
      </div>
      <div className="instrument-browser">
        <div className="sound-list">
          {filtered.map((p) => (
            <div key={p.id} className="between">
              <button onClick={() => choose(p)}>
                {p.name}
                <small>
                  {spec(p.instrument)?.category} · {p.tags.join(', ')}
                </small>
              </button>
              <Btn
                title={'Favorite ' + p.name}
                active={favorites.includes(p.id)}
                onClick={() => {
                  const next = favorites.includes(p.id)
                    ? favorites.filter((v) => v !== p.id)
                    : [...favorites, p.id]
                  remember('instrument-favorites', next)
                  setFavorites(next)
                }}
              >
                <Star />
              </Btn>
            </div>
          ))}
          {!filtered.length && <p>No matching instruments.</p>}
          {Object.values(u.project.assets)
            .filter(
              (a) =>
                a.channels > 0 && u.canSample(a.id) && a.name.toLowerCase().includes(search.toLowerCase()),
            )
            .map((a) => (
              <div key={a.id} className="between">
                <button
                  onClick={() =>
                    u.useSample(a.id, () =>
                      choose({
                        name: a.name,
                        id: a.id,
                        tags: [],
                        instrument: makeInstrument('sampler', a.id),
                      }),
                    )
                  }
                >
                  {a.name}
                  <small>Sampler</small>
                </button>
              </div>
            ))}
        </div>
        {t && inst ? (
          <div className="instrument-details stack">
            <h2>{findTrack(u.song, t.id)?.name}</h2>
            <MidiRoute u={u} t={t} />
            {inst.type === 'drums' && <DrumRouting t={t} u={u} />}
            {inst.type === 'sampler' && <Zones t={t} u={u} />}
            <Voice u={u} t={t} inst={inst} key={inst.type} layer={-1} />
            {inst.layers?.map((l, i) => (
              <Voice key={i} u={u} inst={l} t={t} layer={i} />
            ))}
            <div className="flex wrap">
              <input
                value={presetName}
                placeholder="Preset name"
                aria-label="Preset name"
                maxLength={120}
                onChange={(e) => setPresetName(e.target.value)}
              />
              <input
                value={tags}
                aria-label="Preset tags"
                placeholder="Tags, comma separated"
                maxLength={256}
                onChange={(e) => setTags(e.target.value)}
              />
              <Btn title="Save instrument preset" disabled={!presetName.trim()} onClick={save}>
                <Save />
                Save
              </Btn>
            </div>
          </div>
        ) : (
          <p>Choose a sound to create an instrument track.</p>
        )}
      </div>
      {status && <small role="status">{status}</small>}
      {t && (
        <div className="touch-piano">
          {Array.from({ length: 25 }, (_, i) => {
            const pitch = 48 + i

            return (
              <button
                aria-label={'Preview ' + noteName(pitch)}
                key={pitch}
                className={noteName(pitch).includes('♯') ? 'black' : ''}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  touch.press(pitch)
                }}
                onPointerUp={() => touch.release(pitch)}
                onPointerCancel={() => touch.release(pitch, true)}
                onClick={(e) => {
                  if (!e.detail) play(u, t.id, pitch)
                }}
              >
                {pitch % 12 === 0 ? noteName(pitch) : ''}
              </button>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}
