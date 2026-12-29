import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Btn } from '../ui/common'
import { summary, type Channel, type Overview } from './summary'

export function Devices({ channel }: { channel: Channel }) {
  return (
    <details className="pp-device">
      <summary>
        {channel.devices.length
          ? channel.devices.length + (channel.devices.length === 1 ? ' device' : ' devices')
          : 'Routing'}
        {channel.issues > 0 && <span className="pp-alert"> · {channel.issues} unavailable</span>}
      </summary>
      <pre>{summary(channel)}</pre>
    </details>
  )
}
export function Chooser({
  inventory,
  selected,
  set,
  restore,
}: {
  inventory: Overview
  selected: ReadonlySet<string>
  set: (n: Set<string>) => void
  restore: boolean
}) {
  const [filter, search] = useState('')
  const [start, page] = useState(0)
  const [missing, focus] = useState(false)
  const channels = inventory.channels.slice(1)
  const query = filter.trim().toLowerCase()
  const visible = inventory.channels.filter(
    (c) =>
      (!missing || c.issues > 0) &&
      (!query ||
        [c.track.name, c.role, ...c.devices.map((d) => d.type)].some((v) => v.toLowerCase().includes(query))),
  )
  const end = Math.min(visible.length, start + 32)
  const deviceCount = channels.filter((c) => c.devices.length).length
  const picked = channels.filter((c) => selected.has(c.track.id) && c.devices.length).length
  return (
    <div className="pp-card">
      <div className="pp-head">
        <strong>
          {restore ? 'Editable channels' : 'Separate prints'} · {selected.size} of {channels.length}
        </strong>
        <div className="pp-actions">
          <Btn title="Select all channels" onClick={() => set(new Set(channels.map((c) => c.track.id)))}>
            All
          </Btn>
          <Btn
            title="Select channels with devices"
            onClick={() => set(new Set(channels.filter((c) => c.devices.length).map((c) => c.track.id)))}
          >
            With devices
          </Btn>
          <Btn title={restore ? 'Select none' : 'Print full mix only'} onClick={() => set(new Set())}>
            {restore ? 'None' : 'Mix only'}
          </Btn>
        </div>
      </div>
      {(inventory.channels.length > 6 || inventory.issues > 0) && (
        <div className="pp-search">
          <input
            aria-label="Find a track or device"
            type="search"
            placeholder="Find a track or device"
            value={filter}
            onChange={(e) => {
              search(e.target.value)
              page(0)
            }}
          />
          {inventory.issues > 0 && (
            <label>
              <input
                type="checkbox"
                checked={missing}
                onChange={(e) => {
                  focus(e.target.checked)
                  page(0)
                }}
              />
              Needs review
            </label>
          )}
          {visible.length > 32 && (
            <div className="pp-actions">
              <Btn title="Earlier channels" disabled={!start} onClick={() => page(start - 32)}>
                <ChevronLeft />
              </Btn>
              <small>
                {start + 1}–{end} of {visible.length}
              </small>
              <Btn title="More channels" disabled={end === visible.length} onClick={() => page(start + 32)}>
                <ChevronRight />
              </Btn>
            </div>
          )}
        </div>
      )}
      <div className="pp-list" role="region" aria-label="Source channels" tabIndex={0}>
        {visible.slice(start, end).map((c) => {
          const t = c.track
          const master = t.kind === 'master'
          return (
            <div key={t.id} className="pp-item">
              <label>
                {master ? (
                  <i className="pp-swatch" style={{ background: t.color }} />
                ) : (
                  <input
                    type="checkbox"
                    aria-label={(restore ? 'Copy ' : 'Print ') + t.name}
                    checked={selected.has(t.id)}
                    onChange={(e) => {
                      const next = new Set(selected)
                      if (e.target.checked) next.add(t.id)
                      else next.delete(t.id)
                      set(next)
                    }}
                  />
                )}
                <span>
                  <b>{t.name}</b>
                  <small>
                    {master ? (restore ? 'Master · project copy only' : 'Full mix · included') : c.role}
                    {c.switches.length > 0 ? ' · ' + c.switches.join(' · ') : ''}
                  </small>
                </span>
              </label>
              <Devices channel={c} />
            </div>
          )
        })}
        {!visible.length && <small>No matching channels.</small>}
      </div>
      {!restore && (
        <small>
          {picked < deviceCount &&
            deviceCount -
              picked +
              (deviceCount - picked === 1 ? ' device channel' : ' device channels') +
              ' will have no separate print. '}
          All tracks, inactive takes, hidden material and original media referenced by this revision are
          included.
        </small>
      )}
    </div>
  )
}
