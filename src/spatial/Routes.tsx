import { Plus, Trash2 } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { id } from '../domain'
import type { Track } from '../model'
import { Btn, Num, type Props } from '../ui/common'
import {
  layouts,
  pairs,
  ROUTE_LIMIT,
  type Signal,
  type SpatialFeed,
  type SpatialProfile,
  type SpatialRoute,
  type Speaker,
} from './model'

export type Edit = (label: string, apply: (profile: SpatialProfile) => void) => void
export type Input = { track: Track; count: number }

export function inputs({ song, project }: Props['u']): Input[] {
  return [song.master, ...song.tracks].map((track) => {
    let count = Infinity
    for (const c of track.clips)
      if (c.kind === 'audio' && !c.muted) {
        const a = Object.hasOwn(project.assets, c.assetId) ? project.assets[c.assetId] : undefined
        count = Math.min(count, a?.channels ?? 0)
      }
    return { track, count: count === Infinity ? 0 : count }
  })
}

export function nativeMap(trackId: string, order: readonly Speaker[]): SpatialRoute[] {
  return order.map((to, signal) => ({ trackId, signal, id: id(), to, gainDb: 0 }))
}
const labels = { left: 'Left', right: 'Right', mid: 'Mid (L + R) / 2', side: 'Side (L − R) / 2' } as const
const signals = Object.keys(labels) as (keyof typeof labels)[]

export function TrackSelect({
  list,
  value,
  onChange,
  label,
}: {
  list: Input[]
  value: string
  onChange: (id: string) => void
  label: string
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {list.map(({ track: t }, i) => (
        <option key={t.id} value={t.id}>
          {i ? i + ' · ' : ''}
          {t.name}
          {t.muted ? ' · muted' : ''}
        </option>
      ))}
    </select>
  )
}

export function SourceFields({
  list,
  feed,
  label,
  set,
}: {
  list: Input[]
  feed: SpatialFeed
  label: string
  set: (delta: Partial<SpatialFeed>) => void
}) {
  const count = list.find((v) => v.track.id === feed.trackId)?.count ?? 0
  const numeric = typeof feed.signal === 'number'
  return (
    <>
      <TrackSelect
        label={'Source ' + label}
        list={list}
        value={feed.trackId}
        onChange={(trackId) => {
          const available = list.find((v) => v.track.id === trackId)?.count ?? 0
          const signal = typeof feed.signal === 'number' && feed.signal >= available ? 'mid' : feed.signal
          set({ trackId, signal })
        }}
      />
      <select
        aria-label={'Signal ' + label}
        className={numeric ? 'sp-raw' : ''}
        value={feed.signal}
        onChange={(e) => {
          const v = e.target.value
          set({ signal: /^\d+$/.test(v) ? Number(v) : (v as Signal) })
        }}
      >
        <optgroup label="After fader">
          {signals.map((k) => (
            <option value={k} key={k}>
              {labels[k]}
            </option>
          ))}
        </optgroup>
        {count > 0 && (
          <optgroup label="Before mixer">
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i}>
                Media {i + 1}
              </option>
            ))}
          </optgroup>
        )}
        {typeof feed.signal === 'number' && feed.signal >= count && (
          <option value={feed.signal}>Missing {feed.signal + 1}</option>
        )}
      </select>
    </>
  )
}

export function FeedLevel({
  feed,
  label,
  set,
}: {
  feed: SpatialFeed
  label: string
  set: (delta: Partial<SpatialFeed>) => void
}) {
  return (
    <>
      <Num
        label={'Gain dB ' + label}
        value={feed.gainDb}
        min={-96}
        max={24}
        digits={2}
        step={0.1}
        onSet={(gainDb) => set({ gainDb })}
      />
      <Btn
        title={'Invert polarity ' + label}
        active={!!feed.polarity}
        onClick={() => set({ polarity: !feed.polarity })}
      >
        <span aria-hidden="true">Ø</span>
      </Btn>
      <Btn title={'Mute ' + label} active={!!feed.muted} onClick={() => set({ muted: !feed.muted })}>
        <span aria-hidden="true">M</span>
      </Btn>
    </>
  )
}

