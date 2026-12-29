import { lazy } from 'react'
import { InputChannels } from './InputChannels'
import { Equalizer } from './Equalizer'
import { SourcePanel } from './SourcePanel'
import { Cue } from './Cue'
import { Help } from './Help'
import { LibraryPanel } from './Library'
import { VcaPanel } from './ControlGroups'
import { PackPanel } from '../media/packs'
import { SeparationPanel } from '../separation/SeparationPanel'
import { MidiPanel } from './MidiPanel'
import { PhrasePanel } from '../phrase/PhrasePanel'
import { Sequences } from './Sequences'
import { GroovePanel } from '../groove/GroovePanel'
import { HarmonyPanel } from '../harmony/HarmonyPanel'
import { ReviewProcessors } from './ProcessorRecovery'
import { PluginPanel } from './PluginPanel'
import { InstrumentPanel } from './InstrumentPanel'
import { Settings, Diagnostics, Calibration } from './Settings'
import { NewProject, TrackSettings, Routing } from './ProjectSetup'
import { ProjectPanel } from '../storage/ProjectPanel'
import { Snapshots } from '../snapshots/Snapshots'
import { TransferPanel } from '../transfer/TransferPanel'
import { CommandPanel, ContextMenu } from './Commands'
import { Section } from './Section'
import { Versions } from './Versions'
import { ExportPanel } from '../media/ExportPanel'
import { BatchPanel } from '../media/batch/BatchPanel'
import { Save } from 'lucide-react'
import { Btn, Dialog, Field, Meter, Num, type Props } from './common'
import { StretchDialog } from './StretchDialog'
import { TimeDialog } from './TimeDialog'
import { pickers } from '../session'
import { remember } from '../studio'

import { RATE } from '../model'

