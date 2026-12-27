import { useState } from 'react'
import { Download, FolderOpen, Trash2 } from 'lucide-react'
import { appendRack, localRacks, MAX_RACK_BYTES, readRack, saveRack, type RackPreset } from '../rack-preset'
import { preference, remember } from '../preferences'
import { safeMode } from '../processors'
import { cleanName } from '../domain'
import { download } from '../session'
import type { Track } from '../model'
import { Btn, type Props } from './common'

const summary = (rack: RackPreset) =>
  rack.effects.length +
  (rack.effects.length === 1 ? ' insert' : ' inserts') +
  ' · ' +
  rack.macros.length +
  (rack.macros.length === 1 ? ' macro' : ' macros')
const current = () => localRacks(preference<unknown[]>('racks', []))
const message = (e: unknown) => (e instanceof Error ? e.message : 'Could not open this rack.')
export function RackPresets({ u, t }: Props & { t: Track }) {
  const [presets, setPresets] = useState(current)
  const [name, setName] = useState('')
  const [query, search] = useState('')
  const [notice, say] = useState('')
  const [error, warn] = useState('')
  const [remove, confirm] = useState<RackPreset>()
  const [candidate, review] = useState<RackPreset>()
  const blocked = t.locked || safeMode(u.song) || u.files.readOnly || !!u.audition
  function persist(value: RackPreset[]) {
    if (!remember('racks', value))
      throw Error('Local preset storage is full or offline. Download this rack instead.')
    setPresets(value)
    warn('')
  }
  function add(item: RackPreset) {
    if (presets.some((other) => other.name.toLowerCase() === item.name.toLowerCase()))
      throw Error('This name is in use. Choose a different rack name.')
    persist([item, ...presets])
    confirm(undefined)
    review(undefined)
    setName('')
    search('')
    say('Saved ' + item.name + ' in this browser.')
  }
  function load(item: RackPreset) {
    const before = u.project.head
    u.trackEdit(t.id, 'Append rack ' + item.name, (d) => appendRack(d, item))
    if (before === u.project.head) {
      warn(u.toast?.text ?? 'Could not add the rack.')
      return
    }
    say('Appended ' + summary(item) + ' to ' + t.name + '.')
    warn('')
    review(undefined)
    confirm(undefined)
  }
  function exportPreset(item: RackPreset) {
    const blob = new Blob([JSON.stringify(item, null, 2) + '\n'], { type: 'application/json' })
    if (blob.size > MAX_RACK_BYTES)
      throw Error('Rack files are limited to 1 MiB. Save this setup as a project instead.')
    download(blob, cleanName(item.name) + '.mxrack')
    warn('')
    say('Download requested for ' + item.name + '.')
  }
  function build(local: boolean) {
    try {
      const preset = saveRack(t, name.trim() || (local ? '' : t.name.slice(0, 64)))
      if (local) add(preset)
      else exportPreset(preset)
    } catch (e) {
      warn(message(e))
    }
  }
  function browse() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.mxrack,application/json'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      warn('')
      say('')
      review(undefined)
      try {
        if (file.size > MAX_RACK_BYTES) throw Error('Rack files are limited to 1 MiB.')
        const preset = readRack(await file.text())
        review(preset)
        setName(preset.name)
        confirm(undefined)
      } catch (e) {
        warn(message(e))
      }
    }
    input.click()
  }
  const matches = presets.filter((item) =>
    [item.name, ...item.effects.map((e) => e.type), ...item.macros.map((m) => m.name)]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  const dependencies = t.effects.some((e) => e.assetId)
  return (
    <details className="rack-presets">
      <summary>Rack presets</summary>
      <div className="stack">
        <small>
          Includes insert settings, parallel stages and their macro targets. Sidechains, unrelated controls,
          media and timeline automation stay in the project.
        </small>
        {dependencies && <small>Use a portable project for this rack. It depends on a media file.</small>}
        <input
          aria-label="Rack name"
          placeholder="Rack name"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex wrap">
          <Btn
            title="Save rack"
            disabled={!t.effects.length || dependencies || safeMode(u.song) || !name.trim()}
            onClick={() => build(true)}
          >
            Save
          </Btn>
          <Btn
            title="Download rack"
            disabled={!t.effects.length || dependencies || safeMode(u.song)}
            onClick={() => build(false)}
          >
            <Download /> Download
          </Btn>
          <Btn title="Import rack" onClick={browse}>
            <FolderOpen /> Import
          </Btn>
        </div>
        {error ? (
          <p role="alert" className="hot">
            {error}
          </p>
        ) : (
          notice && <small role="status">{notice}</small>
        )}
        {candidate && (
          <div className="stack rack-candidate">
            <b>{candidate.name}</b>
            <small>{summary(candidate)}</small>
            <small>{candidate.effects.map((fx) => fx.type).join(' → ')}</small>
            <div className="flex wrap">
              <Btn title="Append imported rack" disabled={blocked} onClick={() => load(candidate)}>
                Append
              </Btn>
              <Btn
                title="Keep imported rack"
                disabled={!name.trim()}
                onClick={() => {
                  try {
                    add({ ...candidate, name: name.trim() })
                  } catch (e) {
                    warn(message(e))
                  }
                }}
              >
                Keep
              </Btn>
              <Btn
                title="Dismiss imported rack"
                onClick={() => {
                  review(undefined)
                  setName('')
                  warn('')
                }}
              >
                Dismiss
              </Btn>
            </div>
          </div>
        )}
        {!!presets.length && (
          <input
            type="search"
            aria-label="Search racks"
            placeholder="Find a rack or macro"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {!!query && !matches.length && <small>No matching rack.</small>}
        {matches.map((item, i) => (
          <div key={item.name + '-' + i} className="stack rack-candidate">
            <div className="between">
              <Btn title={'Append rack ' + item.name} disabled={blocked} onClick={() => load(item)}>
                <span>{item.name}</span>
              </Btn>
              <Btn
                title={'Download preset ' + item.name}
                onClick={() => {
                  try {
                    exportPreset(item)
                  } catch (e) {
                    warn(message(e))
                  }
                }}
              >
                <Download />
              </Btn>
              <Btn title={'Delete rack preset ' + item.name} onClick={() => confirm(item)}>
                <Trash2 />
              </Btn>
            </div>
            <small>{summary(item)}</small>
            {remove === item && (
              <div className="flex wrap">
                <Btn
                  title="Confirm delete rack preset"
                  onClick={() => {
                    try {
                      persist(presets.filter((x) => x !== item))
                      confirm(undefined)
                      say('Removed ' + item.name + '.')
                    } catch (e) {
                      warn(message(e))
                    }
                  }}
                >
                  Confirm delete
                </Btn>
                <Btn title="Cancel deletion" onClick={() => confirm(undefined)}>
                  Cancel
                </Btn>
              </div>
            )}
          </div>
        ))}
      </div>
    </details>
  )
}
