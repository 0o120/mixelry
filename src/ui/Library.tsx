import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react'
import { Drum, FolderOpen, Headphones, LibraryBig, Play, Plus, Search, Square, Star, X } from 'lucide-react'
import { Btn, Dialog, Field, Num, TextBox, canvasContext, useSize, type Props } from './common'
import { audioClip, clock, frameRateText } from '../domain'
import { names } from '../notes'
import { RATE, type Entry, type Job } from '../model'
import { catalog, indexFiles, insertItem, installKit, matchPlan, Preview, resolveItem } from '../library'
import {
  audioExtensions,
  catalogAssets,
  isKitAsset,
  hasTag,
  parseTags,
  quickTags,
  removeKit,
  search,
  toggleTag,
  type Filter,
  type LibraryRow,
} from '../library/catalog'
import { directoryIndex } from '../library/directory'
import { Waveform } from './waveform'
import { preference, remember } from '../studio'
import { analyze } from '../analysis/jobs'
import { portion } from '../media/types'
import '../library/library.css'

const DrumKits = lazy(() => import('../library/DrumKits'))
const size = 48
const initial: Filter = { text: '', group: '', stars: 0, favorites: false, ready: false, sort: 'rating' }
const bytes = (n: number) =>
  n >= 1048576 ? (n / 1048576).toFixed(1) + ' MiB' : Math.max(1, Math.round(n / 1024)) + ' KiB'
const failure = (e: unknown) => (e instanceof Error ? e.message : String(e))
const time = (n: number) => (n / 1000).toFixed(2) + ' s'
const count = (n: number, what: string) => n + ' ' + what + (n === 1 ? '' : 's')
const playable = () => typeof globalThis.AudioContext !== 'undefined'
const folder = () =>
  typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype

function Wave({ u, row }: Props & { row: LibraryRow }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const { asset, peaks } = row
  const clip = useMemo(() => audioClip(asset), [asset])
  useEffect(() => {
    const node = canvas.current
    if (!node || !peaks) return
    const g = canvasContext(node, w, h)
    g.fillStyle = '#303b44'
    g.fillRect(0, Math.floor(h / 2), w, 1)
    g.fillStyle = '#90d4c7'
    const steps = peaks.length / 2
    for (let i = 0; i < steps; i++) {
      const x = Math.floor((i * w) / steps)
      const y = ((1 - peaks[i * 2 + 1] / 32767) * h) / 2
      const y2 = ((1 - peaks[i * 2] / 32767) * h) / 2
      if (y2 > y) g.fillRect(x, y, Math.max(1, Math.ceil(w / steps)), Math.max(1, y2 - y))
    }
  }, [peaks, w, h])
  return (
    <div className="library-wave" ref={ref}>
      {peaks ? (
        <canvas ref={canvas} role="img" aria-label={'Indexed waveform for ' + asset.name} />
      ) : (
        <Waveform
          c={clip}
          w={w}
          h={h}
          map={u.map}
          offset={0}
          pps={(w * RATE) / clip.length}
          tint="#90d4c7"
          pcm={u.sources[asset.id]}
        />
      )}
    </div>
  )
}

