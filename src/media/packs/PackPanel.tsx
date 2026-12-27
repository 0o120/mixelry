import { useState } from 'react'
import { Download, FileMusic, FolderOpen, KeyboardMusic, Plus, TriangleAlert } from 'lucide-react'
import type { Blobs, Instrument, Track } from '../../model'
import { download } from '../../session'
import { Btn, Dialog, Field, type Props } from '../../ui/common'
import { safeName } from '../delivery'
import { mediaTask } from '../index'
import { discard, installPack, mapPreset, pending } from './import'
import { samplerAssets } from './mapping'
import type { Provenance } from './types'
import './packs.css'

function mappedCount(instrument: Instrument): number {
  let count = instrument.zones?.length || Number(!!instrument.assetId)
  for (const layer of instrument.layers ?? []) count += mappedCount(layer)
  return count
}

const amount = (count: number, noun: string) => count + ' ' + noun + (count === 1 ? '' : 's')

function SavePack({ u, track }: Props & { track: Track }) {
  const instrument = track.instrument!
  let ids: string[] = []
  let error = ''
  try {
    ids = [...samplerAssets(instrument)]
    if (!ids.length) error = 'Map at least one sample before collecting a pack.'
    else if (ids.some((id) => !u.library.has(id))) error = 'Relink missing samples before exporting.'
    else if (ids.some((id) => u.project.assets[id]?.metadata?.pictureKind))
      error = 'Bounce the audio from a video to a separate WAV before collecting its samples.'
    else if (ids.some((id) => u.sources[id]?.stream))
      error = 'Bounce short regions before collecting a long streamed file.'
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const metadata = ids.map((id) => u.project.assets[id]?.metadata)
  const first = metadata[0]
  const labels = new Map(u.song.collection?.map((entry) => [entry.assetId, entry.license]))
  const rights = ids.map(
    (id, i) => labels.get(id) || metadata[i]?.packLicense || metadata[i]?.mixelryLicense || '',
  )
  const common =
    metadata.length > 0 &&
    metadata.every(
      (m) =>
        m?.sourceHash === first?.sourceHash &&
        m?.packAuthor === first?.packAuthor &&
        m?.packOrigin === first?.packOrigin,
    )
  const uniform = rights.every((license) => license === rights[0])
  const [name, setName] = useState(track.name)
  const [author, setAuthor] = useState(common ? (first?.packAuthor ?? '') : '')
  const [license, setLicense] = useState(uniform ? (rights[0] ?? '') : '')
  const save = () => {
    const samples: Blobs = new Map()
    const names: Record<string, string> = {}
    for (const id of ids) {
      const file = u.library.get(id)
      if (!file) return u.warn('One or more samples are missing.')
      samples.set(id, file.blob)
      names[id] = file.asset.name
    }
    const credit: Provenance = {
      name: name.trim(),
      author: author.trim(),
      license: license.trim(),
      origin: common && first?.packOrigin ? first.packOrigin : 'mixelry sampler',
      ...(common && first?.sourceHash ? { sourceHash: first.sourceHash } : {}),
    }
    u.open()
    void u.work('Collect instrument pack', async (job) => {
      const pack = { credit, instrument, samples, names }
      const blob = await mediaTask<Blob>({ op: 'packExport', pack }, job)
      job.signal?.throwIfAborted()
      download(blob, safeName(credit.name) + '.mxpack')
      u.alert('Instrument pack download requested · ' + ids.length + ' samples')
    })
  }
  return (
    <>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <>
          <div className="packs-pair">
            <Field label="Pack name">
              <input value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Pack author">
              <input value={author} maxLength={512} onChange={(e) => setAuthor(e.target.value)} />
            </Field>
          </div>
          <Field label="License or rights">
            <input
              placeholder="Use the source’s stated terms"
              value={license}
              maxLength={2048}
              onChange={(e) => setLicense(e.target.value)}
            />
          </Field>
          {!uniform && (
            <details>
              <summary>Review the different sample credits before exporting</summary>
              <small>Pack credits apply to all samples. Include the terms for each source.</small>
              {ids.map((id, i) => (
                <p key={id}>
                  {u.project.assets[id].name} · {rights[i] || 'No rights note recorded'}
                </p>
              ))}
            </details>
          )}
          <small>
            Collects {amount(mappedCount(instrument), 'region')} and {amount(ids.length, 'original sample')}.
            Track effects, routing and MIDI stay in the project. Only share sounds you have permission to
            distribute.
          </small>
          <div className="actions">
            <Btn title="Export instrument pack" className="primary" disabled={!name.trim()} onClick={save}>
              <Download />
              Export instrument pack
            </Btn>
          </div>
        </>
      )}
    </>
  )
}

