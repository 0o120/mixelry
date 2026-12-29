import { gridFrame, VISIBLE_GRID, MEASURE_GRID } from './timeline-grid'
import { visibleClip, visibleTrack, arrangeRows } from './folders'
import { clipTransfer } from './clip-move'
import { cleanName, reverseClip } from './domain'
import { download } from './session'
import { writeMidi } from './smf'
import { extent, findClip, findTrack, id, thaw } from './domain'
import { consolidate, printTrack, freezeEligible } from './print'
import { cloneTrack, loopCopies, mergeSlices, ripple } from './arrange'
import { RATE, PPQ } from './model'
import type { Studio } from './studio'
import { defaults, shortcut } from './shortcuts'
import { getSequences, runSequence, sequenceId } from './edit-sequence'

export type Action = {
  id: string
  title: string
  keywords?: string
  shortcut?: string
  run: () => unknown
  scope?: 'track' | 'clip' | 'timeline'
  enabled?: boolean
}
export function commands(u: Studio): Action[] {
  const t = u.track,
    clip = u.clip,
    range = u.range
  const available = !!clip && !t?.locked
  const area = !!u.editRange
  const track = !!t && t.kind !== 'master'
  const sample = (dir: number) => (u.selected.length ? u.nudge(dir) : u.seekVisible(u.cursor() + dir))
  const goMarker = (dir: number) => {
    if (u.timingLocked) return
    const f = u.cursor()
    const next = u.song.markers
      .filter((m) => dir * (m.frame - f) > 0)
      .sort((a, b) => dir * (a.frame - b.frame))[0]
    if (!next) return u.alert(dir === 1 ? 'No later marker' : 'No earlier marker')
    u.seekVisible(next.frame)
    if (!u.playing) return u.play()
  }
  const changeRow = (dir: number) => {
    if (!u.selected.length) {
      const rows = arrangeRows(u.song, u.rowHeight).items
      const index = rows.findIndex((row) => row.t.id === u.trackId)
      const track = rows[index === -1 ? 0 : index + dir]?.t
      if (track) u.select(track.id)
      return
    }
    const track = findClip(u.arrangement, u.selected[0])?.track
    if (!track || !u.selectionEditable()) return
    const gesture = clipTransfer(u.arrangement, u.selected, track.id, u.map)
    const dest = gesture.adjacent(dir)
    if (!dest) return
    if (u.stretches.busy) {
      const valid = u.stretches.preview({
        label: dir === 1 ? 'Move clips down' : 'Move clips up',
        ids: u.selected,
        descendants: gesture.descendants,
        apply: (s) => gesture.transfer(s, 0, dest),
      })
      u.stretches.endPreview(valid)
      if (valid) {
        u.trackId = dest
        u.notify()
      }
      return
    }
    const before = u.project.head
    u.edit(dir === 1 ? 'Move clips down' : 'Move clips up', (s) => {
      if (!gesture.transfer(s, 0, dest))
        throw Error('Choose compatible unlocked tracks for the entire selection.')
    })
    if (before !== u.project.head) {
      u.trackId = dest
      u.notify()
    }
  }
  const gridMove = (dir: number) => {
    const frame = clip?.start ?? u.cursor()
    let goal = frame + dir
    if (u.snapStep === VISIBLE_GRID || u.snapStep === MEASURE_GRID)
      goal = gridFrame(u.map, u.meter, u.grid, frame, u.relativeSnap ? frame : undefined, dir)
    else if (u.snapStep > 0) {
      const tick = u.map.frameToTick(frame)
      const next = u.relativeSnap
        ? tick + dir * u.snapStep
        : (dir > 0 ? Math.floor(tick / u.snapStep + 1e-5) + 1 : Math.ceil(tick / u.snapStep - 1e-5) - 1) *
          u.snapStep
      goal = Math.max(0, u.map.tickToFrame(next))
    } else if (u.snapStep < 0 && u.snapStep !== -2 && u.snapStep !== -3) {
      const step = (-u.snapStep * RATE) / 1000
      goal = u.relativeSnap
        ? frame + dir * step
        : (dir > 0 ? Math.floor(frame / step) + 1 : Math.ceil(frame / step) - 1) * step
    } else if (u.snapStep) {
      const points = new Set([0])
      for (const t of u.song.tracks)
        if (visibleTrack(u.song, t))
          for (const c of t.clips) {
            if (!visibleClip(c)) continue
            if (u.snapStep === -2) {
              points.add(c.start)
              points.add(c.start + c.length)
            } else if (c.kind === 'audio') {
              for (const f of c.hits ?? []) points.add(f + c.start)
            } else for (const n of c.notes) points.add(u.map.tickToFrame(c.startTick + n.tick))
          }
      if (u.snapStep === -2)
        for (const m of u.song.markers) {
          points.add(m.frame)
          if (m.end !== undefined) points.add(m.end)
        }
      let closest = Infinity
      for (const f of points)
        if ((f - frame) * dir > 0 && (f - frame) * dir < closest) {
          closest = (f - frame) * dir
          goal = f
        }
      if (!Number.isFinite(closest)) return
    }
    sample(Math.max(0, goal) - frame)
  }
  const toggle = (key: 'muted' | 'solo' | 'hidden' | 'locked') => {
    if (t)
      u.trackEdit(t.id, 'Toggle ' + key, (d) => {
        d[key] = !d[key]
      })
  }
  return [
    { id: 'play', title: 'Play or pause', shortcut: defaults.play, run: u.play },
    {
      id: 'playNextMarker',
      title: 'Play from next marker',
      shortcut: defaults.playNextMarker,
      run: () => goMarker(1),
    },
    {
      id: 'playPrevMarker',
      title: 'Play from previous marker',
      shortcut: defaults.playPrevMarker,
      run: () => goMarker(-1),
    },
    {
      id: 'caretBack',
      title: 'Move playhead back 20 ms',
      shortcut: defaults.caretBack,
      run: () => u.seekVisible(u.cursor() - 960),
    },
    {
      id: 'caretAhead',
      title: 'Move playhead forward 20 ms',
      shortcut: defaults.caretAhead,
      run: () => u.seekVisible(u.cursor() + 960),
    },
    {
      id: 'caretFineBack',
      title: 'Move playhead back 1 ms',
      shortcut: defaults.caretFineBack,
      run: () => u.seekVisible(u.cursor() - 48),
    },
    {
      id: 'caretFineAhead',
      title: 'Move playhead forward 1 ms',
      shortcut: defaults.caretFineAhead,
      run: () => u.seekVisible(u.cursor() + 48),
    },
    {
      id: 'gridEarlier',
      title: 'Move back one grid step',
      shortcut: defaults.gridEarlier,
      run: () => gridMove(-1),
    },
    {
      id: 'gridLater',
      title: 'Move forward one grid step',
      shortcut: defaults.gridLater,
      run: () => gridMove(1),
    },
    {
      id: 'rowUp',
      title: u.selected.length ? 'Move clips up one track' : 'Select track above',
      shortcut: defaults.rowUp,
      run: () => changeRow(-1),
    },
    {
      id: 'rowDown',
      title: u.selected.length ? 'Move clips down one track' : 'Select track below',
      shortcut: defaults.rowDown,
      run: () => changeRow(1),
    },
    { id: 'record', title: 'Record or finish take', shortcut: defaults.record, run: u.record },
    {
      id: 'phrase',
      title: 'Keep last phrase',
      keywords: 'MIDI history retrospective capture recall recover improvise',
      run: () => u.midi.phrase.open(),
    },
    {
      id: 'phrase-off',
      title: 'Turn off and clear MIDI history',
      keywords: 'privacy recent phrase forget',
      run: () => u.midi.phrase.disable(),
    },
    {
      id: 'rewind',
      title: 'Return to start',
      shortcut: defaults.rewind,
      run: () => {
        u.seek(0)
        u.scroll(0)
      },
    },
    { id: 'end', title: 'Go to end', shortcut: defaults.end, run: () => u.seekVisible(extent(u.song)) },
    { id: 'loop', title: 'Toggle loop', shortcut: defaults.loop, run: u.toggleLoop, scope: 'timeline' },
    { id: 'click', title: 'Toggle metronome', shortcut: defaults.click, run: u.toggleClick },
    { id: 'panic', title: 'Release all instrument voices', shortcut: defaults.panic, run: u.midi.panic },
    { id: 'back', title: 'Jog back one second', shortcut: defaults.back, run: () => u.scrub.jog(-RATE) },
    {
      id: 'forward',
      title: 'Jog ahead one second',
      shortcut: defaults.forward,
      run: () => u.scrub.jog(RATE),
    },
    {
      id: 'fineBack',
      title: 'Audible jog back 100 ms',
      shortcut: defaults.fineBack,
      enabled: u.scrub.available,
      run: () => u.scrub.jog(-RATE / 10),
    },
    {
      id: 'fineForward',
      title: 'Audible jog ahead 100 ms',
      shortcut: defaults.fineForward,
      enabled: u.scrub.available,
      run: () => u.scrub.jog(RATE / 10),
    },
    {
      id: 'scrub',
      title: 'Toggle audio scrubbing',
      enabled: u.scrub.available && !u.scrub.busy,
      run: u.scrub.toggle,
      scope: 'timeline',
    },
    {
      id: 'tempoLane',
      title: 'Toggle tempo and regions lane',
      shortcut: defaults.tempoLane,
      run: u.toggleTempoLane,
      scope: 'timeline',
    },
    {
      id: 'grid',
      title: 'Snap to visible grid',
      shortcut: defaults.grid,
      run: u.snapToGrid,
      scope: 'timeline',
    },
    ...(
      [
        ['measureSnap', 'measure', MEASURE_GRID],
        ['halfSnap', '1/2', PPQ * 2],
        ['quarterSnap', '1/4', PPQ],
        ['eighthSnap', '1/8', PPQ / 2],
        ['sixteenthSnap', '1/16', PPQ / 4],
        ['snap32', '1/32', PPQ / 8],
        ['snap64', '1/64', PPQ / 16],
      ] as const
    ).map(([id, name, step]) => ({
      id,
      title: 'Snap to ' + name,
      shortcut: defaults[id],
      run: () => u.setSnap(step),
    })),
    { id: 'toggleSnap', title: 'Toggle snapping', shortcut: defaults.toggleSnap, run: u.toggleSnap },
    { id: 'snapOff', title: 'Turn snapping off', shortcut: defaults.snapOff, run: () => u.setSnap(0) },
    {
      id: 'range',
      title: 'Edit position and loop',
      shortcut: defaults.range,
      run: () => u.open('time'),
      scope: 'timeline',
    },
    {
      id: 'playRange',
      title: 'Play selection or loop once',
      shortcut: defaults.playRange,
      run: () => {
        const range = u.range ?? u.song.loop
        return u.playRange(range.start, range.end)
      },
      scope: 'timeline',
    },
    {
      id: 'marker',
      title: 'Add marker',
      shortcut: defaults.marker,
      run: () => {
        u.edit('Add marker', (s) => {
          s.markers.push({ id: id(), name: 'Marker ' + (s.markers.length + 1), frame: u.cursor() })
        })
        u.sidebar = 'markers'
        u.notify()
      },
      scope: 'timeline',
    },
    { id: 'section', title: 'Move or duplicate section', run: () => u.open('section'), scope: 'timeline' },
    {
      id: 'insert',
      title: 'Insert time at selection',
      enabled: !!range,
      run: () => {
        if (range) u.edit('Insert time', (s) => ripple(s, range, true, u.project.assets))
      },
      scope: 'timeline',
    },
    {
      id: 'remove',
      title: 'Remove selected time',
      enabled: !!range,
      run: () => {
        if (range) u.edit('Remove time', (s) => ripple(s, range, false, u.project.assets))
      },
      scope: 'timeline',
    },
    { id: 'undo', title: 'Undo', shortcut: defaults.undo, run: u.undo, enabled: u.canUndo },
    { id: 'redo', title: 'Redo', shortcut: defaults.redo, run: u.redo, enabled: u.canRedo },
    { id: 'save', title: 'Save portable project', shortcut: defaults.save, run: () => u.open('portable') },
    {
      id: 'open',
      title: 'Import or open project',
      shortcut: defaults.open,
      run: () => u.files.choose(),
      scope: 'timeline',
    },
    { id: 'new', title: 'New project', shortcut: defaults.new, run: () => u.open('new') },
    {
      id: 'versions',
      title: 'Versions and history',
      shortcut: defaults.versions,
      run: () => u.open('versions'),
    },
    {
      id: 'midi-export',
      title: 'Export MIDI file',
      run: () => download(writeMidi(u.song), cleanName(u.song.name) + '.mid'),
    },
    {
      id: 'midi-type0',
      title: 'Export type 0 MIDI',
      run: () => download(writeMidi(u.song, 0), cleanName(u.song.name) + '.mid'),
    },
    { id: 'export', title: 'Export audio and stems', shortcut: defaults.export, run: () => u.open('export') },
    {
      id: 'batch',
      title: 'Batch export',
      keywords:
        'render matrix queue ranges master input stems compare verify files game audio assets variants',
      run: () => u.open('batch'),
    },
    {
      id: 'copy',
      title: area ? 'Copy time selection' : 'Copy clips',
      shortcut: defaults.copy,
      enabled: area || !!clip,
      run: u.copy,
      scope: area ? 'timeline' : 'clip',
    },
    {
      id: 'cut',
      title: area ? 'Cut time selection' : 'Cut clips',
      shortcut: defaults.cut,
      enabled: area || available,
      run: u.cut,
      scope: area ? 'timeline' : 'clip',
    },
    {
      id: 'paste',
      title: area ? 'Paste into time selection' : 'Paste at playhead',
      shortcut: defaults.paste,
      run: () => u.paste(),
      scope: 'timeline',
    },
    {
      id: 'all',
      title: 'Select all visible clips',
      shortcut: defaults.all,
      run: () => {
        u.clearEditRange()
        u.pointed = u.pasteRow = undefined
        u.selected = u.arrangement.tracks
          .filter((o) => visibleTrack(u.arrangement, o))
          .flatMap((t) => t.clips.filter(visibleClip).map((c) => c.id))
        u.trackId = findClip(u.arrangement, u.selected[0])?.track.id ?? u.trackId
        u.notify()
      },
    },
    {
      id: 'allTrack',
      title: 'Select all clips on this track',
      shortcut: defaults.allTrack,
      run: () => u.selectTrackClips(),
      enabled: track,
      scope: 'track',
    },
    {
      id: 'stretch',
      title: 'Stretch selected clips',
      shortcut: defaults.stretch,
      enabled: !!u.selected.length && !u.job && !u.timingLocked,
      scope: 'clip',
      run: () => u.open('stretch'),
    },
    {
      id: 'split',
      title: 'Split at playhead',
      shortcut: defaults.split,
      enabled: !!u.song.tracks.length,
      run: u.split,
      scope: 'clip',
    },
    {
      id: 'join',
      title: 'Join contiguous slices',
      shortcut: defaults.join,
      enabled: available && u.selected.length >= 2,
      run: () => {
        const before = u.project.head
        const next: string[] = []
        u.edit('Join clips', (s) => {
          for (const track of s.tracks)
            if (track.clips.some((c) => u.selected.includes(c.id)))
              next.push(mergeSlices(track, u.selected, u.project.assets))
        })
        if (before !== u.project.head && next.length) {
          u.selected = next
          u.trackId = findClip(u.song, next[0])!.track.id
          u.notify()
        }
      },
      scope: 'clip',
    },
    {
      id: 'duplicate',
      title: 'Duplicate clips',
      shortcut: defaults.duplicate,
      enabled: available,
      run: () => u.paste(true),
      scope: 'clip',
    },
    {
      id: 'duplicateLink',
      title: 'Duplicate as linked',
      shortcut: defaults.duplicateLink,
      enabled: available,
      run: () => u.paste(true, true),
      scope: 'clip',
    },
    {
      id: 'oneLoop',
      title: 'Add one loop',
      enabled:
        available && u.selected.length === 1 && !(clip?.kind === 'audio' && clip.picture) && !u.timingLocked,
      run: u.repeatOnce,
      scope: 'clip',
    },
    {
      id: 'loopcopies',
      title: 'Repeat to range or loop end',
      enabled: available,
      run: () =>
        u.edit('Repeat clip', (s) =>
          loopCopies(s, u.trackId, clip!.id, range?.end ?? s.loop.end, u.project.assets),
        ),
      scope: 'clip',
    },
    {
      id: 'unlink',
      title: 'Unlink copies',
      enabled: available && !!clip?.group,
      run: () =>
        u.clipEdit('Unlink clips', (c) => {
          delete c.group
        }),
      scope: 'clip',
    },
    {
      id: 'crossfade',
      title: 'Crossfade overlaps',
      shortcut: defaults.crossfade,
      enabled: available,
      run: u.crossfade,
      scope: 'clip',
    },
    {
      id: 'source',
      title: 'Source details and channel mapping',
      enabled: u.sourceClip?.kind === 'audio',
      run: () => u.open('source'),
      scope: 'clip',
    },
    {
      id: 'vst3-lab',
      title: 'Windows VST3 lab',
      keywords: 'Open Utility 0.5.0 reviewed Windows x64 compatibility test offline print',
      enabled: !u.capture.busy,
      run: () => u.open('vst3'),
      scope: 'clip',
    },
    {
      id: 'webclap',
      title: 'WebCLAP plug-ins',
      keywords: 'wclap wasm VST browser plug in plugin host MIDI synth file',
      enabled: !u.capture.busy,
      run: () => u.open('webclap'),
      scope: 'clip',
    },
    {
      id: 'vocal-studio',
      title: 'Vocal studio',
      keywords: 'auto tune autotune live correction vocals pitch monitor detect key scale vibrato',
      enabled: !u.capture.busy,
      run: () => u.open('vocal'),
      scope: 'clip',
    },
    {
      id: 'backing',
      title: 'Backing vocals',
      keywords: 'harmonies harmony doubling double align vocals',
      enabled: !u.capture.busy,
      run: () => u.open('backing'),
      scope: 'clip',
    },
    {
      id: 'vocal-notes',
      title: 'Vocal note editor',
      keywords: 'pitch analysis manual edit timing tune note drift vibrato',
      enabled: u.sourceClip?.kind === 'audio',
      run: u.openPitch,
      scope: 'clip',
    },
    {
      id: 'separate',
      title: 'Separate source',
      keywords: 'stem separation separate stems isolate vocals accompaniment instrumental spleeter',
      enabled: !t?.locked && u.sourceClip?.kind === 'audio',
      run: () => u.open('separation'),
      scope: 'clip',
    },
    {
      id: 'gainPoints',
      title: 'Toggle clip gain envelopes',
      enabled: available,
      scope: 'clip',
      run: u.toggleInlineGain,
    },
    {
      id: 'reverse',
      title: 'Reverse audio',
      enabled: available && clip?.kind === 'audio',
      run: () =>
        u.clipEdit('Reverse', (c) => {
          if (c.kind === 'audio') reverseClip(c)
        }),
      scope: 'clip',
    },
    {
      id: 'muteclip',
      title: 'Mute or unmute clips',
      shortcut: defaults.muteclip,
      enabled: available,
      run: () =>
        u.clipEdit('Clip mute', (c) => {
          c.muted = !c.muted
        }),
      scope: 'clip',
    },
    { id: 'earlier', title: 'Nudge back a frame', shortcut: defaults.earlier, run: () => sample(-1) },
    { id: 'later', title: 'Nudge forward a frame', shortcut: defaults.later, run: () => sample(1) },
    {
      id: 'delete',
      title: area ? 'Delete time selection' : 'Delete selected clips',
      shortcut: defaults.delete,
      enabled: area || available,
      run: u.deleteClips,
      scope: area ? 'timeline' : 'clip',
    },
    {
      id: 'edit',
      title: 'Edit clip',
      shortcut: defaults.edit,
      run: () => {
        u.focusSource()
        u.dock = u.clip?.kind === 'midi' ? 'piano' : 'edit'
        u.notify()
      },
      scope: 'clip',
    },
    {
      id: 'flatten',
      title: 'Consolidate in place',
      shortcut: defaults.flatten,
      enabled: available && clip.kind === 'audio',
      run: () => consolidate(u),
      scope: 'clip',
    },
    {
      id: 'consolidate',
      title: 'Bounce selected clips',
      enabled: available,
      run: () => printTrack(u, u.trackId, 'clips'),
      scope: 'clip',
    },
    { id: 'tracks', title: 'Tracks and routing', run: () => u.open('routing'), scope: 'track' },
    { id: 'track', title: 'Track settings', enabled: !!t, run: () => u.open('track'), scope: 'track' },
    {
      id: 'eq',
      title: 'Open channel EQ',
      run: () => {
        u.eqBand = ''
        u.open('eq')
      },
      scope: 'track',
    },
    {
      id: 'inspect',
      title: 'Open channel inspector',
      shortcut: defaults.inspect,
      run: () => {
        u.inspector = !u.inspector
        u.notify()
      },
      scope: 'track',
    },
    {
      id: 'arm',
      title: t && u.capture.armed.has(t.id) ? 'Disarm this track' : 'Arm this track',
      shortcut: defaults.arm,
      enabled:
        !!t &&
        t.kind === 'audio' &&
        !u.capture.busy &&
        !t.locked &&
        !u.files.readOnly &&
        u.capture.busId !== t.id,
      run: () => t && u.capture.toggle(t.id),
      scope: 'track',
    },
    {
      id: 'mute',
      shortcut: defaults.mute,
      title: t?.muted ? 'Unmute track' : 'Mute track',
      enabled: track,
      run: () => toggle('muted'),
      scope: 'track',
    },
    {
      id: 'solo',
      shortcut: defaults.solo,
      title: t?.solo ? 'Unsolo track' : 'Solo track',
      enabled: track,
      run: () => toggle('solo'),
      scope: 'track',
    },
    {
      id: 'lock',
      title: t?.locked ? 'Unlock track' : 'Lock track',
      enabled: track && !t.frozen,
      run: () => toggle('locked'),
      scope: 'track',
    },
    {
      id: 'freeze',
      title: t?.frozen ? 'Unfreeze track' : 'Freeze track',
      enabled: track && (!!t.frozen || !freezeEligible(u.song, t)),
      run: () => (t?.frozen ? u.trackEdit(t.id, 'Unfreeze track', thaw) : printTrack(u, u.trackId, 'freeze')),
      scope: 'track',
    },
    {
      id: 'commit',
      title: 'Commit to audio',
      enabled: track && !freezeEligible(u.song, t),
      run: () => printTrack(u, u.trackId, 'commit'),
      scope: 'track',
    },
    {
      id: 'print',
      title: 'Print channel output',
      enabled: track,
      run: () => printTrack(u, u.trackId, 'route'),
      scope: 'track',
    },
    {
      id: 'hide',
      title: t?.hidden ? 'Show track' : 'Hide track',
      enabled: track,
      run: () => toggle('hidden'),
      scope: 'track',
    },
    {
      id: 'duplicateTrack',
      title: 'Duplicate track',
      enabled: track,
      run: () => {
        if (!t) return
        const copy = cloneTrack(t)
        u.edit('Duplicate track', (s) => {
          s.tracks.splice(s.tracks.findIndex((v) => v.id === t.id) + 1, 0, copy)
        })
        if (findTrack(u.song, copy.id)) u.select(copy.id)
      },
      scope: 'track',
    },
    {
      id: 'deleteTrack',
      title: 'Remove track',
      enabled: track && !t.locked && !u.capture.busy,
      run: () => u.deleteTrack(),
      scope: 'track',
    },
    {
      id: 'audio',
      title: 'New audio track',
      shortcut: defaults.audio,
      run: () => u.addTrack(),
      scope: 'timeline',
    },
    {
      id: 'synth',
      title: 'New instrument track',
      shortcut: defaults.synth,
      run: () => u.addTrack('instrument'),
      scope: 'timeline',
    },
    { id: 'bus', title: 'Add submix bus', run: () => u.addTrack('bus'), scope: 'track' },
    { id: 'return', title: 'Add effects return', run: () => u.addTrack('return'), scope: 'track' },
    { id: 'zoomIn', title: 'Zoom in', shortcut: defaults.zoomIn, run: () => u.zoom(2) },
    { id: 'zoomOut', title: 'Zoom out', shortcut: defaults.zoomOut, run: () => u.zoom(0.5) },
    {
      id: 'sampleZoom',
      title: 'Zoom to individual samples',
      shortcut: defaults.sampleZoom,
      run: () => u.zoom((RATE * 8) / u.pps),
    },
    { id: 'fit', title: 'Fit range or song', shortcut: defaults.fit, run: () => u.fit(), scope: 'timeline' },
    { id: 'vca', title: 'VCA groups', run: () => u.open('vca') },
    { id: 'mixer', title: 'Show mixer', shortcut: defaults.mixer, run: () => u.toggleDock('mixer') },
    {
      id: 'automation',
      title: 'Show automation',
      shortcut: defaults.automation,
      run: () => u.toggleDock('automation'),
      scope: 'track',
    },
    { id: 'score', title: 'Show score', run: () => u.toggleDock('score') },
    { id: 'live', title: 'Performance panel', run: () => u.toggleDock('performance') },
    { id: 'analysis', title: 'Open analysis', run: () => u.toggleDock('analysis') },
    { id: 'piano', title: 'Show piano roll', shortcut: defaults.piano, run: () => u.toggleDock('piano') },
    { id: 'library', title: 'Open local audio library', run: () => u.open('library') },
    { id: 'packs', title: 'Instrument packs', run: () => u.open('packs') },
    { id: 'keys', title: 'Edit keyboard shortcuts', run: () => u.open('shortcuts') },
    { id: 'midi', title: 'MIDI devices and mapping', run: () => u.open('midi') },
    { id: 'input', title: 'Recording input', run: () => u.open('input') },
    { id: 'settings', title: 'Studio settings', run: () => u.open('settings') },
    { id: 'diagnostics', title: 'Audio diagnostics', run: () => u.open('diagnostics') },
    { id: 'palette', title: 'Find a command', shortcut: defaults.palette, run: () => u.open('palette') },
    { id: 'tools', title: 'Studio tools', keywords: 'browse workflows', run: () => u.open('tools') },
    {
      id: 'portable-print',
      title: 'Portable prints',
      keywords: 'collaboration fallback freeze dry audio processors stems transfer',
      run: () => u.open('portable-print'),
    },
    {
      id: 'adr',
      title: 'Dialogue and effects',
      keywords: 'ADR streamer spotting approval timecode recording picture line effects sync',
      run: () => u.open('adr'),
    },
    {
      id: 'conform',
      title: 'Picture changes',
      keywords: 'ReConform EDL CMX move edit changes cuts compare video post',
      run: () => u.open('conform'),
    },
    {
      id: 'show',
      title: 'Show setlist',
      keywords: 'stage backing cue set rehearsal songs gig',
      run: () => u.open('show'),
    },
    {
      id: 'patch',
      title: 'Playable instrument patch',
      keywords: 'rack routing macros mxpatch library pressure',
      run: () => u.open('patch'),
    },
    {
      id: 'spatial',
      title: 'Spatial audio',
      keywords: 'surround multichannel quad 5.1 7.1 ADM fold-down',
      run: () => u.open('spatial'),
    },
    {
      id: 'aaf',
      title: 'Import AAF audio',
      keywords: 'editorial interchange linked audio timecode embedded',
      run: () => u.open('aaf'),
    },
    {
      id: 'release',
      title: 'Album mastering',
      keywords: 'release master sequence delivery continuous cue gapless crossfade',
      run: () => u.open('release'),
    },
    {
      id: 'articulations',
      title: 'Articulations',
      keywords: 'MIDI keyswitch expression map technique library',
      run: () => u.open('articulations'),
    },
    {
      id: 'arrangements',
      title: 'Alternate arrangements',
      keywords: 'scratch pad section structure compare versions promote ending',
      run: () => u.open('arrangements'),
    },
    {
      id: 'dawproject',
      title: 'DAWproject exchange',
      keywords: 'interchange import export editable session cross DAW',
      run: () => u.open('dawproject'),
    },
    {
      id: 'snapshots',
      title: 'Mixer snapshots',
      keywords: 'automation values punch capture scene mixer state',
      run: () => u.open('snapshots'),
    },
    {
      id: 'harmony',
      title: 'Chords and harmony',
      keywords: 'chord lane follow voicing bass progression',
      run: () => u.open('harmony'),
    },
    {
      id: 'transfer',
      title: 'Import tracks',
      keywords: 'selective transfer session data project clips routing replace',
      run: () => u.open('transfer'),
    },
    {
      id: 'groove',
      title: 'Grooves and note chain',
      keywords: 'MIDI transform groove timing velocity swing humanize',
      run: () => u.open('groove'),
    },
    {
      id: 'editSequences',
      title: 'Manage command sequences',
      keywords: 'macro shortcut batch edit actions',
      run: () => u.open('sequences'),
    },
    ...getSequences().map((s) => ({
      id: sequenceId(s),
      title: s.name,
      keywords: 'command sequence macro',
      run: () => runSequence(u, s),
    })),
  ]
}
export { bindings, shortcut, setBinding } from './shortcuts'
export function keyName(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'Dead'].includes(e.key)) return ''
  const key = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key]
    .filter(Boolean)
    .join('+')
}
export function execute(u: Studio, cmd: Action) {
  if (cmd.enabled === false) return
  u.contextMenu = undefined
  if (u.panel === 'palette') u.open()
  void u.run(async () => {
    await cmd.run()
  })
  u.notify()
}
export function installKeys(u: Studio) {
  function onKey(e: KeyboardEvent) {
    if (u.booting || e.defaultPrevented || e.isComposing || e.getModifierState('AltGraph')) return
    if (u.job) {
      // A cancelled task may synchronously re-open its dialog. Consume this
      // escape so the browser does not immediately dismiss the retry view.
      if (e.key === 'Escape' && !u.job.finalizing) {
        e.preventDefault()
        u.job.controller.abort()
      }
      return
    }
    if (e.key === 'Escape') {
      if (
        e.target instanceof Element &&
        e.target.closest('input:not([type=range]),textarea,select,[contenteditable=true]')
      )
        return
      if (u.stretches.busy && !u.panel && !u.contextMenu && !u.editing && !u.writer.active) {
        e.preventDefault()
        u.stretches.cancel()
        return
      }
      if (u.scrub.active) {
        void u.scrub.end()
        return
      }
      if (u.writer.active || u.writer.waiting) {
        e.preventDefault()
        u.writer.cancel()
      } else if (!u.panel) {
        if (!u.editing && !u.contextMenu) {
          if (u.compact && (u.sidebar || u.inspector)) u.closeOverlay()
          else if (!(e.target instanceof Element) || !e.target.closest('.roll-area,.score-panel')) {
            u.selected = []
            u.noteSelection = []
            u.pointed = u.pasteRow = undefined
            u.range = undefined
          }
        }
        u.cancel()
      }
      return
    }
    const target = e.target instanceof Element ? e.target : null
    const space = e.key === ' '
    // Space owns the studio transport after activating controls, including
    // mouse-focused buttons and range inputs. Enter still activates a button.
    if (u.panel || target?.closest('[role=menu],select,textarea,[contenteditable=true]')) return
    if (target?.closest('input') && !(space && target.matches('input[type=range]'))) return
    const name = keyName(e)
    if (!name) return
    const alternate: Record<string, string> = {
      'Ctrl+Y': 'Ctrl+Shift+Z',
      'Shift+~': defaults.snapOff,
      'Ctrl+.': defaults.panic,
      C: defaults.click,
      'Ctrl+G': defaults.audio,
      'Ctrl+E': defaults.synth,
      'Ctrl+L': defaults.solo,
      '0': defaults.fit,
      Backspace: 'Delete',
      'Shift++': '=',
    }
    if (u.edgePreview) return
    const list = commands(u)
    const cmd =
      list.find((c) => shortcut(c) === name) ??
      (alternate[name]
        ? list.find((c) => shortcut(c) === alternate[name] && c.shortcut === alternate[name])
        : undefined)
    if (cmd) {
      e.preventDefault()
      if (!e.repeat || e.key.startsWith('Arrow')) execute(u, cmd)
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
