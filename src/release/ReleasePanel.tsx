import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Disc3,
  Download,
  FolderOpen,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react'
import { clock } from '../domain'
import { RATE, type Job, type MediaFile } from '../model'
import { Btn, Dialog, Field, Num, TextBox, type Props } from '../ui/common'
import { deliver, reportBlob, requiresPicker, type Receipt } from '../media/delivery'
import { measureMix, type ExportReport } from '../media'
import { download, pickers } from '../session'
import { loadProject } from '../storage'
import { accept, delivery, freshRelease, sequence, statusOf, type Format } from './sequence'
import { maxMasters, validRelease, type Master, type Release } from './state'
import { prepareMaster, readMaster, type Input, type Proposed } from './prepare'
import { bindMasters } from './links'
import './release.css'

const error = (e: unknown) => (e instanceof Error ? e.message : String(e))
const number = (v?: number, plus = 0) =>
  typeof v === 'number' && Number.isFinite(v) ? (v + plus).toFixed(1) : '—'
const kib = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MiB' : Math.ceil(n / 1024) + ' KiB')
type Candidate = Proposed & { replace?: string }
const single = (track: Master) => ({
  items: [{ ...track, spacing: 0 }],
  title: track.title,
  artist: track.artist,
})

export function ReleasePanel({ u }: Props) {
  const source = u.song,
    assets = u.project.assets
  // Recovery keeps every revision byte identical until the journal is acknowledged.
  const owner = u.project.id
  const release = useMemo(
    () => (source.release ? bindMasters(source.release, owner) : freshRelease(source)),
    [source, owner],
  )
  const [view, show] = useState<'songs' | 'deliver'>('songs')
  const [current, select] = useState('')
  const [candidate, stage] = useState<Candidate>()
  const [format, settings] = useState<Format>({ bits: 24, rate: 48000, dither: true, split: false })
  const [issue, warn] = useState('')
  const [info, note] = useState('')
  const [pending, start] = useState('')
  const [progress, advance] = useState(0)
  const [selected, origin] = useState('working')
  const [measurement, measure] = useState<{ release: Release; rate: number; report: ExportReport }>()
  const [receipt, finished] = useState<Receipt>()
  const [states, updateStates] = useState<ReadonlyMap<string, string>>(new Map())
  const controller = useRef<AbortController>(undefined)
  const browse = useRef<HTMLInputElement>(null)
  const checkingFile = useRef<Master>(undefined)
  const status =
    measurement?.release === release && measurement.rate === format.rate ? measurement.report : undefined
  const playing = u.pairOwner === 'release'
  const busy =
    !!pending ||
    u.files.readOnly ||
    u.timingLocked ||
    u.stretches.busy ||
    (!!u.audition && !playing) ||
    u.writer.active
  const hear = !!globalThis.AudioWorkletNode
  const stop = () => u.endAudition('release')
  useEffect(
    () => () => {
      controller.current?.abort()
      u.endAudition('release')
    },
    [u],
  )

  const { programme, invalid } = useMemo(() => {
    if (!release.items.length) return {}
    try {
      return { programme: sequence(release, assets) }
    } catch (e) {
      return { invalid: error(e) }
    }
  }, [release, assets])
  const { plan, problem } = useMemo(() => {
    if (!programme) return {}
    try {
      return { plan: delivery(release, programme, format) }
    } catch (e) {
      return { problem: error(e) }
    }
  }, [programme, release, format])
  const previous = release.items.find((t) => t.id === candidate?.replace)
  const preview = useMemo(() => {
    if (!candidate) return
    const item = previous ? { ...candidate.item, gainDb: previous.gainDb } : candidate.item
    const all = { ...assets, [candidate.file.asset.id]: candidate.file.asset }
    const b = sequence(single(item), all)
    const a = previous ? sequence(single(previous), all) : b
    const additional = Object.hasOwn(u.sources, item.assetId)
      ? undefined
      : { [item.assetId]: candidate.file.pcm }
    return { a: a.song, b: b.song, end: Math.max(a.length, b.length), additional }
  }, [candidate, previous, assets, u.sources])
  const active = release.items.find((t) => t.id === current) ?? release.items[0]
  const focus = active ? release.items.indexOf(active) : -1
  const position = programme?.index[focus]

  const change = (next: Release, label: string, files: MediaFile[] = []) => {
    stop()
    if (busy) return false
    warn('')
    note('')
    finished(undefined)
    try {
      const all = { ...assets, ...Object.fromEntries(files.map((f) => [f.asset.id, f.asset])) }
      if (!validRelease(next, all)) throw Error('Check master names, levels, media and source timing.')
      if (next.items.length) sequence(next, all)
      const before = u.project.head
      u.edit(
        label,
        (draft) => {
          draft.release = next
        },
        files,
      )
      if (u.project.head === before)
        throw Error('The release could not be saved. Check the project permissions.')
      return true
    } catch (e) {
      warn(error(e))
      return false
    }
  }
  const update = (patch: Partial<Master>) =>
    change(
      { ...release, items: release.items.map((t) => (t.id === active.id ? { ...t, ...patch } : t)) },
      'Edit album track',
    )
  const move = (index: number) => {
    const items = release.items.slice()
    items.splice(index, 0, ...items.splice(focus, 1))
    if (change({ ...release, items }, 'Reorder album')) select(active.id)
  }
  const run = async (label: string, work: (job: Job) => Promise<void>) => {
    if (controller.current || busy) return
    stop()
    warn('')
    note('')
    start(label)
    advance(0)
    finished(undefined)
    const c = (controller.current = new AbortController())
    const { signal } = c
    try {
      await work({
        signal,
        progress: (f) => {
          if (!signal.aborted) advance(f)
        },
      })
    } catch (e) {
      if (!signal.aborted && (e as Error)?.name !== 'AbortError') warn(error(e))
    } finally {
      if (controller.current === c) {
        controller.current = undefined
        start('')
      }
    }
  }
  const prepare = (input: Input, replacing?: Master) =>
    void run('Printing and measuring the mix', async (job) => {
      const next = await prepareMaster(u, input, release.artist, job, replacing?.link?.project)
      job.signal?.throwIfAborted()
      stage({ ...next, replace: replacing?.id })
    })
  const chooseSource = (replacing?: Master) => {
    checkingFile.current = replacing
    browse.current?.click()
  }
  const open = (file: File) => {
    const target = checkingFile.current
    checkingFile.current = undefined
    if (/\.mixelry$/i.test(file.name)) prepare({ kind: 'file', file }, target)
    else if (target) warn('Select the matching .mixelry project to review an update.')
    else
      void run('Measuring the master', async (job) => {
        const next = await readMaster(file, release.artist, job)
        job.signal?.throwIfAborted()
        stage(next)
      })
  }
  const approve = () => {
    if (!candidate) return
    try {
      const next = accept(release, candidate.item, candidate.replace)
      if (
        !change(
          next,
          candidate.replace ? 'Update approved master' : 'Add approved master',
          u.sources[candidate.item.assetId] ? [] : [candidate.file],
        )
      )
        return
      select(candidate.replace ?? candidate.item.id)
      updateStates(new Map())
      note(
        candidate.replace
          ? 'Master updated. Undo restores the previous audio.'
          : 'Approved master saved in the release.',
      )
      stage(undefined)
    } catch (e) {
      warn(error(e))
    }
  }
  const refresh = () =>
    void run('Checking linked versions', async (job) => {
      const changes = new Map<string, string>()
      const ids = [
        ...new Set(
          release.items.flatMap((t) =>
            t.link && !t.link.portable && t.link.project !== u.project.id ? [t.link.project] : [],
          ),
        ),
      ]
      for (const [i, key] of ids.entries()) {
        job.signal?.throwIfAborted()
        const references = release.items.filter((t) => t.link?.project === key && !t.link.portable)
        try {
          const read = await loadProject(key)
          for (const t of references) changes.set(t.id, statusOf(t, read.project))
        } catch {
          for (const t of references) changes.set(t.id, 'Source unavailable')
        }
        job.progress?.((i + 1) / ids.length)
      }
      job.signal?.throwIfAborted()
      updateStates(changes)
      note('Source check complete. Approved masters have not changed.')
    })
  const labelOf = (t: Master) =>
    t.link?.portable
      ? 'Portable source'
      : t.link?.project === u.project.id
        ? statusOf(t, u.project)
        : (states.get(t.id) ?? (t.link ? 'Check source' : 'Audio file'))
  const compare = (mode: 'a' | 'b') =>
    void u.run(async () => {
      if (!preview || busy) return
      await u.auditionPair(
        preview.a,
        preview.b,
        mode,
        0,
        { start: 0, end: preview.end },
        'release',
        preview.additional,
      )
    })
  const listen = (transition: boolean) =>
    void u.run(async () => {
      if (!programme || !position || busy) return
      const a = programme.song
      const begin = transition ? Math.max(0, position.start - RATE * 2) : position.start
      const end = transition
        ? Math.min(programme.length, position.start + position.overlap + RATE * 3)
        : programme.length
      await u.auditionPair(a, a, 'a', 0, { start: begin, end }, 'release')
    })
  const analyze = () =>
    void run('Measuring the full release', async (job) => {
      if (!programme) return
      const report = await measureMix(
        programme.song,
        u.sources,
        { format: 'wav', channels: 2, bits: 32, tail: false, rate: format.rate },
        job,
      )
      job.signal?.throwIfAborted()
      measure({ report, release, rate: format.rate })
    })
  const exportFiles = (direct: boolean) =>
    void run('Rendering the release', async (job) => {
      if (!programme || !plan) return
      const destination = direct
        ? await pickers.showSaveFilePicker?.({ suggestedName: plan.plan.name })
        : undefined
      const result = await deliver(
        plan.plan,
        programme.song,
        u.sources,
        u.revision.id,
        plan.settings,
        job,
        destination,
      )
      if (result.blob) download(result.blob, plan.plan.name)
      finished(result.receipt)
    })
  const changeFormat = (patch: Partial<Format>) => {
    finished(undefined)
    settings({ ...format, ...patch })
  }
  const fromCurrent = selected === 'working' || selected.startsWith('version:')
  const atLimit = release.items.length >= maxMasters
  const checks = release.items.filter(
    (t) => t.link && !t.link.portable && t.link.project !== u.project.id,
  ).length
  const readOnly = !!u.files.readOnly
  return (
    <Dialog
      title="Album mastering"
      u={u}
      wide
      footer={
        <div className="release-footer">
          {pending ? (
            <>
              <progress aria-label={pending} max={1} value={progress} />
              <Btn title="Cancel" onClick={() => controller.current?.abort()}>
                Cancel
              </Btn>
            </>
          ) : candidate ? (
            <>
              <Btn
                title="Keep existing release"
                onClick={() => {
                  stop()
                  stage(undefined)
                  warn('')
                }}
              >
                Keep existing release
              </Btn>
              <Btn
                title={previous ? 'Approve update' : 'Add to release'}
                className="primary"
                disabled={busy}
                onClick={approve}
              >
                <Check />
                {previous ? 'Approve update' : 'Add to release'}
              </Btn>
            </>
          ) : (
            <>
              <span>
                {release.items.length} / {maxMasters} · {programme ? clock(programme.length) : 'No sequence'}
              </span>
              {playing && (
                <Btn title="Stop preview" onClick={stop}>
                  <Square />
                  Stop preview
                </Btn>
              )}
              {view === 'songs' ? (
                <Btn
                  title="Review delivery"
                  className="primary"
                  disabled={!programme}
                  onClick={() => {
                    stop()
                    show('deliver')
                  }}
                >
                  Review delivery
                </Btn>
              ) : (
                <>
                  <Btn title="Back to songs" onClick={() => show('songs')}>
                    Back to songs
                  </Btn>
                  {pickers.showSaveFilePicker && (
                    <Btn title="Save release as" disabled={!plan || busy} onClick={() => exportFiles(true)}>
                      <FolderOpen />
                      Save release as
                    </Btn>
                  )}
                  <Btn
                    title="Download release"
                    className="primary"
                    disabled={!plan || busy || requiresPicker(plan.plan)}
                    onClick={() => exportFiles(false)}
                  >
                    <Download />
                    Download release
                  </Btn>
                </>
              )}
            </>
          )}
        </div>
      }
    >
      <div className="release-app">
        <input
          type="file"
          aria-label="Album source file"
          hidden
          ref={browse}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) open(f)
          }}
        />
        {(issue || invalid || readOnly) && (
          <p className="release-warning" role="alert">
            {issue || invalid || u.files.readOnlyReason}
          </p>
        )}
        {info && (
          <p className="release-info" role="status">
            {info}
          </p>
        )}
        {pending ? (
          <p role="status">{pending}…</p>
        ) : candidate ? (
          <section>
            <h3>{previous ? 'Review a replacement' : 'Review master'}</h3>
            <strong>{candidate.item.title}</strong>
            <div className="release-stats">
              <span>
                {clock(Math.round((candidate.file.asset.frames * RATE) / candidate.file.asset.rate))}
              </span>
              <span>{number(candidate.item.loudness)} LUFS</span>
              <span>{number(candidate.item.truePeak)} dBTP</span>
              <span>
                {candidate.file.asset.rate / 1000} kHz · {kib(candidate.file.asset.size)}
              </span>
            </div>
            {candidate.notice && <p className="release-warning">{candidate.notice}</p>}
            {candidate.item.link && (
              <small>
                Source revision {candidate.item.link.revision.slice(0, 8)} · an independent 32-bit float
                master is kept in this project when approved.
              </small>
            )}
            {previous && (
              <p>
                Replaces “{previous.title}” · {number(previous.loudness)} LUFS. Existing name, artist, spacing
                and level will stay in place.
              </p>
            )}
            {hear && (
              <div className="release-buttons">
                {previous && (
                  <Btn
                    title="Play approved"
                    onClick={() => compare('a')}
                    active={playing && u.auditionMode === 'a'}
                  >
                    <Play />
                    Play approved
                  </Btn>
                )}
                <Btn
                  title="Play candidate"
                  onClick={() => compare('b')}
                  active={playing && u.auditionMode === 'b'}
                >
                  <Play />
                  Play candidate
                </Btn>
                {playing && (
                  <Btn title="Stop preview" onClick={stop}>
                    <Square />
                    Stop preview
                  </Btn>
                )}
              </div>
            )}
          </section>
        ) : view === 'songs' ? (
          <>
            <div className="release-line">
              <Field label="Album title">
                <TextBox
                  label="Album title"
                  value={release.title}
                  onSet={(value) => change({ ...release, title: value }, 'Rename release')}
                />
              </Field>
              <Field label="Album artist">
                <TextBox
                  label="Album artist"
                  value={release.artist}
                  onSet={(value) => change({ ...release, artist: value }, 'Edit album artist')}
                />
              </Field>
            </div>
            <div className="release-line">
              <Field label="Add a mix">
                <select aria-label="Mix source" value={selected} onChange={(e) => origin(e.target.value)}>
                  <option value="working">Current mix</option>
                  {u.project.revisions
                    .filter((r) => r.snapshot && r.id !== u.project.head)
                    .reverse()
                    .map((r) => (
                      <option key={r.id} value={'version:' + r.id}>
                        Version · {r.snapshot}
                      </option>
                    ))}
                  {u.files.recent
                    .filter((r) => r.id !== u.project.id)
                    .map((r) => (
                      <option key={r.id} value={'recent:' + r.id}>
                        Project · {r.name}
                      </option>
                    ))}
                </select>
              </Field>
              <Btn
                title="Prepare master"
                disabled={busy || atLimit}
                onClick={() =>
                  prepare(
                    fromCurrent
                      ? {
                          kind: 'session',
                          revision: selected === 'working' ? u.project.head : selected.slice(8),
                        }
                      : { kind: 'recent', project: selected.slice(7) },
                  )
                }
              >
                <Disc3 /> Prepare master
              </Btn>
              <Btn title="Choose audio or project" disabled={busy || atLimit} onClick={() => chooseSource()}>
                <FolderOpen /> Choose audio or project
              </Btn>
            </div>
            {!release.items.length ? (
              <p>
                Start with a mix, a local .mixelry project, or a finished mono or stereo file. Review each
                print before adding it. The working timeline and its master strip stay independent.
              </p>
            ) : (
              <>
                <div className="release-titles">
                  <h3>Running order</h3>
                  {!!checks && (
                    <Btn title="Check source mixes" onClick={refresh} disabled={busy}>
                      <RefreshCw /> Check source mixes
                    </Btn>
                  )}
                </div>
                <div className="release-list" aria-label="Approved masters" role="group">
                  {release.items.map((t, i) => (
                    <button
                      type="button"
                      key={t.id}
                      aria-pressed={t === active}
                      onClick={() => {
                        stop()
                        select(t.id)
                        note('')
                        warn('')
                      }}
                    >
                      <span>{String(i + 1).padStart(2, '0')}</span>
                      <span>
                        <b>{t.title}</b>
                        <small>
                          {labelOf(t)}
                          {t.link ? ' · ' + t.link.revision.slice(0, 8) : ''}
                        </small>
                      </span>
                      <span>
                        {number(t.loudness, t.gainDb)} LUFS<small>{number(t.truePeak, t.gainDb)} dBTP</small>
                      </span>
                      <span>
                        {clock(programme?.index[i]?.start ?? 0)}
                        <small>
                          {clock(Math.round((assets[t.assetId].frames * RATE) / assets[t.assetId].rate))} long
                        </small>
                      </span>
                    </button>
                  ))}
                </div>
                <small>
                  Track levels include trim, before fades. Check the entire release for loudness and peaks
                  across joins.
                </small>
                {active && (
                  <section>
                    <div className="release-line">
                      <Field label="Song title">
                        <TextBox
                          label="Song title"
                          value={active.title}
                          onSet={(title) => update({ title })}
                        />
                      </Field>
                      <Field label="Song artist">
                        <TextBox
                          label="Song artist"
                          value={active.artist}
                          onSet={(artist) => update({ artist })}
                        />
                      </Field>
                      <Field label="Level (dB)">
                        <Num
                          label="Song level"
                          value={active.gainDb}
                          min={-60}
                          max={12}
                          step={0.1}
                          onSet={(gainDb) => update({ gainDb })}
                        />
                      </Field>
                      {focus > 0 && (
                        <Field label="Gap or overlap (ms)">
                          <Num
                            label="Gap or overlap (ms)"
                            min={-60000}
                            max={60000}
                            value={active.spacing / 48}
                            step={0.001}
                            onSet={(v) => update({ spacing: Math.round(v * 48) })}
                          />
                        </Field>
                      )}
                    </div>
                    <small>
                      {focus > 0
                        ? 'Negative spacing crossfades into this song. Positive spacing adds silence. '
                        : ''}
                      Approved audio stays in the project even if the source is unavailable.
                    </small>
                    <div className="release-buttons">
                      {hear && (
                        <>
                          <Btn title="Play from song" onClick={() => listen(false)}>
                            <Play />
                            Play from song
                          </Btn>
                          {focus > 0 && (
                            <Btn title="Check transition" onClick={() => listen(true)}>
                              Check transition
                            </Btn>
                          )}
                        </>
                      )}
                      <Btn
                        title="Move song up"
                        disabled={busy || focus === 0}
                        onClick={() => move(focus - 1)}
                      >
                        <ArrowUp />
                      </Btn>
                      <Btn
                        title="Move song down"
                        disabled={busy || focus + 1 === release.items.length}
                        onClick={() => move(focus + 1)}
                      >
                        <ArrowDown />
                      </Btn>
                      {active.link && (
                        <Btn
                          title="Review new mix"
                          disabled={busy}
                          onClick={() => {
                            const link = active.link!
                            if (
                              link.portable ||
                              (!u.files.recent.some((p) => p.id === link.project) &&
                                link.project !== u.project.id)
                            )
                              return chooseSource(active)
                            prepare(
                              link.project === u.project.id
                                ? { kind: 'session', revision: u.project.head }
                                : { kind: 'recent', project: link.project },
                              active,
                            )
                          }}
                        >
                          <RefreshCw />
                          Review new mix
                        </Btn>
                      )}
                      <Btn
                        title="Remove song"
                        disabled={busy}
                        onClick={() =>
                          change(
                            { ...release, items: release.items.filter((t) => t !== active) },
                            'Remove song from release',
                          )
                        }
                      >
                        <Trash2 />
                        Remove song
                      </Btn>
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <h3>Delivery · {release.title}</h3>
            <div className="release-line">
              <Field label="Output">
                <select
                  aria-label="Release output"
                  value={format.split ? 'split' : 'continuous'}
                  onChange={(e) => changeFormat({ split: e.target.value === 'split' })}
                >
                  <option value="continuous">Continuous WAV + CUE</option>
                  <option value="split">Indexed WAV files</option>
                </select>
              </Field>
              <Field label="Sample rate">
                <select
                  aria-label="Release sample rate"
                  value={format.rate}
                  onChange={(e) => changeFormat({ rate: +e.target.value })}
                >
                  {[44100, 48000, 88200, 96000].map((rate) => (
                    <option key={rate} value={rate}>
                      {rate / 1000} kHz
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Depth">
                <select
                  aria-label="Release depth"
                  value={format.bits}
                  onChange={(e) => changeFormat({ bits: +e.target.value as Format['bits'] })}
                >
                  <option value={16}>16-bit</option>
                  <option value={24}>24-bit</option>
                  <option value={32}>32-bit float</option>
                </select>
              </Field>
              {format.bits !== 32 && (
                <label>
                  <input
                    type="checkbox"
                    checked={format.dither}
                    onChange={(e) => changeFormat({ dither: e.target.checked })}
                  />{' '}
                  TPDF dither
                </label>
              )}
            </div>
            <p>
              Each song starts at its index. Silence before a song ends the preceding file. Overlaps begin at
              the incoming song’s first frame. CUE time is rounded to 1/75 second. WAV indexes stay
              sample-aligned.
            </p>
            <div className="release-index">
              {programme?.index.map((r, i) => (
                <div key={r.item.id}>
                  <span>
                    {i + 1}. {r.item.title}
                  </span>
                  <span>{clock(r.start)}</span>
                  <span>{Math.round((r.start * format.rate) / RATE)} fr</span>
                </div>
              ))}
            </div>
            <Btn title="Measure release" onClick={analyze} disabled={!programme || busy}>
              Measure release
            </Btn>
            {status && (
              <div className="release-stats">
                <span>{number(status.lufs)} LUFS</span>
                <span>{number(status.truePeakDb)} dBTP</span>
                <span>{number(status.rangeLu)} LU range</span>
                {status.truePeakDb > 0 && (
                  <span className="release-warning">Over 0 dBTP. Reduce levels before integer delivery.</span>
                )}
              </div>
            )}
            {plan && (
              <small>
                {plan.plan.name} · about {kib(plan.plan.bytes)}. Master inserts are already in the approved
                prints.
              </small>
            )}
            {problem && (
              <p role="alert" className="release-warning">
                {problem}
              </p>
            )}
            {plan && requiresPicker(plan.plan) && (
              <p className="release-warning">
                {pickers.showSaveFilePicker
                  ? 'Use Save release as to stream this large delivery.'
                  : 'Choose a lower rate or shorter sequence.'}
              </p>
            )}
            {receipt && (
              <div className="release-buttons">
                <strong role="status">
                  {receipt.saved ? 'Saved' : 'Download requested'} · {receipt.files.length}{' '}
                  {receipt.files.length === 1 ? 'print' : 'prints'}
                </strong>
                <Btn
                  title="Download report"
                  onClick={() => download(reportBlob(receipt), receipt.name + '.json')}
                >
                  Download report
                </Btn>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