function InputPanel({ u }: Props) {
  const c = u.capture
  return (
    <Dialog
      u={u}
      title="Recording input"
      footer={
        <div className="actions">
          <Btn title="Disarm all" disabled={c.busy} onClick={() => c.disarmAll()}>
            Disarm all
          </Btn>
          <Btn
            title={c.starting ? 'Cancel recording start' : c.active ? 'Finish recording' : 'Start recording'}
            className="primary"
            disabled={
              c.finishing ||
              !!c.calibration ||
              (!c.starting &&
                (c.permissionPending || (c.punch && (!u.range || u.song.loopEnabled) && !c.active)))
            }
            onClick={c.toggleRecord}
          >
            {c.starting ? 'Cancel recording start' : c.active ? 'Finish recording' : 'Start recording'}
          </Btn>
        </div>
      }
    >
      {c.error && (
        <p role="alert" className="hot">
          {c.error}
        </p>
      )}
      <Field label="Record from">
        <select
          aria-label="Record from"
          value={c.busId ?? ''}
          disabled={c.busy}
          onChange={(e) => c.chooseBus(e.target.value)}
        >
          <option value="">Device input</option>
          <optgroup label="Internal · post-fader">
            {[u.song.master, ...u.song.tracks].map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </optgroup>
        </select>
      </Field>
      {c.busId ? (
        <p>
          Recording stereo output without the click or microphone. Arm a destination track, or a new audio
          track will be created. Disable the source before playing both together.
        </p>
      ) : (
        <>
          <Field label="Input device">
            <select
              aria-label="Input device"
              value={c.device}
              disabled={c.busy}
              onChange={(e) => void c.changeDevice(e.target.value)}
            >
              <option value="">System default</option>
              {c.devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Requested input channels">
            <select
              aria-label="Requested input channels"
              value={c.requestedChannels}
              disabled={c.busy || c.permissionPending}
              onChange={(e) => void c.requestChannels(+e.target.value)}
            >
              {[1, 2, 4, 6, 8].map((n) => (
                <option key={n} value={n}>
                  {n === 2 ? '2 · stereo default' : n}
                </option>
              ))}
            </select>
          </Field>
          <small>
            Changing the request reconnects the input and resets track assignments. The device and browser
            determine the available count.
          </small>
          {c.stream ? (
            <>
              <Meter id="input" label="Input" />
              <label>
                <input
                  type="checkbox"
                  checked={c.monitor}
                  disabled={!!c.calibration || c.wired}
                  onChange={(e) => c.enableMonitor(e.target.checked)}
                />{' '}
                Monitor through headphones{c.vocal ? ' · tuned' : ''}
              </label>
              <p>
                {c.wired
                  ? 'Remove the wired loop and uncheck the wiring confirmation to enable monitoring.'
                  : 'Keep monitoring off when using speakers to prevent feedback.'}
              </p>
            </>
          ) : (
            <div className="flex">
              <Btn
                title="Connect input"
                disabled={c.permissionPending}
                onClick={async () => {
                  if (!c.armed.size) {
                    const key = u.track?.kind === 'audio' && !u.track.locked ? u.trackId : u.addTrack()
                    if (key) await c.toggle(key)
                  } else await c.connect()
                }}
              >
                Connect input
              </Btn>
              <Btn title="Import instead" onClick={() => u.files.choose()}>
                Import instead
              </Btn>
            </div>
          )}
          <Btn title="Vocal studio" disabled={c.busy} onClick={() => u.open('vocal')}>
            Vocal studio
          </Btn>
          {c.stream && <Calibration key={c.key} u={u} />}
        </>
      )}
      <InputChannels u={u} />
      <div className="flex wrap">
        <Field label="Count-in">
          <select
            aria-label="Count-in"
            value={c.count}
            onChange={(e) => {
              c.count = +e.target.value
              remember('countIn', c.count)
              u.notify()
            }}
          >
            {[0, 1, 2, 3, 4, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? '1 beat' : n ? n + ' beats' : 'Off'}
              </option>
            ))}
          </select>
        </Field>
        {!c.busId && (
          <Field label="Placement advance (48 kHz frames)">
            <Num
              label="Placement advance"
              value={c.offset}
              min={-RATE}
              max={RATE}
              disabled={c.busy}
              onSet={(v) => c.setOffset(v)}
            />
          </Field>
        )}
      </div>
      {!c.busId && (
        <small>
          Positive advances the clip, negative delays it. The original take is preserved. Recheck after
          changing the system output or driver settings.
        </small>
      )}
      <label>
        <input
          type="checkbox"
          checked={c.replace}
          onChange={(e) => {
            c.replace = e.target.checked
            u.notify()
          }}
        />{' '}
        Replace clips in recorded range
      </label>
      <label>
        <input
          type="checkbox"
          checked={c.punch}
          onChange={(e) => {
            c.punch = e.target.checked
            u.notify()
          }}
        />{' '}
        Punch into time selection
      </label>
      {c.punch && (
        <>
          <div className="time-grid">
            <Field label="Pre-roll (ms)">
              <Num
                label="Pre-roll"
                value={c.preRoll}
                min={0}
                max={60000}
                onSet={(n) => {
                  c.preRoll = n
                  remember('preRoll', n)
                  u.notify()
                }}
              />
            </Field>
            <Field label="Post-roll (ms)">
              <Num
                label="Post-roll"
                value={c.postRoll}
                min={0}
                max={60000}
                onSet={(n) => {
                  c.postRoll = n
                  remember('postRoll', n)
                  u.notify()
                }}
              />
            </Field>
          </div>
          {u.range && !u.song.loopEnabled ? (
            <small>Auto-stop after frame {u.range.end} and post-roll. Loop takes require Punch off.</small>
          ) : (
            <Btn title="Set punch range" onClick={() => u.open('time')}>
              Select a range and turn off loop
            </Btn>
          )}
        </>
      )}
    </Dialog>
  )
}
const DawprojectPanel = lazy(async () => ({ default: (await import('../dawproject/Panel')).DawprojectPanel }))
const Alternates = lazy(async () => ({ default: (await import('../arrangements/Alternates')).Alternates }))
const ArticulationPanel = lazy(async () => ({
  default: (await import('../articulations/ArticulationPanel')).ArticulationPanel,
}))
const ReleasePanel = lazy(async () => ({ default: (await import('../release/ReleasePanel')).ReleasePanel }))
const AafPanel = lazy(async () => ({ default: (await import('../aaf/Panel')).AafPanel }))
const PatchPanel = lazy(async () => ({ default: (await import('../patch/PatchPanel')).PatchPanel }))
const SpatialPanel = lazy(async () => ({ default: (await import('../spatial/SpatialPanel')).SpatialPanel }))
const ShowPanel = lazy(async () => ({ default: (await import('../show/ShowPanel')).ShowPanel }))
const ConformPanel = lazy(async () => ({ default: (await import('../conform/ConformPanel')).ConformPanel }))
const BackingPanel = lazy(async () => ({
  default: (await import('../vocal/backing/BackingPanel')).BackingPanel,
}))
const LabPanel = lazy(async () => ({ default: (await import('../vst3/LabPanel')).LabPanel }))
const WebClapPanel = lazy(async () => ({ default: (await import('../webclap/WebClapPanel')).WebClapPanel }))
const VocalPanel = lazy(async () => ({ default: (await import('../vocal/VocalPanel')).VocalPanel }))
const AdrPanel = lazy(async () => ({ default: (await import('../adr/AdrPanel')).AdrPanel }))
const PortablePrintPanel = lazy(async () => ({
  default: (await import('../portable-print/Panel')).PortablePrintPanel,
}))
const StudioTools = lazy(async () => ({ default: (await import('./StudioTools')).StudioTools }))
export function Panels({ u }: Props) {
  const p = u.panel
  if (!p) return u.contextMenu ? <ContextMenu u={u} /> : null
  if (p === 'new') return <NewProject u={u} />
  if (p === 'track') return <TrackSettings u={u} />
  if (p === 'routing') return <Routing u={u} />
  if (p === 'section') return <Section u={u} />
  if (p === 'arrangements') return <Alternates u={u} />
  if (p === 'shortcuts' || p === 'palette') return <CommandPanel key={p} u={u} />
  if (p === 'packs') return <PackPanel u={u} />
  if (p === 'backing') return <BackingPanel u={u} />
  if (p === 'vst3') return <LabPanel u={u} />
  if (p === 'webclap') return <WebClapPanel u={u} />
  if (p === 'vocal') return <VocalPanel u={u} />
  if (p === 'separation') return <SeparationPanel u={u} />
  if (p === 'eq') return <Equalizer u={u} />
  if (p === 'source') return <SourcePanel u={u} />
  if (p === 'cue') return <Cue u={u} />
  if (p === 'vca') return <VcaPanel u={u} />
  if (p === 'library') return <LibraryPanel u={u} />
  if (p === 'plugin') return <PluginPanel u={u} />
  if (p === 'midi') return <MidiPanel u={u} />
  if (p === 'phrase') return <PhrasePanel u={u} />
  if (p === 'sequences') return <Sequences u={u} />
  if (p === 'groove') return <GroovePanel u={u} />
  if (p === 'harmony') return <HarmonyPanel u={u} />
  if (p === 'articulations') return <ArticulationPanel u={u} />
  if (p === 'instruments') return <InstrumentPanel u={u} />
  if (p === 'input') return <InputPanel u={u} />
  if (p === 'export' || p === 'batch')
    return (
      <ReviewProcessors u={u}>
        {p === 'batch' ? <BatchPanel u={u} /> : <ExportPanel u={u} />}
      </ReviewProcessors>
    )
  if (p === 'versions') return <Versions u={u} />
  if (p === 'portable')
    return (
      <Dialog u={u} title="Portable project">
        <p>
          Includes original media, recordings and instruments. Browser storage belongs to this site and can be
          cleared. Keep a portable backup.
        </p>
        <Btn
          title="Download full history"
          className="primary"
          onClick={() => {
            u.open()
            void u.files.portable()
          }}
        >
          <Save />
          Download full history
        </Btn>
        {pickers.showSaveFilePicker && (
          <Btn
            title="Save full history as"
            onClick={() => {
              u.open()
              void u.files.portable(true, true)
            }}
          >
            Save full history as…
          </Btn>
        )}
        <Btn
          title="Download current revision only"
          onClick={() => {
            u.open()
            void u.files.portable(false)
          }}
        >
          Download current revision only
        </Btn>
        <small>Current-only copies omit undo, other versions, branches and unused files.</small>
        <Btn title="Portable prints" onClick={() => u.open('portable-print')}>
          Portable prints
        </Btn>
        <small>
          Include a rendered mix and individual channels alongside editable sources for a collaborator.
        </small>
      </Dialog>
    )
  if (p === 'stretch') return <StretchDialog u={u} />
  if (p === 'time') return <TimeDialog u={u} />
  if (p === 'diagnostics') return <Diagnostics u={u} />
  if (p === 'settings') return <Settings u={u} />
  if (p === 'portable-print') return <PortablePrintPanel u={u} />
  if (p === 'tools') return <StudioTools u={u} />
  if (p === 'project') return <ProjectPanel u={u} />
  if (p === 'show') return <ShowPanel u={u} />
  if (p === 'patch') return <PatchPanel u={u} />
  if (p === 'spatial')
    return (
      <ReviewProcessors u={u}>
        <SpatialPanel u={u} />
      </ReviewProcessors>
    )
  if (p === 'release') return <ReleasePanel u={u} />
  if (p === 'snapshots') return <Snapshots u={u} />
  if (p === 'transfer') return <TransferPanel u={u} />
  if (p === 'dawproject') return <DawprojectPanel u={u} />
  if (p === 'aaf') return <AafPanel u={u} />
  if (p === 'conform') return <ConformPanel u={u} />
  if (p === 'adr') return <AdrPanel u={u} />
  return <Help u={u} />
}