export function LibraryPanel({ u }: Props) {
  const [page, setPage] = useState(0)
  const [filters, setFilters] = useState<Filter>(initial)
  const [external, setExternal] = useState(false)
  const [kits, setKits] = useState(false)
  const [history, setHistory] = useState(false)
  const [addTo, setAddTo] = useState('Local files')
  const [selected, setSelected] = useState(''),
    [active, setActive] = useState('')
  const [db, setDb] = useState(() => preference<number>('previewVolume', -12))
  const [key, setKey] = useState(false),
    [tempo, setTempo] = useState(false)
  const [report, setReport] = useState(''),
    [issues, setIssues] = useState<string[]>([])
  const [clear, setClear] = useState(false)
  const [preview] = useState(() => new Preview())
  const list = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<AbortController>()
  const pendingLabels = useRef(Promise.resolve())
  const [fraction, setFraction] = useState(0)
  const projectFolder = useRef<HTMLInputElement>(null),
    projectInput = useRef<HTMLInputElement>(null)
  const indexFolder = useRef<HTMLInputElement>(null),
    indexInput = useRef<HTMLInputElement>(null)
  const library = useSyncExternalStore(directoryIndex.subscribe, directoryIndex.snapshot)
  const hasHistory = catalogAssets(u, true).length > catalogAssets(u).length
  const rows = useMemo<LibraryRow[]>(() => {
    if (external)
      return [...library.items.values()].map((item) => {
        const collected = !!u.sources[item.asset.id]
        return { ...item, collected, available: collected || !!directoryIndex.selected(item.asset.id) }
      })
    const entries = new Map(u.song.collection?.map((e) => [e.assetId, e]))
    return catalogAssets(u, history).map((asset) => ({
      asset,
      entry: entries.get(asset.id) ?? { assetId: asset.id },
      collected: true,
      available: !!u.sources[asset.id],
    }))
  }, [external, library, u.sources, u.project.assets, u.song, history])
  const groups = useMemo(
    () => [...new Set(rows.flatMap((r) => (r.entry.collection ? [r.entry.collection] : [])))].sort(),
    [rows],
  )
  const tags = useMemo(() => quickTags(rows), [rows])
  const results = useMemo(() => search(rows, filters), [rows, filters])
  const selectedIndex = selected ? results.findIndex((item) => item.asset.id === selected) : -1
  const currentPage =
    selectedIndex >= 0
      ? Math.floor(selectedIndex / size)
      : Math.min(page, Math.max(0, Math.ceil(results.length / size) - 1))
  const visible = results.slice(currentPage * size, currentPage * size + size)
  const row = selectedIndex >= 0 ? results[selectedIndex] : visible[0]
  const a = row?.asset,
    entry = row?.entry
  const selectedKit = isKitAsset(a) ? a?.metadata?.mixelryKit : undefined
  const hasKit =
    !!selectedKit &&
    u.song.collection?.some((item) => u.project.assets[item.assetId]?.metadata?.mixelryKit === selectedKit)
  const match = { tempo: tempo && !!entry?.bpm, key: key && entry?.key !== undefined }
  const at = Math.round(u.cursor())
  let details = ''
  let mismatch = ''
  if (a && (match.tempo || match.key))
    try {
      const plan = matchPlan(u.song, a, entry, at, match)
      const fields = [clock(at)]
      if (match.tempo) fields.push(+plan.bpm.toFixed(2) + ' BPM')
      if (match.key)
        fields.push(
          names[plan.root] +
            (u.song.keys?.length ? '' : ' default') +
            ' ' +
            (plan.options.semitones > 0 ? '+' : '') +
            plan.options.semitones +
            ' st',
        )
      fields.push(clock(plan.frames))
      details = fields.join(' · ')
      if (plan.shifted && (a.channels > 8 || a.frames * a.channels * 4 > 128 * 1024 ** 2))
        mismatch = 'Match a shorter source with up to eight channels.'
    } catch (e) {
      mismatch = failure(e)
    }
  useEffect(() => {
    projectFolder.current?.setAttribute('webkitdirectory', '')
    indexFolder.current?.setAttribute('webkitdirectory', '')
    return () => preview.stop()
  }, [preview])
  useEffect(() => {
    if (external) void directoryIndex.open(true)
  }, [external])
  useEffect(() => () => pending?.abort(), [pending])
  function stop() {
    preview.stop()
    setActive('')
  }
  function filter(change: Partial<Filter>) {
    stop()
    setFilters({ ...filters, ...change })
    setPage(0)
    setSelected('')
  }
  function switchView(next: boolean) {
    stop()
    setKits(false)
    setFilters(initial)
    setExternal(next)
    setClear(false)
    setPage(0)
    setSelected('')
    setIssues([])
    setReport('')
    setKey(false)
    setTempo(false)
  }
  function choose(item: LibraryRow) {
    if (active !== item.asset.id) stop()
    setSelected(item.asset.id)
    setClear(false)
  }
  function navigate(event: KeyboardEvent, index: number) {
    const direction: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: results.length - 1,
      PageDown: index + size,
      PageUp: index - size,
    }
    if (!Object.hasOwn(direction, event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const next = Math.max(0, Math.min(results.length - 1, direction[event.key]))
    if (index === next) return
    choose(results[next])
    setPage(Math.floor(next / size))
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>('[data-result="' + next + '"]')?.focus(),
    )
  }
  function metadata(patch: Partial<Entry>) {
    if (!a) return
    if (external) {
      pendingLabels.current = pendingLabels.current
        .then(() => directoryIndex.edit(a.id, patch))
        .catch((e) => setReport(failure(e)))
    } else
      u.edit('Edit library details', (s) => {
        Object.assign(catalog(s, a.id), patch)
      })
  }
  function listen(item: LibraryRow) {
    if (active === item.asset.id) {
      stop()
      return
    }
    if (!item.available || pending) return
    choose(item)
    setReport('')
    setIssues([])
    setActive(item.asset.id)
    void preview
      .start(u, item.asset, item.entry, db, tempo, key, () => setActive(''))
      .catch((e) => {
        if (e.name !== 'AbortError') {
          setReport(failure(e))
          setActive('')
        }
      })
  }
  async function perform(name: string, fn: (job: Job) => Promise<string | void>) {
    if (pending) return
    const controller = new AbortController()
    setPending(controller)
    stop()
    setFraction(0)
    setReport(name)
    setIssues([])
    setClear(false)
    try {
      await pendingLabels.current
      controller.signal.throwIfAborted()
      const message = await fn({ signal: controller.signal, progress: setFraction })
      if (message) setReport(message)
    } catch (e) {
      setReport(controller.signal.aborted ? 'Cancelled · no new files added.' : failure(e))
    } finally {
      setPending(undefined)
    }
  }
  function input(el: HTMLInputElement, isIndex: boolean) {
    const files = Array.from(el.files ?? [])
    el.value = ''
    if (!files.length) return
    const collection = addTo.trim() || 'Local files'
    void perform(isIndex ? 'Indexing audio' : 'Collecting audio', async (job) => {
      if (isIndex) {
        const result = await directoryIndex.index(files, collection, job)
        switchView(true)
        setIssues(result.issues)
        const first = result.entries[0]?.asset.id ?? result.found[0]?.id
        setSelected(first ?? '')
        return [
          'Indexed ' + result.entries.length,
          result.connected + ' connected',
          count(result.duplicates, 'duplicate'),
          result.skipped + ' skipped',
          time(result.elapsedMs),
        ].join(' · ')
      }
      const result = await indexFiles(u, files, collection, job)
      switchView(false)
      setIssues(result.issues)
      return [
        'Added ' + result.added,
        count(result.duplicates, 'duplicate'),
        result.skipped + ' skipped',
        time(result.elapsedMs),
      ].join(' · ')
    })
  }
  function detect() {
    if (!row) return
    void perform('Estimating tempo and key', async (job) => {
      const media = await resolveItem(u, row, portion(job, 0, 0.4))
      const data = await analyze(
        'rhythm',
        { region: { clip: audioClip(a), pcm: media.pcm } },
        portion(job, 0.4, 1),
      )
      job.signal?.throwIfAborted()
      const best = data.tempos[0]
      const patch: Partial<Entry> = {}
      if (best) patch.bpm = best.bpm
      if (data.key !== 'Uncertain' && data.keys[0]) patch.key = data.keys[0].root
      if (Object.keys(patch).length) metadata(patch)
      return (
        'Estimate · ' +
        (best ? best.bpm + ' BPM (' + best.score.toFixed(2) + ')' : 'tempo uncertain') +
        ' · ' +
        data.key
      )
    })
  }
  function insert(aligned: boolean) {
    if (!row) return
    void perform(aligned ? 'Matching pitch and tempo' : 'Checking selected audio', async (job) => {
      const item = external ? directoryIndex.snapshot().items.get(row.asset.id) : undefined
      if (external && !item) throw new Error('The indexed file was removed.')
      await insertItem(
        u,
        item ? { ...row, ...item } : row,
        Math.round(u.cursor()),
        aligned ? match : undefined,
        job,
      )
      u.open()
    })
  }
  const locked = !!pending
  const status = row
    ? row.available
      ? row.collected
        ? 'In project'
        : 'Connected · index only'
      : external
        ? 'Reconnect to use'
        : 'Missing · relink in Projects'
    : ''
  return (
    <Dialog u={u} title="Local audio library" wide>
      <div className="library-app">
        <input
          aria-label="Library files"
          type="file"
          accept={audioExtensions}
          ref={projectInput}
          multiple
          hidden
          onChange={(e) => input(e.target, false)}
        />
        <input
          aria-label="Library folder"
          type="file"
          ref={projectFolder}
          multiple
          hidden
          onChange={(e) => input(e.target, false)}
        />
        <input
          aria-label="Index audio files"
          type="file"
          accept={audioExtensions}
          ref={indexInput}
          multiple
          hidden
          onChange={(e) => input(e.target, true)}
        />
        <input
          aria-label="Index folder files"
          type="file"
          ref={indexFolder}
          multiple
          hidden
          onChange={(e) => input(e.target, true)}
        />
        <div className="flex wrap library-tools">
          <Btn
            title="Project audio"
            disabled={locked}
            active={!external && !kits}
            onClick={() => switchView(false)}
          >
            <LibraryBig />
            Project audio
          </Btn>
          <Btn title="Folder index" disabled={locked} active={external} onClick={() => switchView(true)}>
            <FolderOpen />
            Folder index
          </Btn>
          <Btn
            title="Drum kits"
            disabled={locked}
            active={kits}
            onClick={() => {
              switchView(false)
              setKits(true)
            }}
          >
            <Drum /> Drum kits
          </Btn>
          <span className="spacer" />
          <small className={kits ? 'kit-summary' : undefined}>
            {kits ? 'Local percussion · 48 kHz' : count(results.length, 'sound')}
            {external ? ' · ' + library.linked + ' linked this session' : ''}
          </small>
        </div>
        {kits ? (
          <Suspense fallback={<p role="status">Opening drum kits…</p>}>
            <DrumKits
              u={u}
              db={db}
              preview={preview}
              adjust={(n) => {
                setDb(n)
                preview.adjust(n)
                remember('previewVolume', n)
              }}
              show={(id) => {
                switchView(false)
                setSelected(id)
              }}
            />
          </Suspense>
        ) : (
          <>
            <div className="flex wrap library-tools">
              <input
                aria-label="New collection"
                placeholder="Collection name"
                disabled={locked}
                value={addTo}
                maxLength={120}
                onChange={(e) => setAddTo(e.target.value)}
              />
              {external ? (
                <>
                  <Btn title="Index files" disabled={locked} onClick={() => indexInput.current?.click()}>
                    <Plus />
                    Index files
                  </Btn>
                  {folder() && (
                    <Btn title="Index folder" disabled={locked} onClick={() => indexFolder.current?.click()}>
                      <FolderOpen />
                      Index folder
                    </Btn>
                  )}
                  {!!library.linked && (
                    <Btn
                      title="Disconnect files"
                      disabled={locked}
                      onClick={() => {
                        stop()
                        directoryIndex.disconnect()
                        setReport('Disconnected. Reselect files or a folder to reconnect.')
                      }}
                    >
                      Disconnect
                    </Btn>
                  )}
                  {!!library.items.size && (
                    <Btn title="Clear folder index" disabled={locked} onClick={() => setClear(true)}>
                      Clear folder index
                    </Btn>
                  )}
                </>
              ) : (
                <>
                  <Btn
                    title="Collect audio"
                    disabled={locked || u.files.readOnly}
                    onClick={() => projectInput.current?.click()}
                  >
                    <Plus />
                    Collect audio
                  </Btn>
                  {folder() && (
                    <Btn
                      title="Collect folder"
                      disabled={locked || u.files.readOnly}
                      onClick={() => projectFolder.current?.click()}
                    >
                      <FolderOpen />
                      Collect folder
                    </Btn>
                  )}
                  <Btn
                    title="Generate local kit"
                    disabled={locked || u.files.readOnly}
                    onClick={() =>
                      void perform('Generating 16 isolated hits', async (job) => {
                        const result = await installKit(u, job)
                        filter(initial)
                        return 'Added ' + result.added + ' · ' + count(result.duplicates, 'duplicate')
                      })
                    }
                  >
                    Generate local kit
                  </Btn>
                  {hasKit && (
                    <Btn
                      title="Remove kit from collection"
                      disabled={locked || u.files.readOnly}
                      onClick={() => {
                        stop()
                        setHistory(false)
                        filter(initial)
                        u.edit('Remove kit from collection', (song) =>
                          removeKit(song, u.project.assets, selectedKit),
                        )
                        setReport(
                          'Removed the kit from this collection. Used clips and history keep their originals.',
                        )
                      }}
                    >
                      Remove kit from collection
                    </Btn>
                  )}
                </>
              )}
            </div>
            <small className="library-notice">
              {external
                ? 'Indexing saves filenames, audio properties, checksums, waveform thumbnails and your labels in this browser. Reselect files or the folder after reload. Only inserted sounds enter the project.'
                : 'Collected files travel with full-history saves. Generate local kit adds the original 16 Studio hits. Open Drum kits to audition additional sounds.'}
            </small>
            {library.warning && external && <p className="library-warning">{library.warning}</p>}
            {clear && (
              <div className="flex wrap library-tools library-confirm">
                <span>
                  Forget indexed labels and waveforms? Original files and project media stay intact.
                </span>
                <Btn
                  title="Confirm clear index"
                  onClick={() =>
                    void perform('Clearing index', async () => {
                      await directoryIndex.remove()
                      filter(initial)
                      return library.temporary ? 'Session index cleared.' : 'Folder index cleared.'
                    })
                  }
                >
                  Confirm clear index
                </Btn>
                <Btn title="Keep index" onClick={() => setClear(false)}>
                  Keep index
                </Btn>
              </div>
            )}
            {(report || pending) && (
              <div className="library-state">
                <p role="status">
                  {report}
                  {pending ? ' · ' + Math.round(fraction * 100) + '%' : ''}
                </p>
                {pending && (
                  <>
                    <progress max={1} value={fraction} aria-label="Library progress" />
                    <Btn title="Cancel collection" onClick={() => pending.abort()}>
                      Cancel
                    </Btn>
                  </>
                )}
                {!!issues.length && (
                  <details>
                    <summary>Skipped files</summary>
                    <ul>
                      {issues.map((text, i) => (
                        <li key={i}>{text}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
            <fieldset
              className="flex wrap library-filters library-tools"
              disabled={locked}
              aria-label="Search and filters"
            >
              <label className="library-search">
                <Search />
                <input
                  type="search"
                  value={filters.text}
                  aria-label="Search audio and tags"
                  placeholder="Search audio and tags"
                  onChange={(e) => filter({ text: e.target.value })}
                />
              </label>
              <select
                aria-label="Collection"
                value={filters.group}
                onChange={(e) => filter({ group: e.target.value })}
              >
                <option value="">All collections</option>
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
              <select
                aria-label="Minimum rating"
                value={filters.stars}
                onChange={(e) => filter({ stars: +e.target.value })}
              >
                <option value={0}>All ratings</option>
                {[1, 2, 3, 4, 5].map((i) => (
                  <option value={i} key={i}>
                    {i}★ and up
                  </option>
                ))}
              </select>
              <select
                aria-label="Sort library"
                value={filters.sort}
                onChange={(e) => filter({ sort: e.target.value as Filter['sort'] })}
              >
                <option value="rating">Top rated</option>
                <option value="name">Name</option>
                <option value="duration">Duration</option>
                <option value="tempo">Tempo</option>
              </select>
              <Btn
                title="Favorites only"
                active={filters.favorites}
                onClick={() => filter({ favorites: !filters.favorites })}
              >
                <Star />
                Favorites
              </Btn>
              {external && (
                <Btn
                  title="Available only"
                  active={filters.ready}
                  onClick={() => filter({ ready: !filters.ready })}
                >
                  Available
                </Btn>
              )}
              {!external && hasHistory && (
                <Btn
                  title="Show history files"
                  active={history}
                  onClick={() => {
                    stop()
                    setSelected('')
                    setPage(0)
                    setHistory(!history)
                  }}
                >
                  Show history files
                </Btn>
              )}
            </fieldset>
            {row ? (
              <fieldset className="library-main" disabled={locked} aria-label="Library results">
                <div className="library-files">
                  <div className="sound-list" ref={list} key={currentPage}>
                    {visible.map((item, i) => {
                      const { asset: file, entry } = item
                      const index = currentPage * size + i
                      return (
                        <div key={file.id} className={'between' + (a.id === file.id ? ' selected-row' : '')}>
                          <button
                            aria-pressed={a.id === file.id}
                            data-result={index}
                            onKeyDown={(e) => navigate(e, index)}
                            onClick={() => choose(item)}
                          >
                            {file.name}
                            <small>
                              {!item.available ? 'Offline · ' : ''}
                              {frameRateText(file.rate)} · {clock((file.frames * RATE) / file.rate)}
                              {entry.bpm ? ' · ' + entry.bpm + ' BPM' : ''} {entry.favorite ? '♥ ' : ''}
                              {'★'.repeat(entry.rating ?? 0)}
                            </small>
                          </button>
                          <Btn
                            title={'Preview ' + file.name}
                            active={active === file.id}
                            disabled={!item.available || locked || !playable()}
                            onClick={() => listen(item)}
                          >
                            {active === file.id ? <Square /> : <Play />}
                          </Btn>
                        </div>
                      )
                    })}
                  </div>
                  {results.length > size && (
                    <div className="between library-pages">
                      <Btn
                        title="Previous files"
                        disabled={!currentPage}
                        onClick={() => {
                          stop()
                          setPage(currentPage - 1)
                          setSelected('')
                        }}
                      >
                        Previous
                      </Btn>
                      <span>
                        {currentPage + 1} / {Math.ceil(results.length / size)}
                      </span>
                      <Btn
                        title="Next files"
                        disabled={(currentPage + 1) * size >= results.length}
                        onClick={() => {
                          stop()
                          setPage(currentPage + 1)
                          setSelected('')
                        }}
                      >
                        Next
                      </Btn>
                    </div>
                  )}
                  <div className="library-tags">
                    <small>Quick tags</small>
                    <div className="flex wrap">
                      {tags.map((name) => (
                        <Btn
                          key={name}
                          title={'Tag ' + name}
                          disabled={!external && u.files.readOnly}
                          active={hasTag(entry, name)}
                          onClick={() => metadata({ tags: toggleTag(entry, name) })}
                        >
                          {name}
                        </Btn>
                      ))}
                    </div>
                  </div>
                  {(a.metadata?.sourceHash || a.metadata?.packName || a.metadata?.mixelryKit) && (
                    <details className="library-credits">
                      <summary>Source details</summary>
                      {a.metadata.mixelryKit && <p>Original isolated mixelry percussion synthesis.</p>}
                      {a.metadata.packName && (
                        <p>
                          {a.metadata.packName} · {a.metadata.packAuthor}
                        </p>
                      )}
                      {a.metadata.originalSample && (
                        <p>
                          From {a.metadata.originalSample} · {a.metadata.shiftSemitones} st ·{' '}
                          {a.metadata.destinationBpm} BPM
                        </p>
                      )}
                      {a.metadata.sourceHash && (
                        <p>
                          Source SHA-256 <code>{a.metadata.sourceHash}</code>
                        </p>
                      )}
                    </details>
                  )}
                </div>
                <div className="library-details" key={a.id}>
                  <div className="between">
                    <h3>{a.name}</h3>
                    <small>{status}</small>
                  </div>
                  <Wave u={u} row={row} />
                  <small className="library-technical">
                    {a.codec} · {frameRateText(a.rate)} · {a.channels} ch ·{' '}
                    {clock((a.frames * RATE) / a.rate)} · {bytes(a.size)} · {a.id.slice(0, 10)}
                  </small>
                  <div className="flex wrap library-tools">
                    <Btn
                      title="Favorite audio"
                      active={!!entry.favorite}
                      onClick={() => metadata({ favorite: !entry.favorite })}
                    >
                      <Star />
                    </Btn>
                    <select
                      aria-label="Audio rating"
                      value={entry.rating ?? 0}
                      onChange={(e) => metadata({ rating: +e.target.value })}
                    >
                      {[0, 1, 2, 3, 4, 5].map((n) => (
                        <option value={n} key={n}>
                          {n ? '★'.repeat(n) : 'No rating'}
                        </option>
                      ))}
                    </select>
                    <Btn title="Detect metadata" disabled={locked || !row.available} onClick={detect}>
                      Detect metadata
                    </Btn>
                  </div>
                  <div className="library-fields">
                    <Field label="Tags">
                      <TextBox
                        label="Audio tags"
                        value={entry.tags?.join(', ') ?? ''}
                        placeholder="Separate with commas"
                        maxLength={1024}
                        onSet={(v) => metadata({ tags: parseTags(v) })}
                      />
                    </Field>
                    <Field label="Collection">
                      <TextBox
                        label="Audio collection"
                        value={entry.collection ?? ''}
                        onSet={(v) => metadata({ collection: v })}
                        maxLength={120}
                      />
                    </Field>
                    <Field label="Source BPM · 0 unknown">
                      <Num
                        label="Source BPM"
                        value={entry.bpm ?? 0}
                        min={0}
                        max={400}
                        step={0.01}
                        onSet={(v) => {
                          stop()
                          metadata({ bpm: v >= 1 ? v : undefined })
                        }}
                      />
                    </Field>
                    <Field label="Root key">
                      <select
                        aria-label="Root key"
                        value={entry.key ?? -1}
                        onChange={(e) => {
                          stop()
                          metadata({ key: +e.target.value < 0 ? undefined : +e.target.value })
                        }}
                      >
                        <option value={-1}>Unknown</option>
                        {names.map((n, i) => (
                          <option value={i} key={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field label="License or rights">
                    <TextBox
                      label="License or rights"
                      placeholder="Add a credit or permission note"
                      maxLength={512}
                      value={entry.license ?? a.metadata?.packLicense ?? a.metadata?.mixelryLicense ?? ''}
                      onSet={(v) => metadata({ license: v })}
                    />
                  </Field>
                  <div className="flex wrap library-tools">
                    <label>
                      <input
                        type="checkbox"
                        checked={match.tempo}
                        disabled={!entry.bpm}
                        onChange={(e) => {
                          stop()
                          setTempo(e.target.checked)
                        }}
                      />{' '}
                      Match BPM
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={match.key}
                        disabled={entry.key === undefined}
                        onChange={(e) => {
                          stop()
                          setKey(e.target.checked)
                        }}
                      />{' '}
                      Match key
                    </label>
                    <label>
                      Gain{' '}
                      <Num
                        label="Preview gain"
                        min={-60}
                        max={0}
                        step={0.1}
                        value={db}
                        onSet={(n) => {
                          setDb(n)
                          preview.adjust(n)
                          remember('previewVolume', n)
                        }}
                      />{' '}
                      dB
                    </label>
                  </div>
                  <small className={mismatch ? 'library-warning' : ''}>
                    {mismatch || details || 'Preview plays up to 12 seconds through the listening device.'}
                  </small>
                  <div className="library-actions flex wrap library-tools">
                    <Btn
                      title="Preview selection"
                      active={active === a.id}
                      disabled={!row.available || locked || !playable()}
                      onClick={() => listen(row)}
                    >
                      {active === a.id ? <Square /> : <Headphones />}Preview
                    </Btn>
                    <Btn
                      className={details ? '' : 'primary'}
                      title="Insert original"
                      disabled={!row.available || locked || u.files.readOnly}
                      onClick={() => insert(false)}
                    >
                      Insert original
                    </Btn>
                    {(match.tempo || match.key) && (
                      <Btn
                        className="primary"
                        title="Insert matched"
                        disabled={!row.available || locked || !!mismatch || u.files.readOnly}
                        onClick={() => insert(true)}
                      >
                        Insert matched
                      </Btn>
                    )}
                  </div>
                  {external && (
                    <button
                      className="library-remove"
                      disabled={locked}
                      onClick={() =>
                        void perform('Forgetting index entry', async () => {
                          await directoryIndex.remove(a.id)
                          setSelected('')
                          return 'Removed from the index. Original file preserved.'
                        })
                      }
                    >
                      <X />
                      Forget this index entry
                    </button>
                  )}
                </div>
              </fieldset>
            ) : (
              <div className="library-empty">
                {!rows.length ? (
                  <>
                    <FolderOpen />
                    <h3>{external ? 'Index local sounds' : 'Collect audio for this project'}</h3>
                    <p>
                      {external
                        ? 'Choose audio files or grant access to a folder. Originals stay in place.'
                        : 'Choose files, generate isolated drum hits or open the folder index.'}
                    </p>
                  </>
                ) : (
                  <>
                    <p>No files match these filters.</p>
                    <Btn title="Reset library filters" onClick={() => filter(initial)}>
                      Reset library filters
                    </Btn>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
