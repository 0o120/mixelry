import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  LockKeyhole,
  Mic,
  Play,
  ScanLine,
  X,
} from 'lucide-react'
import { clock, snaps, update } from '../domain'
import { RATE, type AudioClip, type Range, type Song } from '../model'
import { visibleTrack } from '../folders'
import { stop } from '../comp'
import {
  assignedTracks,
  applyTiming,
  kitRange,
  planTiming,
  timingKit,
  type TimingEdit,
} from '../transient-edit'
import {
  mergeDetections,
  placeHits,
  protect,
  timingCuts,
  timingDefaults,
  type Detection,
  type GuideHit,
  type HitSettings,
} from '../transient-guide'
import { scanKit } from '../transient-scan'
import { Btn, Num, type Props } from './common'
import { TransientStrip } from './TransientStrip'
import './transients.css'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const flagged = (h: GuideHit) => h.weak || h.close || h.members.length > 1
const ms = (frames: number) => Math.round((frames * 100000) / RATE) / 100
const fr = (n: number) => Math.round((n * RATE) / 1000)
type EditorProps = Props & { c: AudioClip; close: () => void }
type Prepared = { a: Song; b: Song; edit: TimingEdit; hits: GuideHit[]; cfg: HitSettings }
export function TransientEditor({ u, c, close }: EditorProps) {
  const song = u.song
  const required = useMemo(() => assignedTracks(song, c.id), [song, c.id])
  const bounds = useMemo(() => kitRange(song, c.id), [song, c.id])
  const tracks = song.tracks.filter(
    (t) =>
      required.has(t.id) ||
      (t.kind === 'audio' &&
        visibleTrack(song, t) &&
        t.clips.some(
          (v) => v.kind === 'audio' && !v.muted && v.start < bounds.end && stop(v) > bounds.start,
        )),
  )
  const [extra, setExtra] = useState(() =>
    tracks
      .filter((t) => !required.has(t.id) && t.clips.some((v) => u.selected.includes(v.id)))
      .map((t) => t.id),
  )
  const included = tracks.filter((t) => required.has(t.id) || extra.includes(t.id))
  const [kick, setKick] = useState(
    () => included.find((t) => /kick|bass drum/i.test(t.name))?.id ?? included[0].id,
  )
  const [snare, setSnare] = useState(
    () =>
      included.find((t) => t.id !== kick && /snare/i.test(t.name))?.id ??
      included.find((t) => t.id !== kick)?.id ??
      '',
  )
  const [routing, setRouting] = useState(() => included.length < 2)
  const [selection, setSelection] = useState<Range>()
  const [sensitivity, setSensitivity] = useState(50)
  const [merge, setMerge] = useState(384)
  const [raw, setRaw] = useState<Detection[]>([])
  const [hits, setHits] = useState<GuideHit[]>([])
  const [index, setIndex] = useState(0)
  const [cfg, setCfg] = useState<HitSettings>(timingDefaults)
  const [error, setError] = useState('')
  const [protection, setProtection] = useState<Range>()
  const cached = useRef<Prepared | undefined>(undefined)
  const current = useMemo(() => {
    try {
      return { kit: timingKit(song, c.id, extra, u.sources, selection) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [song, c.id, extra, u.sources, selection])
  const scope = current.kit?.range ?? bounds
  const positions = useMemo(() => placeHits(hits, cfg, u.map), [hits, cfg, u.map])
  const focusIndex = Math.min(index, Math.max(0, hits.length - 1))
  const position = positions[focusIndex]
  const count = positions.filter((p) => p.delta).length
  const protectedCount = positions.filter((p) => p.protected).length
  const limits = positions.filter((p) => p.limited).length
  const duplicates = hits.filter((h) => h.members.length > 1).length
  const weak = hits.filter((h) => h.weak || h.close).length
  const before = u.pairOwner === 'transients'
  const review = useMemo(() => {
    if (!current.kit || !count) return {}
    try {
      const cuts = timingCuts(positions, current.kit.range, cfg, current.kit.lanes)
      const fill = cuts.reduce((sum, v) => sum + v.fill, 0),
        trim = cuts.reduce((sum, v) => sum + v.trim, 0)
      return { cuts, fill, trim }
    } catch (e) {
      return { error: message(e) }
    }
  }, [current, count, positions, cfg])
  const warning = current.error || review.error || error
  const guides = included.filter((t) => t.id === kick || t.id === snare)
  const sourceNames = new Map(tracks.map((t) => [t.id, t.name]))
  const changed = useRef(song)
  useEffect(() => {
    if (changed.current !== song) {
      const prior = changed.current
      changed.current = song
      if (raw.length && included.some((t) => prior.tracks.find((v) => v.id === t.id)?.clips !== t.clips)) {
        setRaw([])
        setHits([])
        setError('A microphone source changed. Scan again before moving hits.')
      }
    }
  }, [song, raw, included])
  useEffect(
    () => () => {
      cached.current = undefined
      u.endAudition('transients')
    },
    [u, song, c.id, u.panel],
  )
  function release() {
    u.endAudition('transients')
    cached.current = undefined
    setError('')
  }
  function reset() {
    release()
    setRaw([])
    setHits([])
    setIndex(0)
  }
  function config(values: Partial<HitSettings>) {
    release()
    setCfg({ ...cfg, ...values })
  }
  function fail(e: unknown) {
    setError(message(e))
    u.warn(e)
  }
  function ready() {
    if (
      u.timingLocked ||
      u.live.open ||
      u.stretches.busy ||
      u.editing ||
      u.writer.active ||
      u.job ||
      (u.audition && !before)
    ) {
      fail('Finish the current edit, recording or preview before changing drum timing.')
      return false
    }
    return true
  }
  function reviewEvents(events: Detection[]) {
    if (!events.length) return fail('No attacks were found. Increase sensitivity or choose another guide.')
    const grouped = mergeDetections(events, merge)
    setRaw(events)
    setHits(grouped)
    setIndex(0)
    setRouting(false)
  }
  function detect(markers = false) {
    if (!ready() || !current.kit) return
    release()
    const kit = current.kit
    if (markers) {
      const events: Detection[] = []
      for (const lane of kit.lanes) {
        if (lane.track.id !== kick && lane.track.id !== snare) continue
        for (const clip of lane.clips)
          for (const frame of clip.hits ?? []) {
            const at = frame + clip.start
            if (at >= scope.start && at < scope.end)
              events.push({ frame: at, track: lane.track.id, strength: 1 })
          }
      }
      return reviewEvents(events)
    }
    void u.work('Detect microphone attacks', async (job) => {
      const result = await scanKit(kit, [kick, snare], sensitivity / 100, song.tempo, u.sources, job)
      job.signal?.throwIfAborted()
      if (u.song !== song) throw Error('The arrangement changed. Detect the hits again.')
      reviewEvents(result)
    })
  }
  function choose(ids: string[]) {
    reset()
    setExtra(ids)
    const selected = tracks.filter((t) => required.has(t.id) || ids.includes(t.id))
    const first = selected.some((t) => t.id === kick) ? kick : selected[0].id
    setKick(first)
    setSnare(
      selected.some((t) => t.id === snare && snare !== first)
        ? snare
        : (selected.find((t) => t.id !== first)?.id ?? ''),
    )
  }
  function selectAll(which: 'clean' | 'all' | 'none') {
    release()
    setHits(hits.map((h) => ({ ...h, selected: which === 'all' || (which === 'clean' && !flagged(h)) })))
  }
  function change(i: number, patch: Partial<GuideHit>) {
    release()
    setIndex(i)
    setHits(hits.map((h, j) => (j === i ? { ...h, ...patch } : h)))
  }
  function focus(i: number) {
    if (!hits[i]) return
    release()
    setIndex(i)
    u.seekVisible(hits[i].frame)
  }
  function hunt() {
    const next = hits.findIndex((v, i) => i > focusIndex && flagged(v))
    focus(next < 0 ? hits.findIndex(flagged) : next)
  }
  function move(i: number, target: number) {
    if (!positions[i]?.protected) change(i, { target, selected: true })
  }
  function plan() {
    if (!current.kit || !count) throw Error('Choose an available group and at least one hit to move.')
    const existing = cached.current
    if (existing && existing.a === u.song && existing.cfg === cfg && existing.hits === hits) return existing
    if (song !== u.song) throw Error('The arrangement changed. Check the selected microphones.')
    const edit = planTiming(song, current.kit, hits, cfg, u.project.assets)
    const b = update(song, (s) => applyTiming(s, edit))
    return (cached.current = { a: song, b, edit, hits, cfg })
  }
  async function listen(mode: 'a' | 'b', single = false) {
    if (!ready()) return
    try {
      const { a, b } = plan()
      const range =
        single && position
          ? {
              start: Math.max(0, Math.min(position.at, position.hit.frame) - RATE * 0.15),
              end: Math.max(position.at, position.hit.frame) + RATE * 0.4,
            }
          : scope
      await u.auditionPair(a, b, mode, 0, range, 'transients')
    } catch (e) {
      fail(e)
    }
  }
  function apply() {
    if (!ready()) return
    try {
      const { edit } = plan()
      release()
      if (!u.writable()) return
      const head = u.project.head
      const moved = edit.positions.find((p) => p.delta)!
      u.edit('Move grouped drum hits', (s) => applyTiming(s, edit))
      if (head === u.project.head) return
      const next = edit.tracks[0]
      const clip = next.clips.find(
        (v) => v.kind === 'audio' && !v.muted && v.start <= moved.at && stop(v) > moved.at,
      )
      u.select(next.id, clip?.id)
      u.alert(
        'Moved ' +
          count +
          ' hits · ' +
          edit.tracks.length +
          ' microphones · ' +
          edit.cuts.length +
          ' shared cuts',
      )
    } catch (e) {
      fail(e)
    }
  }
  const available = !!current.kit && !!count && !review.error
  const canUseMarkers = guides.some((t) =>
    t.clips.some((v) => v.kind === 'audio' && !v.muted && v.hits?.length),
  )
  const maxRight = scope.end - 1
  const selected = position?.hit
  return (
    <section className="drum-edit musical" aria-label="Grouped drum timing">
      <div className="drum-bar">
        <Btn title="Return to Beats" onClick={close}>
          <ArrowLeft /> Beats
        </Btn>
        <strong>Drum timing</strong>
        <Btn
          title="Choose microphone tracks"
          aria-label={'Choose microphone tracks · ' + included.length + ' mics'}
          active={routing}
          onClick={() => {
            release()
            setRouting(!routing)
          }}
        >
          <Mic />
          {included.length} mics
        </Btn>
        <label className="drum-kick">
          Kick
          <select
            aria-label="Kick guide"
            value={kick}
            onChange={(e) => {
              reset()
              if (e.target.value === snare) setSnare(kick)
              setKick(e.target.value)
            }}
          >
            {included.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="drum-snare">
          Snare
          <select
            aria-label="Snare guide"
            value={snare}
            onChange={(e) => {
              reset()
              setSnare(e.target.value)
            }}
          >
            <option value="">Off</option>
            {included
              .filter((t) => t.id !== kick)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Sensitivity{' '}
          <Num
            label="Guide sensitivity"
            value={sensitivity}
            min={0}
            max={100}
            onSet={(n) => {
              reset()
              setSensitivity(n)
            }}
          />
          %
        </label>
        {(u.range || selection) && (
          <label>
            <input
              type="checkbox"
              checked={!!selection}
              onChange={(e) => {
                reset()
                setSelection(e.currentTarget.checked && u.range ? { ...u.range } : undefined)
              }}
            />
            Time selection{' '}
            {selection && (
              <small>
                {clock(selection.start)} – {clock(selection.end)}
              </small>
            )}
          </label>
        )}
        <span className="spacer" />
        {canUseMarkers && (
          <Btn title="Use hits from clip markers" disabled={!current.kit} onClick={() => detect(true)}>
            Use hits
          </Btn>
        )}
        <Btn
          title="Detect hits on the guide microphones"
          className={hits.length ? '' : 'primary'}
          disabled={!current.kit}
          onClick={() => detect()}
        >
          <ScanLine />
          Detect hits
        </Btn>
      </div>
      {routing && (
        <div className="drum-sources">
          <div className="drum-bar">
            <span>
              Include every microphone that should move with the guide. Linked tracks stay together.
            </span>
            <Btn
              title="Include all visible microphones"
              onClick={() => choose(tracks.filter((t) => !required.has(t.id)).map((t) => t.id))}
            >
              Include all
            </Btn>
            <Btn title="Linked only" onClick={() => choose([])}>
              Linked only
            </Btn>
          </div>
          {tracks.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                disabled={required.has(t.id)}
                checked={included.includes(t)}
                aria-label={'Include ' + t.name}
                onChange={(e) =>
                  choose(e.currentTarget.checked ? [...extra, t.id] : extra.filter((v) => v !== t.id))
                }
              />
              <i style={{ background: t.color }} />
              {t.name}
              {t.locked ? (
                <span className="hot">Locked</span>
              ) : required.has(t.id) ? (
                <small>Linked</small>
              ) : null}
            </label>
          ))}
        </div>
      )}
      {!hits.length ? (
        <p className="drum-message">
          Analyze {clock(scope.start)} – {clock(scope.end)} across the selected guides, then review every
          proposed movement. Use a time selection for recordings over 120 seconds.
        </p>
      ) : (
        <>
          <div className="drum-bar drum-options">
            <label>
              Grid
              <select
                aria-label="Drum quantize grid"
                value={cfg.grid}
                onChange={(e) => config({ grid: +e.target.value })}
              >
                {snaps
                  .filter(([v]) => v > 0)
                  .map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Strength{' '}
              <Num
                label="Drum quantize strength"
                value={cfg.strength}
                min={0}
                max={100}
                onSet={(strength) => config({ strength })}
              />
              %
            </label>
            <label>
              Pre-roll{' '}
              <Num
                label="Drum pre-roll ms"
                value={ms(cfg.preRoll)}
                min={0}
                max={500}
                step={0.01}
                onSet={(v) => config({ preRoll: fr(v) })}
              />{' '}
              ms
            </label>
            <label>
              Limit{' '}
              <Num
                label="Maximum drum move ms"
                value={ms(cfg.maxMove)}
                min={0}
                max={500}
                step={0.01}
                onSet={(v) => config({ maxMove: fr(v) })}
              />{' '}
              ms
            </label>
            <label>
              Fade{' '}
              <Num
                label="Drum fade ms"
                value={ms(cfg.fade)}
                min={0}
                max={500}
                step={0.01}
                onSet={(v) => config({ fade: fr(v) })}
              />{' '}
              ms
            </label>
            <select
              aria-label="Drum fade shape"
              value={cfg.curve}
              onChange={(e) => config({ curve: e.target.value as HitSettings['curve'] })}
            >
              <option value="power">Equal power</option>
              <option value="linear">Linear</option>
            </select>
            <label title="Changing the merge interval rebuilds the guide and resets individual targets.">
              Merge{' '}
              <Num
                label="Merge hits within ms"
                value={ms(merge)}
                min={0}
                max={80}
                step={0.01}
                onSet={(n) => {
                  release()
                  setMerge(fr(n))
                  setHits(mergeDetections(raw, fr(n)))
                  setIndex(0)
                }}
              />{' '}
              ms
            </label>
          </div>
          <div className="drum-bar">
            <strong>{hits.length} hits</strong>
            <Btn title="Select all drum hits" onClick={() => selectAll('all')}>
              All
            </Btn>
            <Btn title="Select clear hits only" onClick={() => selectAll('clean')}>
              Clear hits only
            </Btn>
            <Btn title="Select none" onClick={() => selectAll('none')}>
              None
            </Btn>
            <Btn
              title="Next hit for review"
              aria-label={'Next hit for review · ' + duplicates + ' merged · ' + weak + ' uncertain'}
              disabled={!duplicates && !weak}
              onClick={hunt}
            >
              {duplicates} merged · {weak} uncertain
            </Btn>
            <span className="spacer" />
            <span>
              {protectedCount} protected · {limits} limited
            </span>
            <Btn
              title="Protect a drum interval"
              onClick={() => {
                release()
                setProtection(
                  u.range && u.range.start < scope.end && u.range.end > scope.start
                    ? { start: Math.max(u.range.start, scope.start), end: Math.min(u.range.end, scope.end) }
                    : {
                        start: Math.max(scope.start, selected.frame - 480),
                        end: Math.min(scope.end, selected.frame + 481),
                      },
                )
              }}
            >
              <LockKeyhole /> Protect
            </Btn>
          </div>
          {protection && (
            <div className="drum-bar">
              <label>
                From{' '}
                <Num
                  label="Protection start frame"
                  value={protection.start}
                  min={scope.start}
                  max={scope.end - 1}
                  onSet={(start) => setProtection({ ...protection, start })}
                />
              </label>
              <label>
                To{' '}
                <Num
                  label="Protection end frame"
                  value={protection.end}
                  min={scope.start + 1}
                  max={scope.end}
                  onSet={(end) => setProtection({ ...protection, end })}
                />
              </label>
              <Btn
                title="Protect frames"
                onClick={() => {
                  try {
                    config({ protected: protect([...cfg.protected, protection]) })
                    setProtection(undefined)
                  } catch (e) {
                    fail(e)
                  }
                }}
              >
                Protect frames
              </Btn>
              <Btn title="Cancel protection" onClick={() => setProtection(undefined)}>
                <X />
              </Btn>
            </div>
          )}
          {!!cfg.protected.length && (
            <div className="drum-bar">
              {cfg.protected.map((r, i) => (
                <Btn
                  key={i}
                  title={'Remove protected interval ' + (i + 1)}
                  aria-label={'Remove protected interval ' + (i + 1) + ' · ' + r.start + ' – ' + r.end}
                  onClick={() => config({ protected: cfg.protected.filter((v) => v !== r) })}
                >
                  {r.start} – {r.end}
                  <X />
                </Btn>
              ))}
            </div>
          )}
          <TransientStrip
            u={u}
            range={scope}
            positions={positions}
            cfg={cfg}
            kick={kick}
            index={focusIndex}
            move={move}
            focus={focus}
          />
          {selected && (
            <div className="drum-bar">
              <Btn title="Previous drum hit" disabled={!focusIndex} onClick={() => focus(focusIndex - 1)}>
                <ChevronLeft />
              </Btn>
              <strong>
                Hit {focusIndex + 1} / {hits.length}
              </strong>
              <Btn
                title="Next drum hit"
                disabled={focusIndex + 1 === hits.length}
                onClick={() => focus(focusIndex + 1)}
              >
                <ChevronRight />
              </Btn>
              <label>
                <input
                  type="checkbox"
                  aria-label="Move current hit"
                  checked={selected.selected && !position.protected}
                  disabled={position.protected}
                  onChange={(e) => change(focusIndex, { selected: e.target.checked })}
                />
                Move
              </label>
              <select
                aria-label="Reference onset"
                value={selected.frame}
                onChange={(e) => change(focusIndex, { frame: +e.target.value, target: undefined })}
              >
                {selected.members.map((m, i) => (
                  <option value={m.frame} key={i}>
                    {sourceNames.get(m.track)} · {m.frame} fr · {Math.round(100 * m.strength)}%
                  </option>
                ))}
              </select>
              {selected.weak && <span className="drum-flag">Weak</span>}
              {selected.close && <span className="drum-flag">Closely spaced</span>}
              <label>
                Target{' '}
                <Num
                  label="Drum target frame"
                  value={position.at}
                  min={Math.max(scope.start, selected.frame - cfg.maxMove)}
                  max={Math.min(maxRight, selected.frame + cfg.maxMove)}
                  disabled={position.protected}
                  onSet={(v) => move(focusIndex, v)}
                />
              </label>
              <span className={position.limited ? 'drum-flag' : ''}>
                {position.delta > 0 ? '+' : ''}
                {position.delta} fr{position.limited ? ' · limited' : ''}
              </span>
              {selected.target !== undefined && (
                <Btn title="Use grid for this hit" onClick={() => change(focusIndex, { target: undefined })}>
                  Use grid
                </Btn>
              )}
              <Btn
                title="Preview current drum hit"
                disabled={!available}
                onClick={() => void listen('b', true)}
              >
                <Play />
                Hit
              </Btn>
            </div>
          )}
        </>
      )}
      {warning && (
        <div className="drum-warning" role="alert">
          {warning}
        </div>
      )}
      {!!hits.length && (
        <div className="drum-bar drum-commit">
          <span role="status">
            {count} moving · {included.length} tracks
            {!count && (duplicates || weak) && !hits.some((h) => h.selected)
              ? ' · Review merged or uncertain hits, then select what to move.'
              : ''}
            {review.cuts
              ? ' · ' +
                review.cuts.length +
                ' cuts · ' +
                review.fill +
                ' fr fill · ' +
                review.trim +
                ' fr trim'
              : ''}
          </span>
          <span className="spacer" />
          <Btn
            title="Before timing changes"
            disabled={!available}
            active={before && u.auditionMode === 'a'}
            onClick={() => void listen('a')}
          >
            Before
          </Btn>
          <Btn
            title="Preview group timing"
            disabled={!available}
            active={before && u.auditionMode === 'b'}
            onClick={() => void listen('b')}
          >
            <Play />
            Preview
          </Btn>
          {before && (
            <Btn title="Stop timing audition" onClick={release}>
              Stop
            </Btn>
          )}
          <Btn title="Apply timing to group" disabled={!available} className="primary" onClick={apply}>
            <Check />
            Apply timing
          </Btn>
        </div>
      )}
    </section>
  )
}
