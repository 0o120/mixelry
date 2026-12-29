const ScorePanel = lazy(async () => ({ default: (await import('../score/ScorePanel')).ScorePanel }))
const Performance = lazy(async () => ({ default: (await import('./Performance')).Performance }))
const AudioAnalysis = lazy(async () => ({ default: (await import('./AudioAnalysis')).AudioAnalysis }))
import { lazy, Suspense, useLayoutEffect, type SyntheticEvent } from 'react'
const VideoPanel = lazy(async () => ({ default: (await import('../media/video')).VideoPanel }))
const Automation = lazy(async () => ({ default: (await import('./Automation')).Automation }))
const PianoRoll = lazy(async () => ({ default: (await import('./Piano')).Piano }))
import {
  AudioLines,
  Music,
  Grid2X2,
  ChartNoAxesCombined,
  Piano,
  Film,
  SlidersVertical,
  Waypoints,
  X,
} from 'lucide-react'
import { Boundary } from './Boundary'
import { Btn, drag, type Props } from './common'
const Edit = lazy(async () => ({ default: (await import('./ClipEditor')).ClipEditor }))
import { clamp } from '../domain'
import { remember } from '../studio'
import { Mixer } from './Mixer'
export { Inspector } from './Mixer'

export function Workspace({ u }: Props) {
  // A seek can show the clip without giving Delete a whole-clip target.
  // Promote it only when a control needs the normal clip editing commands.
  function focusEditorControl(e: SyntheticEvent) {
    if (
      u.dock === 'edit' &&
      u.pointed &&
      e.target instanceof Element &&
      e.target.closest('button,input,select,textarea')
    )
      u.focusSource()
  }
  useLayoutEffect(() => {
    if (u.writer.armed && u.dock !== 'automation' && u.dock !== 'mixer') u.writer.disarm()
  }, [u, u.dock])
  return (
    <section
      className={'dock' + (u.dock ? ' expanded' : '')}
      style={u.dock ? { height: u.dockHeight } : undefined}
    >
      {u.dock && (
        <div
          className="resizer"
          role="separator"
          aria-label="Resize lower panel"
          aria-orientation="horizontal"
          tabIndex={0}
          aria-valuenow={Math.round(u.dockHeight)}
          aria-valuemin={130}
          aria-valuemax={Math.max(130, innerHeight)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.stopPropagation()
              e.preventDefault()
              u.dockHeight = clamp(
                u.dockHeight + (e.key === 'ArrowUp' ? 20 : -20),
                130,
                Math.max(130, innerHeight - 260),
              )
              remember('dockHeight', u.dockHeight)
              u.notify()
            }
          }}
          onPointerDown={(e) => {
            const h = u.dockHeight
            drag(
              e,
              (m) => {
                u.dockHeight = clamp(h + e.clientY - m.clientY, 130, window.innerHeight - 280)
                u.notify()
              },
              () => remember('dockHeight', u.dockHeight),
              () => {
                u.dockHeight = h
                u.notify()
              },
            )
          }}
        />
      )}
      <div className="toolbar">
        <Btn title="Clip editor" active={u.dock === 'edit'} onClick={() => u.toggleDock('edit')}>
          <AudioLines />
          Editor
        </Btn>
        <Btn title="Piano roll" active={u.dock === 'piano'} onClick={() => u.toggleDock('piano')}>
          <Piano />
          Piano roll
        </Btn>
        <Btn title="Mixer" active={u.dock === 'mixer'} onClick={() => u.toggleDock('mixer')}>
          <SlidersVertical />
          Mixer
        </Btn>
        <Btn title="Score" active={u.dock === 'score'} onClick={() => u.toggleDock('score')}>
          <Music />
          Score
        </Btn>
        <Btn title="Automation" active={u.dock === 'automation'} onClick={() => u.toggleDock('automation')}>
          <Waypoints />
          Automation
        </Btn>
        <Btn title="Analysis" active={u.dock === 'analysis'} onClick={() => u.toggleDock('analysis')}>
          <ChartNoAxesCombined />
          Analysis
        </Btn>
        <Btn
          title="Performance"
          active={u.dock === 'performance'}
          onClick={() => u.toggleDock('performance')}
        >
          <Grid2X2 />
          Performance
        </Btn>
        <Btn title="Video" active={u.dock === 'video'} onClick={() => u.toggleDock('video')}>
          <Film />
          Video
        </Btn>
        <span className="spacer" />
        {u.dock && (
          <Btn
            title="Collapse lower panel"
            onClick={() => {
              u.dock = undefined
              u.notify()
            }}
          >
            <X />
          </Btn>
        )}
      </div>
      {u.dock && (
        <div className="dock-body" onFocusCapture={focusEditorControl} onClickCapture={focusEditorControl}>
          <Boundary key={u.dock + ':' + u.dockSession} u={u} area="editor">
            <Suspense fallback={<p className="padded">Opening editor…</p>}>
              {u.dock === 'score' ? (
                <ScorePanel u={u} />
              ) : u.dock === 'performance' ? (
                <Performance u={u} />
              ) : u.dock === 'analysis' ? (
                <AudioAnalysis u={u} />
              ) : u.dock === 'video' ? (
                <Suspense fallback={<p className="padded">Opening picture editor…</p>}>
                  <VideoPanel u={u} />
                </Suspense>
              ) : u.dock === 'automation' ? (
                <Automation u={u} />
              ) : u.dock === 'piano' ? (
                <PianoRoll u={u} />
              ) : u.dock === 'mixer' ? (
                <Mixer u={u} />
              ) : (
                <Edit u={u} />
              )}
            </Suspense>
          </Boundary>
        </div>
      )}
    </section>
  )
}
