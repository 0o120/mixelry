import { useCallback, useEffect, useState } from 'react'
import { Btn, Num, type Props } from './common'
import type { CueBus } from '../engine/live'

export function CueOutput({ u, bus = 'a' }: Props & { bus?: CueBus }) {
  const device = bus === 'a' ? u.cueDevice : u.cueDeviceB
  const suffix = bus === 'a' ? '' : ' B'
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([])
  const [choice, choose] = useState(device.device)
  const [issue, warn] = useState('')
  const [open, expand] = useState(device.attached)
  const refresh = useCallback(async () => {
    try {
      setOutputs(await device.outputs())
    } catch {
      warn('This browser could not enumerate output devices. Listen on the main device instead.')
    }
  }, [device])
  useEffect(() => {
    if (!device.supported || !open) return
    let live = true
    const list = () => {
      if (live) void refresh()
    }
    list()
    navigator.mediaDevices.addEventListener?.('devicechange', list)
    return () => {
      live = false
      navigator.mediaDevices.removeEventListener?.('devicechange', list)
    }
  }, [device, refresh, open])
  if (!device.supported)
    return (
      <small>
        Separate speaker selection is unavailable in this browser. Listen to cue uses the current output.
      </small>
    )
  return (
    <details open={open} onToggle={(e) => expand(e.currentTarget.open)} className="separate-output">
      <summary>
        Separate cue{suffix} output{device.active ? ' · active' : ''}
      </summary>
      <div className="stack">
        <p>
          Use a different headphone output from the main mix. Check levels before starting. Browser audio
          devices can have independent delays. Output selection applies to this session only. A lost
          destination is muted and disconnected. Verify that your device is distinct from the main speakers.
        </p>
        <div className="flex wrap">
          <select
            aria-label={'Separate output device' + suffix}
            value={choice}
            disabled={device.attached}
            onChange={(e) => {
              choose(e.target.value)
              warn('')
            }}
          >
            <option value="">Select headphone output…</option>
            {outputs.map((o, i) => (
              <option key={o.deviceId} value={o.deviceId}>
                {o.label || 'Output ' + (i + 1)}
              </option>
            ))}
          </select>
          {device.supportsChooser && (
            <Btn
              title="Allow speaker selection"
              disabled={device.attached}
              onClick={async () => {
                warn('')
                try {
                  const info = await device.choose()
                  setOutputs([...outputs.filter((o) => o.deviceId !== info.deviceId), info])
                  choose(info.deviceId)
                } catch (e) {
                  warn(
                    (e as Error).name === 'AbortError' ? 'Output selection cancelled.' : (e as Error).message,
                  )
                }
              }}
            >
              Allow speaker selection
            </Btn>
          )}
          {!device.attached && (
            <Btn title="Refresh outputs" onClick={() => void refresh()}>
              Refresh outputs
            </Btn>
          )}
          <label>
            Additional trim{' '}
            <Num
              label={'Separate cue' + suffix + ' trim'}
              value={device.trim}
              min={-60}
              max={0}
              step={0.5}
              onSet={device.gain}
            />{' '}
            dB
          </label>
          {device.attached ? (
            <Btn
              title={
                device.pending ? 'Cancel cue' + suffix + ' output' : 'Disconnect cue' + suffix + ' output'
              }
              onClick={device.disconnect}
            >
              {device.pending ? 'Cancel cue' + suffix + ' output' : 'Disconnect cue' + suffix + ' output'}
            </Btn>
          ) : (
            <Btn
              title={'Start separate cue' + suffix}
              disabled={
                !choice ||
                u.playing ||
                u.capture.busy ||
                !!u.audition ||
                !outputs.some((o) => o.deviceId === choice)
              }
              onClick={async () => {
                warn('')
                try {
                  await device.connect(choice)
                } catch (e) {
                  warn((e as Error).message)
                }
              }}
            >
              Start separate cue{suffix}
            </Btn>
          )}
        </div>
        {!outputs.length && (
          <small>
            No additional output is visible. Connect headphones, grant any required speaker access and
            refresh.
          </small>
        )}
        {device.active && (
          <p role="status">
            Cue routed to the selected browser output. Verify the physical destination at a low level.
          </p>
        )}
        {issue && (
          <p role="alert" className="hot">
            {issue}
          </p>
        )}
      </div>
    </details>
  )
}