type RouteProps = { profile: SpatialProfile; list: Input[]; source: Input; speaker: Speaker; edit: Edit }
export function Routes({ profile, list, source, speaker, edit }: RouteProps) {
  const order: readonly Speaker[] = layouts[profile.layout]
  const rows = profile.routes
  const scroll = useRef<HTMLDivElement>(null)
  const newRow = useRef(false)
  useLayoutEffect(() => {
    const list = scroll.current
    if (!list) return
    const row = newRow.current ? list.lastElementChild : list.querySelector('.sp-selected')
    newRow.current = false
    if (!(row instanceof HTMLElement)) return
    const top = row.offsetTop - list.scrollTop
    if (top < 24 || top + row.offsetHeight > list.clientHeight)
      list.scrollTop = Math.max(0, row.offsetTop - 24)
  }, [profile.id, speaker, rows.length])
  const left = order.find((k) => (k === speaker && pairs[k]) || pairs[k] === speaker)
  function add(pair: boolean) {
    newRow.current = true
    edit(pair ? 'Add panned spatial send' : 'Add spatial send', (p) => {
      p.routes.push({
        id: id(),
        trackId: source.track.id,
        signal: 'mid',
        to: pair ? left! : speaker,
        gainDb: 0,
        ...(pair ? { pan: 0 } : {}),
      })
    })
  }
  function map() {
    if (
      rows.length &&
      !window.confirm(
        'Replace all ' +
          rows.length +
          ' bed sends with ordered media channels from ' +
          source.track.name +
          '? Undo restores the original map.',
      )
    )
      return
    edit('Map discrete media channels', (p) => {
      p.routes = nativeMap(source.track.id, order)
    })
  }
  const assigned = new Set<Speaker>()
  const repeated = new Set<string>()
  let duplicate = false,
    media = false
  for (const r of rows) {
    if (r.muted) continue
    assigned.add(r.to)
    if (r.pan !== undefined) assigned.add(pairs[r.to]!)
    media ||= typeof r.signal === 'number'
    const key = JSON.stringify([r.trackId, r.signal, r.to, r.pan])
    if (repeated.has(key)) duplicate = true
    repeated.add(key)
  }
  const empty = order.filter((s) => !assigned.has(s))
  return (
    <div className="sp-matrix">
      <div className="sp-actions">
        <Btn
          title={'Add send to ' + speaker}
          disabled={rows.length >= ROUTE_LIMIT}
          onClick={() => add(false)}
        >
          <Plus /> Add send to {speaker}
        </Btn>
        {left && (
          <Btn
            title={'Pan across ' + left + ' / ' + pairs[left]}
            disabled={rows.length >= ROUTE_LIMIT}
            onClick={() => add(true)}
          >
            Pan across {left} / {pairs[left]}
          </Btn>
        )}
        <Btn title="Map media in order" disabled={source.count < order.length} onClick={map}>
          Map media in order
        </Btn>
        <small>
          {rows.length} {rows.length === 1 ? 'send' : 'sends'}
        </small>
      </div>
      <div ref={scroll} className="sp-route-list" aria-label="Spatial sends" role="region">
        {rows.length > 0 && (
          <div className="sp-route sp-legend" aria-hidden="true">
            <span>Source</span>
            <span>Signal</span>
            <span>Speaker</span>
            <span>Pan %</span>
            <span>Gain dB</span>
          </div>
        )}
        {!rows.length && (
          <p className="sp-empty">
            Pick a speaker and add a send, or map a multichannel file in the order shown.
          </p>
        )}
        {rows.map((r, i) => {
          const label = 'send ' + (i + 1)
          function set(delta: Partial<SpatialRoute>) {
            edit('Change spatial send', (p) => {
              const row = p.routes.find((v) => v.id === r.id)
              if (!row) return
              Object.assign(row, delta)
              if ('pan' in delta && delta.pan === undefined) delete row.pan
            })
          }
          return (
            <div
              key={r.id}
              className={
                'sp-route' +
                (r.to === speaker || (r.pan !== undefined && pairs[r.to] === speaker) ? ' sp-selected' : '')
              }
            >
              <SourceFields label={label} list={list} feed={r} set={set} />
              <select
                aria-label={'Speaker ' + label}
                value={r.pan === undefined ? r.to : 'pair-' + r.to}
                onChange={(e) => {
                  const [prefix, value] = e.target.value.split('-')
                  if (prefix === 'pair') set({ to: value as Speaker, pan: r.pan ?? 0 })
                  else set({ to: prefix as Speaker, pan: undefined })
                }}
              >
                <optgroup label="Discrete speaker">
                  {order.map((key) => (
                    <option key={key}>{key}</option>
                  ))}
                </optgroup>
                <optgroup label="Equal power">
                  {order
                    .filter((s) => pairs[s])
                    .map((s) => (
                      <option key={s} value={'pair-' + s}>
                        {s} / {pairs[s]}
                      </option>
                    ))}
                </optgroup>
              </select>
              {r.pan === undefined ? (
                <span className="sp-no-pan" aria-hidden="true">
                  —
                </span>
              ) : (
                <Num
                  label={'Pan percent ' + label}
                  value={100 * r.pan}
                  digits={1}
                  step={0.1}
                  min={-100}
                  max={100}
                  onSet={(v) => set({ pan: v / 100 })}
                />
              )}
              <FeedLevel feed={r} label={label} set={set} />
              <Btn
                title={'Remove ' + label}
                onClick={() =>
                  edit('Remove spatial send', (p) => {
                    p.routes = p.routes.filter((v) => v.id !== r.id)
                  })
                }
              >
                <Trash2 />
              </Btn>
            </div>
          )
        })}
      </div>
      <div className="sp-notes">
        {empty.length > 0 && <small>Unassigned · {empty.join('  ')}</small>}
        {duplicate && <small className="sp-alert">Repeated sends sum at their destination.</small>}
        <small>
          {media
            ? 'Media numbers follow source-file order. Clip gain, fades, timing, mute and solo apply. Media skips mixer EQ, pan and faders.'
            : 'Left, right, mid and side follow stereo inserts, pan and faders. Routes from different stages sum together.'}
        </small>
        {source.count < order.length && (
          <small>Ordered mapping needs {order.length} media channels on every active audio clip.</small>
        )}
      </div>
    </div>
  )
}
