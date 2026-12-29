import { useState } from 'react'
import { AudioLines, Plus, Star } from 'lucide-react'
import { findTrack, fx } from '../domain'
import { effectSpecs } from '../engine/effects'
import { processorIssues, safeMode, switchSafeMode } from '../processors'
import { MissingProcessors } from './ProcessorRecovery'
import { preference, remember } from '../studio'
import { Btn, Dialog, type Props } from './common'

export function PluginPanel({ u }: Props) {
  const [filter, setFilter] = useState(''),
    [category, setCategory] = useState('All'),
    [starred, setStarred] = useState(() => preference<string[]>('plugins', []))
  const [key, setKey] = useState(u.trackId || 'master')
  const channels = [...u.song.tracks, u.song.master]
  const t = findTrack(u.song, key) ?? u.song.master
  const available = Object.entries(effectSpecs)
  const missing = processorIssues(u.song)
  const safe = safeMode(u.song)
  const toggleSafe = () =>
    u.edit(safe ? 'Restore insert states' : 'Safe mode · bypass inserts', switchSafeMode)
  const choices = available.filter(
    ([type, spec]) =>
      (category === 'All' ||
        (category === 'Favorites' ? starred.includes(type) : spec.category === category)) &&
      (spec.name + ' ' + spec.category + ' ' + type).toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <Dialog u={u} title="Processor manager" wide>
      <div className="flex wrap">
        <input
          type="search"
          placeholder="Search processors"
          aria-label="Search processors"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select aria-label="Filter category" value={category} onChange={(e) => setCategory(e.target.value)}>
          {['All', 'Favorites', ...new Set(available.map(([, v]) => v.category))].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select aria-label="Receiving channel" value={key} onChange={(e) => setKey(e.target.value)}>
          {channels.map((d) => (
            <option value={d.id} key={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <Btn title="WebCLAP plug-ins" disabled={u.capture.busy} onClick={() => u.open('webclap')}>
        WebCLAP plug-ins
      </Btn>
      <MissingProcessors u={u} items={missing} />
      <div className="processor-list">
        {choices.map(([type, v]) => (
          <div className="processor" key={type}>
            <Btn
              title={'Favorite ' + v.name}
              active={starred.includes(type)}
              onClick={() => {
                const next = starred.includes(type) ? starred.filter((v) => v !== type) : [...starred, type]
                remember('plugins', next)
                setStarred(next)
              }}
            >
              <Star />
            </Btn>
            <span>
              <strong>{v.name}</strong>
              <small>
                {v.category} · {Object.keys(v.params).length} controls
              </small>
            </span>
            <Btn
              title={'Insert ' + v.name}
              disabled={!!t.frozen || safe}
              onClick={() => {
                u.trackEdit(t.id, 'Add ' + v.name, (d) => {
                  d.effects.push(fx(type))
                })
                u.inspector = true
                u.select(t.id)
                u.open()
              }}
            >
              <Plus />
            </Btn>
          </div>
        ))}
        {!choices.length && <p>No matching processors.</p>}
      </div>

      {t.frozen && <p>Unfreeze this track before adding processors.</p>}
      <div className="between wrap">
        <Btn title="Portable prints" onClick={() => u.open('portable-print')}>
          Portable prints
        </Btn>
        <Btn title="Browse instruments" onClick={() => u.open('instruments')}>
          <AudioLines />
          Browse instruments
        </Btn>
        <Btn
          title={safe ? 'Restore bypassed inserts' : 'Safe mode · bypass all inserts'}
          active={safe}
          disabled={!safe && !channels.some((t) => t.effects.some((e) => e.enabled))}
          onClick={toggleSafe}
        >
          {safe ? 'Restore bypassed inserts' : 'Safe mode · bypass all inserts'}
        </Btn>
      </div>
      <p>
        Safe mode records an undoable bypass in the project. Only bundled processors run. Project files cannot
        load executable modules.
      </p>
    </Dialog>
  )
}
