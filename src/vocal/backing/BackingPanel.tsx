import { useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Headphones, Plus } from 'lucide-react'
import { cleanName } from '../../domain'
import { recording } from '../../media'
import { RATE, type Job, type MediaFile } from '../../model'
import { download } from '../../session'
import { Btn, Dialog, Field, type Props } from '../../ui/common'
import { alignment } from './align'
import { Alignment } from './Alignment'
import { localInput, portion } from './analysis'
import { Monitor } from './Monitor'
import { Processor, type Analysis } from './processor'
import {
  addBacking,
  loadPrint,
  partName,
  selection,
  sourceRange,
  type Prepared,
  type Selection,
} from './project'
import type { Recipe } from './resynthesis'
import { sharedTone } from '../settings'
import {
  follower,
  maxNotes,
  singer,
  scales,
  unchangedPrint,
  type Follower,
  type Singer,
  type Source,
} from './state'
import { chordTimes } from './voicing'
import { Notes, seconds, Voices } from './Voices'
import './backing.css'

const explain = (error: unknown) => (error instanceof Error ? error.message : String(error))
const label = (item: Selection) =>
  item.track.name +
  (item.track.name === item.clip.name ? '' : ' · ' + item.clip.name) +
  ' · ' +
  seconds(item.clip.start)
