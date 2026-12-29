import { useEffect, useRef, useState } from 'react'
import { Copy, Download, Headphones, Pause, Plus, Trash2 } from 'lucide-react'
import { audioClip, cleanName, extent, id, newTrack, songTemplate } from '../domain'
import { download, pickers } from '../session'
import { Btn, Dialog, Field, Num, TextBox, type Props } from '../ui/common'
import {
  layoutKeys,
  layouts,
  objectLayouts,
  PROFILE_LIMIT,
  speakers,
  validateSpatial,
  type Layout,
  type SpatialProfile,
  type Speaker,
} from './model'
import { Meters } from './Meters'
import { Objects } from './Objects'
import { inputs, nativeMap, Routes, TrackSelect, type Edit } from './Routes'
import { spatialJob } from './job'
import type { SpatialReport, SpatialRequest } from './render'
import './spatial.css'

const layoutName: Record<Layout, string> = {
  quad: 'Quad',
  '5.1': '5.1 · Back',
  '5.1(side)': '5.1 · Side',
  '7.1': '7.1',
  '5.1.4': '5.1.4',
  '7.1.4': '7.1.4',
}

async function listen(u: Props['u'], result: SpatialReport) {
  if (u.pairOwner === 'spatial') return u.endAudition('spatial')
  const pcm = result.preview
  if (!pcm || result.fold.some((v) => v.truePeak > 1)) return
  const assetId = id()
  const a = songTemplate('Spatial fold-down')
  const t = newTrack('audio', 'Fold-down')
  const start = Math.round((result.start * a.rate) / result.rate)
  const clip = audioClip(
    {
      id: assetId,
      channels: 2,
      rate: result.rate,
      frames: result.frames,
      name: 'Fold-down',
      size: result.frames * 8,
      codec: 'Float PCM',
    },
    start,
  )
  clip.fadeIn = clip.fadeOut = Math.min(240, Math.floor(clip.length / 8))
  t.clips = [clip]
  a.tracks = [t]
  // The same temporary session on both legs requests a single isolated
  // graph. The original master and all project sends stay outside it.
  await u.auditionPair(a, a, 'b', 0, { start, end: start + clip.length }, 'spatial', { [assetId]: pcm })
}