export function PackPanel({ u }: Props) {
  const entry = pending(u)
  const bank = entry?.bank
  const pack = entry?.ready
  const tracks = u.song.tracks.filter((t) => t.instrument?.type === 'sampler')
  const [selected, setSelected] = useState(u.trackId)
  const [collect, setCollect] = useState(false)
  const track = tracks.find((t) => t.id === selected) ?? tracks[0]
  const [filter, setFilter] = useState('')
  const [index, setIndex] = useState(bank?.index ?? 0)
  const matches =
    bank?.summary.presets.filter((p) =>
      (p.bank + '/' + p.program + ' ' + p.name).toLowerCase().includes(filter.trim().toLowerCase()),
    ) ?? []
  const active = matches.find((p) => p.index === index) ?? matches[0]
  const choose = (directory: boolean) => {
    const files = document.createElement('input')
    files.type = 'file'
    files.multiple = true
    if (directory) files.webkitdirectory = true
    files.onchange = () => {
      if (files.files?.length) {
        u.open()
        void u.files.import(Array.from(files.files))
      }
    }
    files.click()
  }
  const credit = pack?.credit ?? bank?.summary.credit
  return (
    <Dialog u={u} title="Instrument packs" wide>
      <div className="packs">
        <div className="packs-group">
          <h3>Local files</h3>
          <div className="flex wrap">
            <Btn title="Choose files" onClick={() => choose(false)}>
              <FileMusic />
              Choose files
            </Btn>
            {'webkitdirectory' in HTMLInputElement.prototype && (
              <Btn title="Choose SFZ folder" onClick={() => choose(true)}>
                <FolderOpen />
                SFZ folder
              </Btn>
            )}
          </div>
          <p>
            Drop one SoundFont 2 bank, a .mxpack file, or an SFZ definition with its samples. Everything stays
            on this device.
          </p>
          <details>
            <summary>Supported mapping</summary>
            <p>
              PCM SoundFont 2 with key and velocity ranges, loop points, pan, pitch, attenuation and basic
              envelopes. ROM samples, compressed banks and modulators are unavailable.
            </p>
            <p>
              SFZ supports relative local sample names, key and velocity ranges, one-shot regions, loops,
              gain, tuning, pan, envelopes and round robin. Choose all files together. Includes and network
              paths are rejected.
            </p>
            <p>
              Use up to 512 samples and 4,096 regions per instrument. SF2 and SFZ use mono or stereo samples.
              A mixelry pack can retain mapped channels from multichannel sources. Each sample must fit 64 MiB
              decoded and all samples together must fit 192 MiB.
            </p>
          </details>
          {credit && (
            <div className="packs-credit">
              <strong>{credit.name}</strong>
              <small>{credit.origin}</small>
              {credit.author && <small>{credit.author}</small>}
              <small>{credit.license || 'No rights statement supplied.'}</small>
            </div>
          )}
          {entry && (
            <Btn title="Clear pending import" onClick={() => discard(u)}>
              Clear pending import
            </Btn>
          )}
          {entry && track && (
            <Btn
              title={collect ? 'Return to import' : 'Export current sampler'}
              onClick={() => setCollect(!collect)}
            >
              {collect ? 'Return to import' : 'Export current sampler'}
            </Btn>
          )}
        </div>
        <div className="packs-group">
          {bank && !collect && (
            <>
              <h3>SoundFont presets</h3>
              <small>
                {amount(bank.summary.presets.length, 'preset')} · {amount(bank.summary.sampleCount, 'sample')}{' '}
                · {bank.summary.depth} bit
              </small>
              <input
                type="search"
                aria-label="Find preset"
                placeholder="Find by name, bank or program"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              {active ? (
                <>
                  <Field label="Bank and program">
                    <select
                      aria-label="Bank preset"
                      value={active.index}
                      onChange={(e) => setIndex(+e.target.value)}
                    >
                      {matches.map((p) => (
                        <option key={p.index} value={p.index}>
                          {p.bank}/{p.program} · {p.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {(!pack || bank.index !== active.index) && (
                    <Btn
                      title="Map preset"
                      className="primary"
                      onClick={() => void mapPreset(u, active.index)}
                    >
                      <KeyboardMusic />
                      Map preset
                    </Btn>
                  )}
                </>
              ) : (
                <p>No matching presets.</p>
              )}
            </>
          )}
          {pack && !collect && (!bank || bank.index === active?.index) && (
            <>
              <h3>Ready to add</h3>
              <strong>{pack.credit.name}</strong>
              <small>
                {amount(pack.files.length, 'sample')} · {amount(mappedCount(pack.instrument), 'zone')} ·{' '}
                {amount(1 + (pack.instrument.layers?.length ?? 0), 'layer')}
              </small>
              {pack.warnings.map((w) => (
                <div className="packs-warning" key={w}>
                  <TriangleAlert />
                  {w}
                </div>
              ))}
              <Btn title="Add instrument to project" className="primary" onClick={() => installPack(u)}>
                <Plus />
                Add instrument to project
              </Btn>
            </>
          )}
          {(!entry || collect) && (
            <>
              <h3>Export a sampler</h3>
              {track ? (
                <>
                  <Field label="Sampler track">
                    <select value={track.id} onChange={(e) => setSelected(e.target.value)}>
                      {tracks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <SavePack key={track.id} u={u} track={track} />
                </>
              ) : (
                <p>
                  Import an instrument or map a sample to a sampler track. Then collect the instrument and its
                  original audio into a portable .mxpack file.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
