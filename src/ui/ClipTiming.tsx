import { RotateCcw } from 'lucide-react'
import type { AudioClip } from '../model'
import { findClip } from '../domain'
import type { Studio } from '../studio'
import { clipTiming, visiblePitch, retuneLength, type TimeChange } from '../clip-time'
import { originalInput, printedClip, resized } from '../stretch-edit'
import { replaceClip } from '../clip-replace'
import { Btn, Num } from './common'

function ready(u: Studio, c: AudioClip) {
  if (!u.writable()) return false
  if (u.timingLocked || u.job || u.stretches.busy || u.edgePreview || u.live.open) {
    u.alert('Finish the current edit or recording and return to the arrangement first.')
    return false
  }
  const found = findClip(u.song, c.id)
  if (!found || found.track.locked || found.clip !== c || c.picture) {
    u.alert('Select an unlocked audio clip without a linked picture.')
    return false
  }
  return true
}

export function changeTime(u: Studio, c: AudioClip, length: number, change: TimeChange = {}) {
  if (!ready(u, c)) return
  if (!Number.isSafeInteger(length) || length < 1 || length + c.start > 1e12)
    return u.warn('Choose a length within the timeline.')
  if (!u.sources[c.stretchSource?.assetId ?? c.assetId]) return u.warn('Relink the source recording first.')
  try {
    const next = resized(c, c.start, length, u.map)
    void u.stretches
      .submit(
        [c],
        { clips: new Map([[c.id, next]]), length, ratio: length / c.length, side: 'end', x: 0, y: 0 },
        change,
      )
      .catch((e) => u.warn(e))
  } catch (e) {
    u.warn(e)
  }
}

function reset(u: Studio, c: AudioClip) {
  if (!ready(u, c)) return
  u.edit('Reset clip time and pitch', (s) => {
    const target = findClip(s, c.id)?.clip
    if (target?.kind !== 'audio') throw Error('Select an audio clip.')
    const source = originalInput(c, u.project.assets)
    if (!u.sources[source.assetId]) throw Error('Relink the source recording first.')
    if (c.start + source.length > 1e12) throw Error('The original length would exceed the timeline.')
    const view = resized(c, c.start, source.length, u.map) as AudioClip
    const restored = printedClip(view, source)
    if (c.assetId !== restored.assetId) delete restored.group
    delete restored.linkedStretch
    replaceClip(target, restored)
  })
}

export function ClipTiming({ u, c, onCurve }: { u: Studio; c: AudioClip; onCurve: () => void }) {
  const time = clipTiming(c)
  const drag = u.edgePreview
  const length = drag && !drag.trim ? drag.clips.get(c.id)?.length : undefined
  const stretch = (time.stretch * (length ?? c.length)) / c.length
  const speed = time.varispeed / stretch
  const pitch = c.stretchSource?.pitch
  const disabled = !!(
    c.picture ||
    u.timingLocked ||
    u.live.open ||
    u.job ||
    u.stretches.busy ||
    u.edgePreview
  )
  const linkedPitch = 12 * Math.log2(time.preservePitch ? time.varispeed : speed)
  const net = time.semitones + linkedPitch
  const total = (net > 0 ? '+' : '') + Number(net.toFixed(2)) + ' st'
  const actual = Number(speed.toPrecision(6))
  return (
    <div className="clip-timing" role="group" aria-label="Time and pitch">
      <label title="Duration relative to the original slice. 150% takes one and a half times as long at normal varispeed.">
        Time stretch
        <span className="timing-number">
          <Num
            label="Time stretch (%)"
            min={6.25}
            max={1600}
            value={100 * stretch}
            digits={4}
            step={0.01}
            disabled={disabled}
            onSet={(n) => {
              const frames = Math.max(1, Math.round((c.length * n) / (100 * time.stretch)))
              if (frames !== c.length) changeTime(u, c, frames)
            }}
          />
          <span>%</span>
        </span>
      </label>
      <span
        className="timing-readout"
        title={
          'Varispeed divided by time stretch. ' +
          actual +
          '× overall speed. Warp markers can vary local speed.'
        }
      >
        Effective speed
        <output aria-label="Effective speed">
          {speed < 0.001 ? Number(speed.toPrecision(3)) : speed.toFixed(3)}×
        </output>
      </span>
      <label
        className="timing-keep"
        title="Keep the pitch steady when changing duration. Turn off to link pitch to speed."
      >
        <input
          type="checkbox"
          aria-label="Preserve pitch"
          checked={time.preservePitch}
          disabled={disabled}
          onChange={(e) => changeTime(u, c, c.length, { preservePitch: e.target.checked })}
        />
        Preserve pitch
      </label>
      <label title="Transpose independently of time stretch. One octave equals 12 semitones.">
        Pitch shift
        {pitch?.points?.length ? (
          <Btn title="Edit pitch points" onClick={onCurve}>
            Curve
          </Btn>
        ) : (
          <span className="timing-number">
            <Num
              label="Pitch shift"
              min={-24}
              max={24}
              value={time.semitones}
              step={0.01}
              digits={2}
              disabled={disabled}
              onSet={(n) =>
                changeTime(u, c, c.length, {
                  pitch: { ...visiblePitch(c, u.project.assets[c.assetId].rate), semitones: n },
                })
              }
            />
            <span>st</span>
          </span>
        )}
      </label>
      <label title="Change playback speed and pitch together, in addition to stretching.">
        Varispeed
        <span className="timing-number">
          <Num
            label="Varispeed"
            min={0.0625}
            max={16}
            step={0.0025}
            value={time.varispeed}
            disabled={disabled}
            onSet={(n) => {
              if (!ready(u, c)) return
              u.edit('Varispeed', (s) => {
                const a = findClip(s, c.id)?.clip
                if (a?.kind === 'audio')
                  retuneLength(a, Math.max(1, Math.round((c.length * time.varispeed) / n)))
              })
            }}
          />
          <span>×</span>
        </span>
      </label>
      {Math.abs(linkedPitch) >= 0.005 && !pitch?.points && (
        <span className="timing-readout" title="Includes pitch shift, linked speed and varispeed">
          Total pitch<output aria-label="Total pitch">{total}</output>
        </span>
      )}
      <Btn
        title="Reset to original"
        className="timing-reset"
        disabled={disabled || !time.changed}
        onClick={() => reset(u, c)}
      >
        <RotateCcw /> Reset to original
      </Btn>
    </div>
  )
}