export function SpatialPanel({ u }: Props) {
  const song = u.song
  const profiles = song.spatial ?? []
  const [choice, setChoice] = useState<string | undefined>(profiles[0]?.id)
  const [creating, setCreating] = useState(!profiles.length)
  const selected = profiles.find((p) => p.id === choice) ?? profiles[0]
  const profile = creating ? undefined : selected
  const [layout, setLayout] = useState<Layout>('5.1')
  const activeLayout = profile?.layout ?? layout
  const supportsADM = objectLayouts.includes(activeLayout)
  const [objects, setObjects] = useState(false)
  const order: readonly Speaker[] = layouts[activeLayout]
  const [dest, setDest] = useState<Speaker>('FL')
  const speaker = order.includes(dest) ? dest : order[0]
  const list = inputs(u)
  const [trackId, setTrackId] = useState(u.track?.id)
  const source = list.find((v) => v.track.id === trackId) ?? list[1] ?? list[0]
  const [scope, setScope] = useState<'song' | 'loop' | 'range'>(u.range ? 'range' : 'song')
  const range = scope === 'loop' ? song.loop : scope === 'range' ? u.range : undefined
  const span = range ?? { start: 0, end: extent(song) }
  const excerpt = span.end - span.start > 120 * song.rate
  const [tail, setTail] = useState(!u.range)
  const [rate, setRate] = useState(song.rate)
  const [bits, setBits] = useState<24 | 32>(32)
  const [dither, setDither] = useState(false)
  const [direct, setDirect] = useState(false)
  const [summary, setSummary] = useState<{ result: SpatialReport; label: string; owner: typeof song }>()
  const result = summary?.owner === song ? summary.result : undefined
  const [error, setError] = useState('')
  const task = useRef<AbortController | undefined>(undefined)
  const active = u.pairOwner === 'spatial'
  const busy =
    !!u.job ||
    u.capture.busy ||
    u.midi.recording ||
    u.live.recording ||
    u.live.capturing ||
    !!(u.audition && !active)
  const stop = () => u.endAudition('spatial')
  useEffect(
    () => () => {
      task.current?.abort()
      task.current = undefined
      u.endAudition('spatial')
    },
    [u, song, profile?.id, u.panel],
  )
  const playing = u.playing
  const wasPlaying = useRef(false)
  useEffect(() => {
    if (active && wasPlaying.current && !playing) u.endAudition('spatial')
    wasPlaying.current = active && playing
  }, [u, playing, active])
  function reset() {
    stop()
    setSummary(undefined)
    setError('')
  }
  function choose(key?: string) {
    reset()
    setChoice(key)
    setCreating(!key)
    setDest('FL')
    setObjects(false)
  }
  function add(mode: 'pair' | 'native' | 'blank' | 'copy') {
    reset()
    if (!u.writable()) return
    const p: SpatialProfile = {
      id: id(),
      name: layoutName[layout] + ' bed',
      layout,
      foldGainDb: -12,
      routes: [],
    }
    if (mode === 'copy' && profile) {
      Object.assign(p, structuredClone(profile), { id: p.id, name: profile.name.slice(0, 75) + ' copy' })
    } else if (mode === 'pair') {
      p.routes = [
        { id: id(), trackId: song.master.id, signal: 'left', to: 'FL', gainDb: 0 },
        { id: id(), trackId: song.master.id, signal: 'right', to: 'FR', gainDb: 0 },
      ]
    } else if (mode === 'native') p.routes = nativeMap(source.track.id, order)
    u.edit('Add spatial profile', (s) => {
      ;(s.spatial ??= []).push(p)
      validateSpatial(s)
    })
    choose(p.id)
  }
  function remove() {
    if (
      !profile ||
      !window.confirm('Delete ' + profile.name + ' and its spatial routing? Undo restores this profile.')
    )
      return
    reset()
    if (!u.writable()) return
    u.edit('Delete spatial profile', (s) => {
      s.spatial = s.spatial?.filter((p) => p.id !== profile.id)
      if (!s.spatial?.length) delete s.spatial
    })
    choose(u.song.spatial?.[0]?.id)
  }
  const edit: Edit = (label, apply) => {
    if (!profile || busy) return
    reset()
    u.edit(label, (s) => {
      const p = s.spatial?.find((v) => v.id === profile.id)
      if (!p) return
      apply(p)
      validateSpatial(s)
    })
  }
  function fail(e: unknown) {
    if (e instanceof Error && e.name === 'AbortError') return
    setError(e instanceof Error ? e.message : 'Unable to complete the spatial operation.')
  }
  async function run(action: SpatialRequest['action']) {
    if (!profile || busy || task.current) return
    reset()
    if (scope === 'range' && !range) return setError('Make a time selection first.')
    const controller = new AbortController()
    task.current = controller
    const adm = action === 'adm'
    const fold = action === 'fold'
    const file = action === 'bed' || adm || fold
    const name =
      cleanName(song.name + ' - ' + profile.name + ' - ' + profile.layout) +
      (adm ? ' - ADM' : fold ? ' - Stereo fold' : '') +
      '.wav'
    const request: SpatialRequest = {
      action,
      profileId: profile.id,
      range,
      tail,
      rate: adm ? 48000 : rate,
      bits: adm ? 24 : bits,
      dither: (bits === 24 || adm) && dither,
    }
    if (action === 'monitor' && excerpt) {
      const start = u.position >= span.start && u.position < span.end ? Math.round(u.position) : span.start
      request.range = { start, end: Math.min(span.end, start + 30 * song.rate) }
      request.tail = false
    }
    const title = adm
      ? 'Rendering ADM BW64'
      : fold
        ? 'Printing stereo fold-down'
        : action === 'bed'
          ? 'Rendering speaker bed'
          : action === 'monitor'
            ? 'Preparing fold-down'
            : 'Measuring speaker levels'
    try {
      await u.work(title, async (job) => {
        const cancel = () => controller.abort()
        job.signal?.addEventListener('abort', cancel, { once: true })
        try {
          controller.signal.throwIfAborted()
          const handle =
            file && direct
              ? await pickers.showSaveFilePicker?.({
                  suggestedName: name,
                  types: [{ description: 'Multichannel WAV', accept: { 'audio/wav': ['.wav'] } }],
                })
              : undefined
          controller.signal.throwIfAborted()
          const { blob, ...report } = await spatialJob(
            song,
            u.sources,
            request,
            { ...job, signal: controller.signal },
            handle,
          )
          controller.signal.throwIfAborted()
          if (blob) download(blob, name)
          const label = adm
            ? handle
              ? 'Saved ADM BW64'
              : 'ADM BW64 download prepared'
            : fold
              ? handle
                ? 'Saved stereo fold'
                : 'Stereo fold download prepared'
              : action === 'bed'
                ? handle
                  ? 'Saved bed'
                  : 'Download prepared'
                : action === 'monitor'
                  ? 'Fold-down ready'
                  : 'Measured'
          setSummary({ result: report, label, owner: song })
        } catch (e) {
          fail(e)
        } finally {
          job.signal?.removeEventListener('abort', cancel)
        }
      })
    } finally {
      if (task.current === controller) task.current = undefined
    }
  }
  const canAdd = profiles.length < PROFILE_LIMIT
  const sourceSelect = (
    <TrackSelect label="New send source" list={list} value={source.track.id} onChange={setTrackId} />
  )
  return (
    <Dialog
      u={u}
      wide
      title="Spatial audio"
      footer={
        profile && (
          <div className="sp-footer">
            {error && (
              <p role="alert" className="sp-alert">
                {error}
              </p>
            )}
            {result && (
              <div className="sp-report" role="status">
                <b>{summary!.label}</b>
                <span>
                  {result.frames.toLocaleString()} frames · {(result.frames / result.rate).toFixed(3)} s
                  {result.start ? ' from ' + (result.start / result.rate).toFixed(3) + ' s' : ''}
                </span>
                {result.warnings.map((w) => (
                  <span className="sp-alert" key={w}>
                    {w}
                  </span>
                ))}
              </div>
            )}
            <div className="sp-actions">
              {task.current && u.job ? (
                <>
                  <span>
                    {u.job.name} · {Math.round(u.job.progress * 100)}%
                  </span>
                  <Btn title="Cancel spatial render" onClick={() => task.current?.abort()}>
                    Cancel spatial render
                  </Btn>
                </>
              ) : (
                <>
                  <Btn title="Measure channels" disabled={busy} onClick={() => void run('measure')}>
                    Measure channels
                  </Btn>
                  {active || result?.preview ? (
                    <Btn
                      title={active ? 'Stop fold-down' : 'Play fold-down'}
                      active={active}
                      disabled={!active && (busy || !!result?.fold.some((v) => v.truePeak > 1))}
                      onClick={() => void listen(u, result!).catch(fail)}
                    >
                      {active ? <Pause /> : <Headphones />}
                      {active ? 'Stop fold-down' : 'Play fold-down'}
                    </Btn>
                  ) : (
                    <Btn title="Prepare fold-down" disabled={busy} onClick={() => void run('monitor')}>
                      <Headphones /> Prepare fold-down
                    </Btn>
                  )}
                  <Btn title="Save stereo fold-down" disabled={busy} onClick={() => void run('fold')}>
                    <Download />
                  </Btn>
                  <span className="flex" />
                  {pickers.showSaveFilePicker && (
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={direct}
                        onChange={(e) => setDirect(e.target.checked)}
                      />{' '}
                      Direct save
                    </label>
                  )}
                  {supportsADM && (
                    <Btn title="Export ADM BW64" disabled={busy} onClick={() => void run('adm')}>
                      Export ADM BW64
                    </Btn>
                  )}
                  <Btn
                    title="Print speaker bed"
                    disabled={busy}
                    className="primary"
                    onClick={() => void run('bed')}
                  >
                    Print speaker bed
                  </Btn>
                </>
              )}
            </div>
          </div>
        )
      }
    >
      <fieldset className="sp-app" disabled={busy}>
        <div className="sp-profiles">
          <Field label="Spatial profile">
            <select
              aria-label="Spatial profile"
              value={profile?.id ?? ''}
              onChange={(e) => choose(e.target.value)}
            >
              {canAdd && <option value="">New profile…</option>}
              {profiles.map((p, i) => (
                <option value={p.id} key={p.id}>
                  {i + 1} · {p.name}
                </option>
              ))}
            </select>
          </Field>
          {profile ? (
            <>
              <Field label="Profile name">
                <TextBox
                  label="Profile name"
                  value={profile.name}
                  maxLength={80}
                  onSet={(v) => {
                    if (v.trim())
                      edit('Rename spatial profile', (p) => {
                        p.name = v.trim()
                      })
                  }}
                />
              </Field>
              <Btn title="New profile" disabled={!canAdd} onClick={() => choose()}>
                <Plus /> New profile
              </Btn>
              <Btn title="Duplicate profile" disabled={!canAdd} onClick={() => add('copy')}>
                <Copy />
              </Btn>
              <Btn title="Delete profile" onClick={remove}>
                <Trash2 />
              </Btn>
            </>
          ) : (
            <Field label="Speaker layout">
              <select
                aria-label="Speaker layout"
                value={layout}
                onChange={(e) => setLayout(e.target.value as Layout)}
              >
                {layoutKeys.map((k) => (
                  <option key={k} value={k}>
                    {layoutName[k]} · {layouts[k].length} channels
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <div className="sp-columns">
          <Meters
            layout={activeLayout}
            speaker={speaker}
            select={(key) => {
              setDest(key)
              setObjects(false)
            }}
            result={result}
          />
          <div className="sp-main">
            {!profile ? (
              <div className="sp-intro">
                <h3>
                  {layoutName[layout]} · {order.length} speakers
                </h3>
                <p>
                  Build a separate speaker mix for offline delivery. This profile saves with the project. It
                  leaves the live stereo master unchanged.
                </p>
                <Field label="New send source">{sourceSelect}</Field>
                <Btn
                  title="Map media in order"
                  className="primary"
                  disabled={!canAdd || source.count < order.length}
                  onClick={() => add('native')}
                >
                  Map media in order
                </Btn>
                <small>
                  Route the first {order.length} source channels in the order shown. {source.track.name} has{' '}
                  {source.count} available across its active audio clips.
                </small>
                <div className="sp-actions">
                  <Btn title="Route stereo master" disabled={!canAdd} onClick={() => add('pair')}>
                    Route stereo master
                  </Btn>
                  <Btn title="Start empty" disabled={!canAdd} onClick={() => add('blank')}>
                    Start empty
                  </Btn>
                </div>
                <small>Master L/R feeds front left and right. Add the other speaker sends manually.</small>
              </div>
            ) : (
              <>
                <div className="sp-head">
                  <div>
                    <small>
                      {layoutName[activeLayout]} · {order.length} channels
                      {profile.objects?.length
                        ? ' · ' +
                          profile.objects.length +
                          (profile.objects.length === 1 ? ' object' : ' objects')
                        : ''}
                    </small>
                    <h3>{objects && supportsADM ? 'Motion objects' : speakers[speaker][1]}</h3>
                  </div>
                  {supportsADM && (
                    <div className="sp-switch">
                      <Btn title="Bed sends" active={!objects} onClick={() => setObjects(false)}>
                        Bed sends
                      </Btn>
                      <Btn title="Objects" active={objects} onClick={() => setObjects(true)}>
                        Objects
                      </Btn>
                    </div>
                  )}
                  <Field label="New send source">{sourceSelect}</Field>
                </div>
                {objects && supportsADM ? (
                  <Objects
                    key={profile.id}
                    list={list}
                    source={source}
                    edit={edit}
                    profile={profile}
                    size={extent(song)}
                    result={result}
                  />
                ) : (
                  <Routes list={list} source={source} speaker={speaker} edit={edit} profile={profile} />
                )}
                <div className="sp-print">
                  <Field label="Interval">
                    <select
                      aria-label="Interval"
                      value={scope}
                      onChange={(e) => {
                        reset()
                        setScope(e.target.value as typeof scope)
                        setTail(e.target.value === 'song')
                      }}
                    >
                      <option value="song">Full song</option>
                      <option value="loop">Loop</option>
                      <option disabled={!u.range} value="range">
                        Selection
                      </option>
                    </select>
                  </Field>
                  <Field label="WAV rate">
                    <select
                      aria-label="Output sample rate"
                      value={rate}
                      onChange={(e) => {
                        reset()
                        setRate(+e.target.value)
                      }}
                    >
                      {[44100, 48000, 88200, 96000].map((hz) => (
                        <option key={hz} value={hz}>
                          {hz / 1000} kHz
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="WAV depth">
                    <select
                      aria-label="WAV depth"
                      value={bits}
                      onChange={(e) => {
                        reset()
                        setBits(+e.target.value as 24 | 32)
                      }}
                    >
                      <option value="32">32-bit float</option>
                      <option value="24">24-bit PCM</option>
                    </select>
                  </Field>
                  <Field label="Fold dB">
                    <Num
                      label="Fold dB"
                      min={-96}
                      max={0}
                      step={0.5}
                      digits={1}
                      value={profile.foldGainDb}
                      onSet={(v) =>
                        edit('Adjust spatial monitor', (p) => {
                          p.foldGainDb = v
                        })
                      }
                    />
                  </Field>
                </div>
                <div className="sp-actions">
                  <label>
                    <input
                      type="checkbox"
                      checked={tail}
                      onChange={(e) => {
                        reset()
                        setTail(e.target.checked)
                      }}
                    />{' '}
                    Include tails
                  </label>
                  {(bits === 24 || supportsADM) && (
                    <label>
                      <input
                        type="checkbox"
                        checked={dither}
                        onChange={(e) => {
                          reset()
                          setDither(e.target.checked)
                        }}
                      />{' '}
                      Dither 24-bit
                    </label>
                  )}
                  <small>
                    Fold · Stereo without LFE.{' '}
                    {excerpt
                      ? 'Preview up to 30 s from the playhead. Save for full length.'
                      : 'Preview up to 120 s.'}
                  </small>
                  {supportsADM && !objects && <small>ADM · 48 kHz, 24-bit</small>}
                </div>
              </>
            )}
          </div>
        </div>
      </fieldset>
    </Dialog>
  )
}
