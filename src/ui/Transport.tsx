import { smpte } from '../timing'
import { inputLevel } from '../inputs'
import { hint, keyLabel } from '../shortcuts'
import { useEffect } from 'react'
import {
  Activity,
  Check,
  X,
  ChevronDown,
  Circle,
  CornerDownLeft,
  Download,
  GitBranch,
  History,
  ListRestart,
  Wrench,
  Keyboard,
  Metronome,
  Mic,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Redo2,
  Repeat2,
  Save,
  Settings2,
  SkipBack,
  Square,
  Undo2,
} from 'lucide-react'
import { processorIssues, safeMode } from '../processors'
import { visibleTempo } from '../tempo-edit'
import { bbt, clamp, clock, extent, retime } from '../domain'
import { RATE } from '../model'
import { remember, type Studio } from '../studio'
import { Btn, Meter, Num, TextBox, type Props } from './common'

function showPosition(u: Studio, f: number) {
  if (u.timeDisplay === 'bars') return bbt(f, u.map, u.meter)
  if (u.timeDisplay === 'frames') return f.toLocaleString('en-US')
  if (u.timeDisplay === 'smpte') return smpte(f, u.fps)
  return clock(f)
}
function useDisplay(u: Studio) {
  useEffect(() => {
    let raf = 0,
      prev = -1,
      last = 0
    let serial = -1
    let liveBpm: HTMLElement | null = null,
      meterText: HTMLElement | null = null
    let clips: HTMLElement[] = [],
      meters: HTMLElement[] = [],
      heads: HTMLElement[] = [],
      peaks: HTMLElement[] = []
    const displays = '[data-level],[data-peak],[data-clip-cursor],[data-playhead]'
    const observe = new MutationObserver((records) => {
      // A lazy editor can mount after the graph has already been painted.
      // Ignore clock text changes and only invalidate the live display list.
      for (const record of records) {
        for (const n of record.addedNodes)
          if (n instanceof HTMLElement && (n.matches(displays) || n.querySelector(displays))) {
            serial = -1
            return
          }
        for (const n of record.removedNodes)
          if (n instanceof HTMLElement && (n.matches(displays) || n.querySelector(displays))) {
            serial = -1
            return
          }
      }
    })
    observe.observe(document.getElementById('root')!, { childList: true, subtree: true })
    const primary = document.getElementById('position')!,
      secondary = document.getElementById('clock')!,
      state = document.getElementById('transport-state')!
    function draw(now: number) {
      const frame = u.cursor(),
        changed = serial !== u.snapshot()
      if (changed) {
        serial = u.snapshot()
        liveBpm = document.getElementById('live-bpm')
        meterText = document.getElementById('meter-now')
        clips = Array.from(document.querySelectorAll<HTMLElement>('[data-clip-cursor]'))
        meters = Array.from(document.querySelectorAll<HTMLElement>('[data-level]'))
        peaks = Array.from(document.querySelectorAll<HTMLElement>('[data-peak]'))
        heads = Array.from(document.querySelectorAll<HTMLElement>('[data-playhead]'))
      }
      if (frame !== prev || changed) {
        prev = frame
        const main = showPosition(u, frame)
        const sub = u.timeDisplay === 'clock' ? bbt(frame, u.map, u.meter) : clock(frame)
        if (primary.textContent !== main) primary.textContent = main
        if (secondary.textContent !== sub) secondary.textContent = sub
        const x = ((frame - u.origin) * u.pps) / RATE
        for (const el of clips)
          el.style.left = ((frame - Number(el.dataset.clipCursor)) / Number(el.dataset.length)) * 100 + '%'
        for (const head of heads) head.style.transform = 'translateX(' + x + 'px)'
        if (u.follow && u.playing && !u.scrub.active && !u.editing && (x < -1 || x > u.width - 5))
          u.scroll(Math.max(0, frame - (0.12 * u.width * RATE) / u.pps))
      }
      if (now - last > 34 || changed) {
        last = now
        const label =
          u.scrub.kind === 'drag'
            ? 'Scrubbing'
            : u.scrub.kind === 'jog'
              ? 'Jogging'
              : u.capture.postRolling
                ? 'Post-roll'
                : u.capture.finishing
                  ? 'Saving take'
                  : u.capture.starting || u.live.preparing
                    ? 'Preparing input'
                    : u.transport.countingIn
                      ? 'Count-in'
                      : u.transport.preRolling
                        ? 'Pre-roll'
                        : u.capture.active
                          ? 'Recording'
                          : u.midi.recording
                            ? 'Recording MIDI'
                            : u.transport.buffering
                              ? 'Buffering'
                              : u.transport.playing
                                ? 'Playing'
                                : u.pendingPlay
                                  ? 'Starting…'
                                  : u.paused
                                    ? 'Paused'
                                    : 'Stopped'
        if (state.textContent !== label) state.textContent = label
        if (liveBpm || u.song.meters.length > 1) {
          const tick = u.map.frameToTick(frame)
          if (liveBpm) {
            const value = String(Number(u.map.bpmAt(tick).toFixed(1)))
            if (liveBpm.textContent !== value) liveBpm.textContent = value
          }
          if (meterText) {
            const m = u.song.meters.findLast((v) => v.tick <= tick) ?? u.song.meters[0]
            const text = m.beats + '/' + m.unit
            if (meterText.textContent !== text) {
              meterText.textContent = text
              meterText.parentElement?.setAttribute(
                'aria-label',
                'Time signature and tempo changes · ' + text,
              )
            }
          }
        }
        for (const el of peaks) {
          const level = u.levels.current[el.dataset.peak!]
          const peak = Math.max(level?.[0] ?? 0, level?.[1] ?? 0, Number(el.dataset.hold ?? 0))
          const text = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : '−∞'
          if (el.textContent !== text) el.textContent = text
          if (peak >= 1) el.classList.add('hot')
          if (peak !== Number(el.dataset.hold ?? 0)) el.dataset.hold = String(peak)
        }
        for (const el of meters) {
          const input = el.dataset.inputTrack
          const capture = u.capture
          const route = input ? capture.armed.get(input) : undefined
          const measured = u.transport.diagnostics
          const count = input
            ? capture.busId
              ? 2
              : capture.stream?.active && measured.inputSteadyFrames > 0
                ? measured.inputChannels
                : 0
            : 0
          const level = input
            ? capture.busId
              ? u.levels.current[capture.busId]
              : measured.inputPeaks
            : u.levels.current[el.dataset.level!]
          for (let i = 0; i < 2; i++) {
            const peak = input ? inputLevel(route, i, count, level) : (level?.[i] ?? 0)
            const v = clamp(1 + Math.log10(Math.max(1e-5, peak)) / 3, 0, 1)
            const prop = i ? '--b' : '--a'
            const old = +(el.style.getPropertyValue(prop) || 0)
            if (v !== old) el.style.setProperty(prop, String(Math.max(v, old - 0.065)))
            if (peak >= 1 && !el.classList.contains('over')) {
              el.classList.add('over')
              el.setAttribute('aria-pressed', 'true')
              el.setAttribute(
                'aria-description',
                'Reached or exceeded full scale. Activate to clear the clip indicator.',
              )
            }
          }
        }
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      observe.disconnect()
    }
  }, [u])
}
export function Titlebar({ u }: Props) {
  return (
    <header className="titlebar toolbar">
      <button className="brand" title="Projects" onClick={() => u.open('project')}>
        <img src="./icon.svg" alt="" />
        mixelry
      </button>
      <Btn title="Project menu" onClick={() => u.open('project')}>
        Project <ChevronDown />
      </Btn>
      <Btn className="studio-tools" title="Studio tools" onClick={() => u.open('tools')}>
        <Wrench />
        <span>Tools</span>
      </Btn>
      <i className="divider" />
      <TextBox
        label="Project name"
        value={u.song.name}
        onSet={(name) =>
          u.edit('Rename project', (s) => {
            s.name = name.trim() || s.name
          })
        }
        className="project-name"
      />
      <button
        className={
          'save-status' +
          (u.files.dirty || u.editing || u.stretches.busy || u.pendingPerformance || u.writer.active
            ? ' dirty'
            : '')
        }
        onClick={() => void u.saveLocal()}
        disabled={u.capture.finishing}
        title={u.saveTitle}
      >
        <i />
        {u.saveText}
      </button>
      <span className="spacer" />
      <Btn
        title="Command palette"
        command="palette"
        aria-label={['Command palette', keyLabel('palette')].filter(Boolean).join(' · ')}
        onClick={() => u.open('palette')}
      >
        <Keyboard />
        {keyLabel('palette') && <kbd>{keyLabel('palette')}</kbd>}
      </Btn>
      <Btn title="Save portable project" command="save" onClick={() => u.open('portable')}>
        <Save />
      </Btn>
      <Btn
        title="Versions"
        command="versions"
        className="versions"
        onClick={() => u.open('versions')}
        active={!!u.audition && !u.pairOwner}
      >
        <History /> <span>Versions</span>
      </Btn>
      <Btn title="Studio settings" onClick={() => u.open('settings')}>
        <Settings2 />
      </Btn>
      <Btn className="primary" title="Export" command="export" onClick={() => u.open('export')}>
        <Download /> Export
      </Btn>
    </header>
  )
}
export function TransportBar({ u }: Props) {
  useDisplay(u)
  const index = visibleTempo(u.song.tempo, u.map, u.cursor())
  const meter = u.song.meters.findLast((m) => m.tick <= u.map.frameToTick(u.cursor())) ?? u.song.meters[0]
  return (
    <section className="transport toolbar" aria-label="Transport">
      <Btn
        title="Toggle library"
        active={!!u.sidebar}
        onClick={() => {
          u.sidebar = u.sidebar ? undefined : 'files'
          u.notify()
        }}
      >
        <PanelLeft />
      </Btn>
      <i className="divider" />
      <Btn title="Undo" command="undo" disabled={!u.canUndo} onClick={u.undo}>
        <Undo2 />
      </Btn>
      <Btn title="Redo" command="redo" disabled={!u.canRedo} onClick={u.redo}>
        <Redo2 />
      </Btn>
      <span className="spacer" />
      <div className="play-group">
        <Btn
          title="Return to start"
          command="rewind"
          onClick={() => {
            u.seekVisible(0)
            u.scroll(0)
          }}
        >
          <SkipBack fill="currentColor" />
        </Btn>
        <Btn title="Stop" onClick={u.stop}>
          <Square fill="currentColor" />
        </Btn>
        <Btn
          title={u.playing ? 'Pause' : 'Play'}
          command="play"
          className="play"
          active={u.playing}
          onClick={() => {
            if (!u.playing && extent(u.song) && u.position >= extent(u.song)) u.seekVisible(0)
            void u.play()
          }}
        >
          {u.playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </Btn>
        <Btn
          title={
            u.capture.starting
              ? 'Cancel recording start'
              : u.capture.active || u.midi.recording
                ? 'Finish recording'
                : 'Record'
          }
          command="record"
          className="record"
          disabled={u.capture.finishing}
          active={u.capture.starting || u.capture.active || u.midi.recording}
          onClick={u.record}
        >
          <Circle fill="currentColor" />
        </Btn>
        <Btn
          title="Keep last phrase"
          className={'recent-phrase' + (u.midi.phrase.available ? ' phrase-ready' : '')}
          aria-description={
            u.midi.phrase.available
              ? 'Recent MIDI available'
              : u.midi.phrase.participating
                ? 'Recent MIDI history is on in this tab'
                : 'Recent MIDI history is off'
          }
          onClick={u.midi.phrase.open}
        >
          <ListRestart />
        </Btn>
      </div>
      <Btn title="Loop" command="loop" className="loop" active={u.song.loopEnabled} onClick={u.toggleLoop}>
        <Repeat2 />
      </Btn>
      <button className="position" title="Set playhead and selection" onClick={() => u.open('time')}>
        <strong id="position" />
        <span id="clock" />
      </button>
      <div
        className="tempo"
        title={
          u.playing
            ? 'Current tempo'
            : 'Edit tempo point at tick ' + Number(u.song.tempo[index].tick.toFixed(3))
        }
      >
        {u.playing ? (
          <b id="live-bpm" aria-label="Current BPM" />
        ) : (
          <Num
            label="Tempo BPM"
            value={u.song.tempo[index].bpm}
            min={20}
            max={400}
            step={0.01}
            digits={2}
            onSet={(n) =>
              u.edit('Change tempo', (s) => {
                s.tempo[index].bpm = n
                retime(s)
              })
            }
          />
        )}
        <span>BPM</span>
      </div>
      <Btn
        title="Time signature and tempo changes"
        aria-label={'Time signature and tempo changes · ' + meter.beats + '/' + meter.unit}
        className="meter-signature"
        onClick={() => u.open('time')}
      >
        <span id="meter-now">
          {meter.beats}/{meter.unit}
        </span>
      </Btn>
      <Btn title="Metronome" command="click" active={u.click} onClick={u.toggleClick}>
        <Metronome />
      </Btn>
      <Btn
        title="Return after stop"
        active={u.autoReturn}
        className="optional"
        onClick={() => {
          u.autoReturn = !u.autoReturn
          remember('autoReturn', u.autoReturn)
          u.notify()
        }}
      >
        <CornerDownLeft />
      </Btn>
      <Btn title="Input and count-in" active={u.capture.armed.size > 0} onClick={() => u.open('input')}>
        <Mic />
        {u.capture.count || null}
      </Btn>
      <span className="spacer" />
      <div className="master-meter">
        <button
          className="between"
          onClick={() => {
            u.inspector = true
            u.select('master')
          }}
        >
          Master<span>{Number(u.song.master.gainDb.toFixed(1))} dB</span>
        </button>
        <Meter id="master" label="Master" />
      </div>
      <Btn
        title="Toggle inspector"
        active={u.inspector}
        onClick={() => {
          u.inspector = !u.inspector
          if (!u.track) u.trackId = 'master'
          u.notify()
        }}
      >
        <PanelRight />
      </Btn>
    </section>
  )
}
export function Status({ u }: Props) {
  const issues = processorIssues(u.song)
  const missing = issues.filter((i) => i.status !== 'upgrade').length
  return (
    <footer className="statusbar">
      <span className={u.capture.busy || u.midi.recording ? 'hot' : ''} id="transport-state">
        Stopped
      </span>
      {u.stretches.busy && (
        <div className="stretch-progress">
          <span role="status">
            Stretching{u.stretches.count > 1 ? ' · ' + u.stretches.count + ' edits' : ''}
          </span>
          <progress
            aria-label="Stretch rendering progress"
            max={1}
            value={u.stretches.progress || undefined}
          />
          <button
            title="Cancel pending stretch or trim (Esc)"
            aria-label="Cancel pending stretch or trim"
            onClick={() => u.stretches.cancel()}
          >
            Cancel
          </button>
        </div>
      )}
      {u.scrub.active && (
        <div className="audible-status">
          <Meter id="scrub" label="Dry scrub" />
          <span>
            {u.scrub.selectedOnly ? 'Selected' : 'Dry audio'} · {u.scrub.gainDb} dB · Esc to return
          </span>
        </div>
      )}
      {u.compact && (
        <button
          className={u.files.dirty ? 'hot' : ''}
          onClick={() => void u.saveLocal()}
          disabled={u.capture.finishing}
          title={u.saveTitle}
        >
          {u.saveText}
        </button>
      )}
      <button onClick={() => u.open('versions')}>
        <GitBranch />
        {u.revision.branch}
      </button>
      {!!issues.length && (
        <button className={missing ? 'hot' : 'status-lit'} onClick={() => u.open('plugin')}>
          {missing ? 'Unavailable processors · ' + missing : 'Processor upgrades · ' + issues.length}
        </button>
      )}
      {safeMode(u.song) && (
        <button onClick={() => u.open('plugin')} className="status-lit">
          Safe mode on
        </button>
      )}
      {u.cueDevice.attached && (
        <button className="status-lit" onClick={() => u.open('cue')}>
          {u.cueDevice.pending ? 'Connecting cue…' : 'Separate cue on'}
        </button>
      )}
      {u.cueDeviceB.attached && (
        <button className="status-lit" onClick={() => u.open('cue')}>
          {u.cueDeviceB.pending ? 'Connecting cue B…' : 'Separate cue B on'}
        </button>
      )}
      {u.transport.auditioningCue && (
        <button
          className="status-lit"
          onClick={() =>
            void u.run(async () => {
              await u.transport.auditionCue(false)
              u.notify()
            })
          }
        >
          Cue · return to main
        </button>
      )}
      {u.live.open && (
        <button
          onClick={() => {
            u.dock = 'performance'
            u.notify()
          }}
        >
          Performance
        </button>
      )}
      {u.audition && (
        <button className="status-lit" onClick={() => u.compare()}>
          End{' '}
          {u.pairOwner
            ? (
                {
                  sync: 'alignment',
                  reference: 'reference',
                  rack: 'rack',
                  spectral: 'spectral',
                  tuning: 'tuning',
                  vocal: 'vocal tuning',
                  backing: 'backing vocals',
                  webclap: 'WebCLAP',
                  vst3: 'VST3 lab',
                  versions: 'rendered version',
                  phrase: 'MIDI phrase',
                  separation: 'source separation',
                  comp: 'take comp',
                  transients: 'drum timing',
                  groove: 'note chain',
                  harmony: 'harmony',
                  snapshots: 'mixer snapshot',
                  'portable-print': 'portable print',
                  arrangements: 'arrangement',
                  release: 'album',
                  adr: 'dialogue',
                  conform: 'picture changes',
                  show: 'setlist',
                  spatial: 'spatial fold-down',
                  articulations: 'articulation',
                } as const
              )[u.pairOwner]
            : 'version'}{' '}
          preview
        </button>
      )}
      {u.writer.armed && (
        <button className={u.writer.active ? 'hot' : ''} onClick={() => u.writer.disarm()}>
          Automation · {u.writer.armed.mode}
        </button>
      )}
      {u.capture.incomplete && (
        <button className="hot" onClick={() => u.files.show('recovery')}>
          Recording incomplete
        </button>
      )}
      {!!u.files.recoveries && <button onClick={() => u.files.show('recovery')}>Recovery available</button>}
      {u.toast && !u.toast.alert ? (
        <div className="toast" role="status">
          <Check />
          <span title={u.toast.text}>{u.toast.text}</span>
          <Btn
            title="Dismiss"
            onClick={() => {
              u.toast = undefined
              u.notify()
            }}
          >
            <X />
          </Btn>
        </div>
      ) : (
        <>
          <span className="spacer" />
          <span className="hint">
            {u.editRange
              ? [
                  u.editRange.tracks
                    ? u.editRange.tracks.length +
                      ' selected track' +
                      (u.editRange.tracks.length === 1 ? '' : 's')
                    : 'All visible, unlocked tracks',
                  'Drag a title to move clips',
                  hint('delete', 'leave a gap'),
                  hint('copy', 'copy range'),
                  'Esc to clear selection',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : u.selected.length
                ? [
                    u.selected.length + ' selected',
                    hint('split', 'split'),
                    u.selected.length > 1
                      ? 'Ctrl+Shift-drag edge to stretch all'
                      : 'Ctrl-drag edge to stretch',
                    hint('duplicate', 'duplicate'),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : [
                    hint('play', u.playing ? 'pause' : u.paused ? 'resume' : 'play'),
                    hint('record', 'record'),
                    'Wheel zoom · Shift + wheel scroll',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
          </span>
        </>
      )}
      <button onClick={() => u.open('diagnostics')} title="Audio diagnostics">
        <Activity />
        {(u.transport.context?.sampleRate ?? RATE) / 1000} kHz {u.transport.context ? 'device' : 'project'}
      </button>
      <button onClick={() => u.open('help')}>Help</button>
    </footer>
  )
}
