import { useEffect, useMemo, useState } from 'react'
import { Headphones, Scale, Square } from 'lucide-react'
import { audioClip, clamp, clock, extent, newTrack, songTemplate, update, findTrack, id } from '../domain'
import { measureMix } from '../media'
import { part } from '../session'
import { RATE, type Asset, type Reference, type Song, type Track } from '../model'
import { Btn, Field, Num, type Props } from './common'

function rangeFor(s: Song, ref: Reference, asset: Asset) {
  const start = ref.start
  const stop = Math.min(extent(s), ref.start + Math.round(((asset.frames - ref.offset) * RATE) / asset.rate))
  return { start, end: Math.max(0, stop) }
}
function dryPlan(asset: Asset, ref: Reference) {
  const s = songTemplate(asset.name)
  const track = newTrack('audio', asset.name)
  const c = audioClip(asset, ref.start)
  c.offset = ref.offset
  c.length = Math.max(1, Math.round(((asset.frames - ref.offset) * RATE) / asset.rate))
  track.clips.push(c)
  s.tracks.push(track)
  return s
}
type PairProps = Props & {
  a: Song
  b: Song
  owner: 'reference' | 'rack'
  from: number
  to: number
  title: string
  init?: number
  save?: (db: number) => void
}
function Pair({ u, a, b, owner, from, to, title, init = 0, save }: PairProps) {
  const [trim, setTrim] = useState(init),
    [report, setReport] = useState('')
  const [start, setStart] = useState<number>()
  const playing = u.pairOwner === owner
  const begin = start ?? from
  const mode = u.auditionMode
  const play = (selection: 'a' | 'b' | 'difference', gain = trim) =>
    void u.run(() => u.auditionPair(a, b, selection, gain, { start: begin, end: to }, owner))
  useEffect(() => () => u.endAudition(owner), [u, owner, a, b])
  const match = async () => {
    u.endAudition(owner)
    await u.work('Measure audition range', async (job) => {
      const settings = {
        format: 'wav' as const,
        bits: 32 as const,
        range: { start: begin, end: to },
        tail: false,
      }
      const source = await measureMix(a, u.sources, settings, part(job, 0, 2))
      const reference = await measureMix(b, u.sources, settings, part(job, 1, 2))
      if (!Number.isFinite(source.lufs) || !Number.isFinite(reference.lufs))
        throw Error('Choose at least 400 ms of audible material from both sources.')
      const value = clamp(source.lufs - reference.lufs, -48, 24)
      setTrim(value)
      setReport(
        'A ' +
          source.lufs.toFixed(1) +
          ' LUFS · B ' +
          reference.lufs.toFixed(1) +
          ' LUFS · matched B true peak ' +
          (reference.truePeakDb + value).toFixed(1) +
          ' dBTP',
      )
    })
  }
  return (
    <div className="stack">
      <div className="flex wrap">
        <Btn
          title="A · Current"
          disabled={to <= begin}
          active={playing && mode === 'a'}
          onClick={() => play('a')}
        >
          A · Current
        </Btn>
        <Btn
          title={'B · ' + title}
          disabled={to <= begin}
          active={playing && mode === 'b'}
          onClick={() => play('b')}
        >
          B · {title}
        </Btn>
        <Btn
          title="A minus B"
          disabled={to <= begin}
          active={playing && mode === 'difference'}
          onClick={() => play('difference')}
        >
          A − B
        </Btn>
        <Btn title="End audition" disabled={!playing} onClick={() => u.endAudition(owner)}>
          <Square />
        </Btn>
      </div>
      <div className="flex wrap">
        <label>
          B trim{' '}
          <Num
            label="Audition trim"
            min={-48}
            max={24}
            step={0.1}
            digits={2}
            value={trim}
            onSet={(n) => {
              setTrim(n)
              if (playing) play(mode, n)
            }}
          />{' '}
          dB
        </label>
        <Btn title="Match LUFS" disabled={to <= begin} onClick={() => void match()}>
          <Scale />
          Match LUFS
        </Btn>
        {save && (
          <Btn title="Keep trim" disabled={playing || trim === init} onClick={() => save(trim)}>
            Keep trim
          </Btn>
        )}
      </div>
      {report && <small>{report}</small>}
      {to <= begin ? (
        <small>Choose overlapping material for both paths.</small>
      ) : (
        <div className="flex wrap">
          <small>
            {clock(begin)} — {clock(to)}
          </small>
          <Btn
            title="Start at playhead"
            disabled={playing || u.cursor() < from || u.cursor() >= to}
            onClick={() => setStart(u.cursor())}
          >
            Start at playhead
          </Btn>
          {start !== undefined && (
            <Btn title="Reset range" disabled={playing} onClick={() => setStart(undefined)}>
              Reset range
            </Btn>
          )}
        </div>
      )}
    </div>
  )
}
export function CompareRack({ u, t }: Props & { t: Track }) {
  const other = useMemo(
    () =>
      update(u.song, (s) => {
        const track = findTrack(s, t.id)
        if (track) for (const e of track.effects) e.enabled = false
      }),
    [t.id, u.song],
  )
  const range = u.range ?? { start: 0, end: extent(u.song) }
  return (
    <details>
      <summary>Compare inserts</summary>
      <p>
        Switch between full mixes with this channel's rack on and bypassed. The saved mix stays unchanged.
      </p>
      <Pair u={u} a={u.song} b={other} title="Bypassed" owner="rack" from={range.start} to={range.end} />
    </details>
  )
}
export function References({ u }: Props) {
  const assets = Object.values(u.project.assets).filter((a) => a.channels > 0 && u.sources[a.id])
  const [key, setKey] = useState('')
  const [picked, setPicked] = useState('')
  const refs = u.song.references ?? []
  const current = refs.find((r) => r.id === key) ?? refs[0]
  const asset = current ? u.project.assets[current.assetId] : undefined
  const plan = useMemo(() => (asset && current ? dryPlan(asset, current) : undefined), [asset, current])
  const area = current && asset ? rangeFor(u.song, current, asset) : { start: 0, end: 0 }
  if (u.range) {
    area.start = Math.max(area.start, u.range.start)
    area.end = Math.min(area.end, u.range.end)
  }
  function edit(fn: (v: Reference) => void) {
    u.endAudition('reference')
    u.edit('Set reference', (s) => {
      const ref = s.references!.find((v) => v.id === current.id)
      if (ref) fn(ref)
    })
  }
  return (
    <div className="settings-grid padded compare-reference">
      <div className="stack">
        <h3>Listening references</h3>
        <div className="flex">
          <select aria-label="Reference source" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose library audio…</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <Btn
            title="Add reference"
            disabled={!picked}
            onClick={() => {
              const key = id()
              u.endAudition('reference')
              u.edit('Add reference', (s) => {
                ;(s.references ??= []).push({ id: key, assetId: picked, start: 0, offset: 0, gainDb: 0 })
              })
              setKey(key)
            }}
          >
            <Headphones />
            Add
          </Btn>
        </div>
        <p>
          References bypass the master chain and never enter a bounce. Use Browse &amp; preview to collect a
          reference file without adding an arrangement track.
        </p>
        {refs.length > 0 && (
          <select
            aria-label="Active reference"
            value={current.id}
            onChange={(e) => {
              u.endAudition('reference')
              setKey(e.target.value)
            }}
          >
            {refs.map((r) => (
              <option value={r.id} key={r.id}>
                {u.project.assets[r.assetId].name} · {clock(r.start)}
              </option>
            ))}
          </select>
        )}
        {asset && (
          <>
            <div className="flex">
              <Field label="Start frame">
                <Num
                  label="Reference start frame"
                  value={current.start}
                  min={0}
                  onSet={(n) =>
                    edit((r) => {
                      r.start = n
                    })
                  }
                />
              </Field>
              <Field label="Native offset">
                <Num
                  label="Reference offset"
                  value={current.offset}
                  min={0}
                  max={asset.frames - 1}
                  onSet={(n) =>
                    edit((r) => {
                      r.offset = n
                    })
                  }
                />
              </Field>
              <Btn
                title="Remove reference"
                onClick={() => {
                  u.endAudition('reference')
                  u.edit('Remove reference', (s) => {
                    s.references = s.references!.filter((o) => o.id !== current.id)
                  })
                }}
              >
                Remove
              </Btn>
            </div>
          </>
        )}
      </div>
      {plan && (
        <div className="stack">
          <h3>Common audition range</h3>
          <Pair
            key={current.id + '-' + area.start + '-' + area.end}
            a={u.song}
            b={plan}
            u={u}
            owner="reference"
            title="Reference"
            from={area.start}
            to={area.end}
            init={current.gainDb}
            save={(n) =>
              edit((r) => {
                r.gainDb = n
              })
            }
          />
        </div>
      )}
    </div>
  )
}