function requireClip(item: Selection | undefined) {
  if (!item) throw Error('Choose an audio clip first.')
  return item.clip
}
export function BackingPanel({ u }: Props) {
  const available = useMemo(() => selection(u.song), [u.song])
  const initial = available.find((p) => p.clip.id === u.selected[0]) ?? available[0]
  const [leadId, setLead] = useState(initial?.clip.id ?? '')
  const [takeId, setTake] = useState(u.selected[1] ?? '')
  const leadClip = available.find((p) => p.clip.id === leadId) ?? available[0]
  const choices = available.filter((p) => p.clip.id !== leadClip?.clip.id)
  const takeClip = choices.find((p) => p.clip.id === takeId) ?? choices[0]
  const [align, setAlign] = useState(false)
  const [muteOriginal, setMute] = useState(false)
  const [useRange, setRange] = useState(!!u.range && !!leadClip && leadClip.clip.length > 90 * RATE)
  function defaults(item?: Selection) {
    const first = singer('harmony')
    if (item) {
      const key = item.clip.vocalEdit ?? sharedTone(u.song, item.track, u.map.frameToTick(item.clip.start))
      const scale = scales.find((s) => s === key?.scale)
      if (key && scale && !key.custom) {
        first.scale = scale
        first.root = key.root
        if (key.useChords && u.song.chords?.length) first.mode = 'chords'
      }
    }
    return first
  }
  const [parts, setParts] = useState<Singer[]>(() => [defaults(initial)])
  const [active, setActive] = useState(0)
  const [follow, setFollow] = useState<Follower>(follower)
  const [cached, setCached] = useState<ReturnType<typeof loadPrint>>()
  const [scan, setScan] = useState<Analysis>()
  const [stage, setStage] = useState<Prepared>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [worker] = useState(() => new Processor())
  const owner = useRef<AbortController | undefined>(undefined)
  const session = useRef(u.project)
  const changedSession = session.current !== u.project
  const busy = !!u.job || u.timingLocked || !!(u.audition && u.pairOwner !== 'backing') || changedSession
  const print = leadClip?.clip.backing
  const saved = !!print && unchangedPrint(leadClip.clip, print)
  const source = useMemo(() => {
    if (cached) return { lead: cached.lead, take: cached.take }
    try {
      const crop = useRange ? u.range : undefined
      const lead = sourceRange(requireClip(leadClip), u.project.assets, u.map, crop)
      const take = align ? sourceRange(requireClip(takeClip), u.project.assets, u.map, crop) : undefined
      if (
        take &&
        lead.assetId === take.assetId &&
        lead.offset === take.offset &&
        lead.length === take.length &&
        lead.channel === take.channel &&
        lead.channelRight === take.channelRight &&
        lead.speed === take.speed &&
        !!lead.reverse === !!take.reverse &&
        JSON.stringify(lead.warp) === JSON.stringify(take.warp)
      )
        throw Error('These clips use the same source region. Choose a separately recorded take.')
      return { lead, take }
    } catch (e) {
      return { error: explain(e) }
    }
  }, [cached, leadClip, takeClip, align, useRange, u.range, u.project.assets, u.map])
  const cues = useMemo(
    () => (source.lead ? chordTimes(u.song, source.lead.start, source.lead.length) : []),
    [u.song, source.lead],
  )
  const voice = parts[active]
  let warning = ''
  if (align && source.lead && source.take)
    try {
      alignment(source.lead, source.take, follow)
    } catch (e) {
      warning = explain(e)
    }
  const allowMute = !!(
    align &&
    !cached &&
    !useRange &&
    takeClip &&
    !takeClip.track.locked &&
    !takeClip.track.frozen &&
    !takeClip.clip.muted &&
    !takeClip.clip.group &&
    !takeClip.clip.take &&
    !u.song.adr?.lines.some((l) => l.takes.some((t) => t.clipId === takeClip.clip.id))
  )
  useEffect(
    () => () => {
      owner.current?.abort()
      u.endAudition('backing')
      worker.close()
    },
    [u, worker],
  )
  function invalidate() {
    u.endAudition('backing')
    setStage(undefined)
    setStatus('')
    setError('')
  }
  function clear() {
    invalidate()
    worker.close()
    setScan(undefined)
    setCached(undefined)
    setFollow(follower())
    setMute(false)
    setParts((v) => v.map((s) => ({ ...s, overrides: [] })))
  }
  function restore() {
    if (!leadClip) return
    try {
      const loaded = loadPrint(leadClip.clip, u.project.assets)
      clear()
      setActive(0)
      setCached(loaded)
      setAlign(loaded.voice.kind === 'align')
      if (loaded.voice.kind === 'align') setFollow(loaded.voice)
      else setParts([loaded.voice])
      setStatus('Original source and settings loaded. Analyze to review a new version.')
    } catch (e) {
      setError(explain(e))
    }
  }
  function edit(diff: Partial<Singer>) {
    invalidate()
    setParts((list) => list.map((s, i) => (active === i ? { ...s, ...diff } : s)))
  }
  function updateFollow(diff: Partial<Follower>) {
    invalidate()
    setFollow((v) => ({ ...v, ...diff }))
  }
  function work(name: string, action: (job: Job) => Promise<void>) {
    if (busy) return
    u.endAudition('backing')
    setStatus('')
    setError('')
    void u.work(name, async (job) => {
      owner.current = u.job?.controller
      try {
        if (u.panel !== 'backing' || session.current !== u.project)
          throw Error('The project changed. Reopen Backing vocals.')
        await action(job)
      } catch (e) {
        if (job.signal?.aborted || (e as Error).name === 'AbortError')
          setStatus('Cancelled. No tracks were added. Your settings are still available.')
        else setError(explain(e))
      } finally {
        owner.current = undefined
      }
    })
  }
  function input(s: Source) {
    const pcm = u.sources[s.assetId]
    if (!pcm) throw Error('Relink missing vocal media in Projects before continuing.')
    return localInput(s, pcm)
  }
  async function analyze(job: Job) {
    if (!source.lead) throw Error('Choose a phrase first.')
    const data = await worker.analyze(input(source.lead), source.take ? input(source.take) : undefined, job)
    if (data.lead.pitch.notes.length > maxNotes)
      throw Error('Choose a shorter phrase before editing dense pitch data.')
    setScan(data)
    return data
  }
  function inspect() {
    invalidate()
    work('Analyze vocal phrases', async (job) => {
      const result = await analyze(job)
      if (result.report && !result.report.accepted && !cached) setFollow({ ...follow, anchors: [] })
      if (!result.lead.pitch.notes.length && !align)
        setStatus('Try a clearer solo voice or a different time range.')
    })
  }
  function build() {
    if (!source.lead || !scan) return
    const lead = source.lead
    const recipes: Recipe[] = align
      ? [{ lead, take: source.take, voice: follow, cues: [] }]
      : parts.map((voice) => ({ lead, voice, cues }))
    work('Prepare backing vocals', async (job) => {
      const retry = !worker.ready
      if (retry) await analyze(portion(job, 0, 0.22))
      const results = await worker.render(recipes, portion(job, retry ? 0.22 : 0, 1))
      job.signal?.throwIfAborted()
      if (session.current !== u.project || u.panel !== 'backing')
        throw Error('The project changed. Reopen Backing vocals.')
      setStage({ recipes, results })
      setStatus('Preview ready. No project changes yet.')
    })
  }
  async function encode(set: Prepared, i: number, job: Job) {
    const item = set.results[i]
    const media = await recording(
      item.pcm,
      cleanName(partName(set.recipes[i], i, set.results.length)) + '.wav',
      job,
    )
    job.signal?.throwIfAborted()
    return media
  }
  function downloadPart(i: number) {
    if (!stage) return
    work('Prepare voice file', async (job) => {
      const media = await encode(stage, i, job)
      download(media.blob, media.asset.name)
    })
  }
  function add() {
    if (!stage || busy || u.files.readOnly) return
    work('Save backing vocals', async (job) => {
      const clips: MediaFile[] = [],
        newFiles = new Map<string, MediaFile>()
      for (let i = 0; i < stage.results.length; i++) {
        const media = await encode(
          stage,
          i,
          portion(job, i / stage.results.length, (i + 1) / stage.results.length),
        )
        clips.push(media)
        if (!u.project.assets[media.asset.id]) newFiles.set(media.asset.id, media)
      }
      job.signal?.throwIfAborted()
      if (u.project !== session.current || u.panel !== 'backing')
        throw Error('The session changed before saving. No tracks were added.')
      const head = u.project.head
      let selected = ''
      u.edit(
        align ? 'Align backing performance' : 'Add backing vocals',
        (draft) => {
          selected = addBacking(
            draft,
            stage,
            clips.map((c) => c.asset),
            allowMute && muteOriginal ? takeClip.clip.id : undefined,
          ).ids[0]
        },
        [...newFiles.values()],
      )
      if (head === u.project.head) throw Error(u.toast?.text ?? 'The vocal print could not be added.')
      const t = u.song.tracks.find((t) => t.clips.some((c) => c.id === selected))
      if (t) u.select(t.id, selected)
      u.open()
      u.alert((align ? 'Aligned take added.' : 'Backing vocals added.') + ' The original lead is unchanged.')
    })
  }

  const canBuild =
    !!source.lead &&
    !!scan &&
    !busy &&
    (!align || (!!source.take && !warning)) &&
    (align || scan.lead.pitch.notes.length > 0)
  const controls = (
    <div className="bv-between">
      <div className="bv-row">
        <Btn
          title="Generate voices"
          active={!align}
          disabled={busy}
          onClick={() => {
            if (align) {
              clear()
              setAlign(false)
            }
          }}
        >
          Generate voices
        </Btn>
        <Btn
          title="Align performances"
          active={align}
          disabled={busy}
          onClick={() => {
            if (!align) {
              clear()
              setAlign(true)
            }
          }}
        >
          Align performances
        </Btn>
      </div>
      <div className="bv-actions">
        {u.job && owner.current ? (
          <>
            <span role="status">
              {u.job.name} · {Math.round(100 * u.job.progress)}%
            </span>
            <Btn title="Cancel processing" onClick={() => owner.current?.abort()}>
              Cancel processing
            </Btn>
          </>
        ) : (
          <>
            <Btn
              title="Analyze phrase"
              disabled={busy || !source.lead}
              className={!scan ? 'primary' : ''}
              onClick={inspect}
            >
              <AudioLines />
              Analyze phrase
            </Btn>
            <Btn
              title="Prepare preview"
              disabled={!canBuild}
              className={scan && !stage ? 'primary' : ''}
              onClick={build}
            >
              <Headphones />
              Prepare preview
            </Btn>
            <Btn
              title="Add tracks"
              disabled={busy || !stage || u.files.readOnly}
              className={stage ? 'primary' : ''}
              onClick={add}
            >
              <Plus />
              Add tracks
            </Btn>
          </>
        )}
      </div>
    </div>
  )
  return (
    <Dialog u={u} title="Backing vocals" wide footer={available.length ? controls : undefined}>
      <div className="bv-app">
        {!leadClip ? (
          <div className="bv-empty">
            <h3>Start with an isolated vocal</h3>
            <p>
              Import a single voice for harmony and doubling. To line up syllables, import two performances of
              the same words.
            </p>
            <Btn
              title="Choose audio"
              onClick={() => {
                u.open()
                u.files.choose()
              }}
            >
              Choose audio
            </Btn>
          </div>
        ) : (
          <>
            <div className="bv-head">
              <Field label="Lead clip">
                <select
                  aria-label="Lead clip"
                  disabled={busy}
                  value={leadClip.clip.id}
                  onChange={(e) => {
                    clear()
                    const prior = defaults(leadClip)
                    if (
                      parts.length === 1 &&
                      parts[0].kind === 'harmony' &&
                      parts[0].scale === prior.scale &&
                      parts[0].root === prior.root
                    ) {
                      const key = defaults(available.find((p) => p.clip.id === e.target.value))
                      setParts([{ ...parts[0], scale: key.scale, root: key.root, overrides: [] }])
                    }
                    setLead(e.target.value)
                  }}
                >
                  {available.map((p) => (
                    <option key={p.clip.id} value={p.clip.id}>
                      {label(p)}
                    </option>
                  ))}
                </select>
              </Field>
              {align && !cached && (
                <Field label="Separate take">
                  <select
                    aria-label="Separate take"
                    disabled={busy || !choices.length}
                    value={takeClip?.clip.id ?? ''}
                    onChange={(e) => {
                      clear()
                      setTake(e.target.value)
                    }}
                  >
                    {!choices.length && <option value="">Add another performance</option>}
                    {choices.map((p) => (
                      <option key={p.clip.id} value={p.clip.id}>
                        {label(p)}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {(!!u.range || print) && (
              <div className="bv-row">
                {u.range && !cached && (
                  <label className="bv-check">
                    <input
                      type="checkbox"
                      checked={useRange}
                      disabled={busy}
                      onChange={(e) => {
                        clear()
                        setRange(e.target.checked)
                      }}
                    />
                    Use selected time range
                  </label>
                )}
                {cached ? (
                  <Btn title="Use visible clip" disabled={busy} onClick={() => clear()}>
                    Use visible clip
                  </Btn>
                ) : saved ? (
                  <Btn title="Load original setup" disabled={busy} onClick={restore}>
                    Load original setup
                  </Btn>
                ) : (
                  print && (
                    <small>
                      Edited print · restore the complete source print before loading its settings.
                    </small>
                  )
                )}
                {cached && (
                  <small>
                    Rendering from {cached.lead.name}
                    {cached.take ? ' and ' + cached.take.name : ''}
                  </small>
                )}
              </div>
            )}
            {source.error && (
              <p role="alert">
                {align && !choices.length
                  ? 'Add a second vocal performance to the arrangement.'
                  : source.error}
              </p>
            )}
            {changedSession && <p role="alert">This project changed. Close and reopen Backing vocals.</p>}
            {error ? (
              <p role="alert">{error}</p>
            ) : u.toast?.alert ? (
              <p role="alert">{u.toast.text}</p>
            ) : status ? (
              <p role="status">{status}</p>
            ) : null}
            {!!stage && <Monitor u={u} stage={stage} disabled={busy} download={downloadPart} />}
            {align && !!scan && (
              <label className="bv-check">
                <input
                  type="checkbox"
                  checked={allowMute && muteOriginal}
                  disabled={busy || !allowMute}
                  onChange={(e) => setMute(e.target.checked)}
                />
                Mute original take when adding the aligned track
              </label>
            )}
            <fieldset disabled={busy}>
              {align ? (
                scan?.take && scan.report && source.lead && source.take ? (
                  <Alignment
                    lead={source.lead}
                    take={source.take}
                    voice={follow}
                    edit={updateFollow}
                    guide={scan.lead}
                    source={scan.take}
                    report={scan.report}
                  />
                ) : (
                  <div className="bv-empty">
                    <h3>Match vocal attacks</h3>
                    <p>
                      Choose two performances of the same phrase. Analyze, compare the suggested syllables and
                      review every anchor before preparing a pitch-preserving print.
                    </p>
                    <small>Dry source clips only · up to 90 seconds each · the lead stays untouched.</small>
                  </div>
                )
              ) : (
                <div className="bv-layout">
                  <Voices
                    parts={parts}
                    active={active}
                    select={setActive}
                    set={(next, i) => {
                      invalidate()
                      setParts(next)
                      setActive(i)
                    }}
                    edit={edit}
                  />
                  {scan ? (
                    <Notes data={scan.lead} voice={voice} cues={cues} edit={edit} />
                  ) : (
                    <div className="bv-empty">
                      <h3>Shape a backing part</h3>
                      <p>
                        Choose a single voice and analyze its pitch. Set a harmony rule or vary a double, then
                        check each note before printing up to four new tracks.
                      </p>
                      <small>
                        Dry source before fades, automation and effects. Use up to 90 seconds per phrase. All
                        processing stays in this browser.
                      </small>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          </>
        )}
      </div>
    </Dialog>
  )
}
