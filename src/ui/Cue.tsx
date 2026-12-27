import { CueOutput } from './CueOutput'
import { useState } from 'react'
import { Headphones, Pause, Play } from 'lucide-react'
import { Btn, Dialog, Meter, Slider, color, type Props } from './common'
import type { CueMix } from '../model'

export function Cue({ u }: Props) {
  const [error, setError] = useState('')
  const s = u.song
  const cue = s.cue
  const alt = u.transport.auditioningCue
  const change = (fn: (cue: CueMix) => void, preview = false) => {
    const op = preview ? u.preview : u.edit
    op('Edit cue mix', (s) => {
      fn((s.cue ??= { gainDb: -12, tracks: {} }))
    })
  }
  const listen = async (enable: boolean) => {
    try {
      await u.transport.auditionCue(enable)
      setError('')
      u.notify()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Dialog u={u} title="Cue mix" wide>
      <div className="between wrap">
        <div className="flex">
          <Btn title="Play cue source" disabled={u.capture.busy} onClick={u.play}>
            {u.playing ? <Pause /> : <Play />}
          </Btn>
          <Btn
            title="Listen to cue"
            disabled={!cue || !!u.audition || u.cueDevice.attached}
            active={alt}
            onClick={() => void listen(!alt)}
          >
            <Headphones />
            Listen to cue
          </Btn>
          {cue && (
            <label>
              <input
                type="checkbox"
                checked={!!cue.click}
                onChange={(e) =>
                  change((d) => {
                    d.click = e.target.checked
                  })
                }
              />{' '}
              Cue click
            </label>
          )}
        </div>
        <div className="cue-meter">
          <Meter id="cue" label="Cue mix" />
        </div>
      </div>
      <p>
        Audition replaces the main signal on the current listening device. Use headphones. Raw input
        monitoring, version B and the export mix are independent. Hardware routing to a second device has not
        been verified.
      </p>
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
      {cue ? (
        <Slider
          u={u}
          label="Cue output"
          value={cue.gainDb}
          min={-60}
          max={6}
          step={0.1}
          reset={-12}
          unit="dB"
          change={(n, p) =>
            change((d) => {
              d.gainDb = n
            }, p)
          }
        />
      ) : (
        <Btn
          title="Create cue"
          onClick={() =>
            change((d) => {
              d.tracks.master = { db: 0, pre: false }
            })
          }
        >
          Create cue from master
        </Btn>
      )}
      {cue && <CueOutput u={u} />}
      {cue && (
        <div className="cue-matrix">
          {[s.master, ...s.tracks].map((t) => {
            const v = cue.tracks[t.id]
            return (
              <div key={t.id} className="cue-strip" style={color(t.color)}>
                <label>
                  <input
                    type="checkbox"
                    checked={!!v}
                    onChange={(e) =>
                      change((d) => {
                        if (e.target.checked) d.tracks[t.id] = { db: 0, pre: true }
                        else delete d.tracks[t.id]
                      })
                    }
                  />
                  {t.name}
                </label>
                {v && (
                  <>
                    <Slider
                      u={u}
                      label={'Cue send ' + t.name}
                      min={-60}
                      max={12}
                      value={v.db}
                      change={(n, p) =>
                        change((d) => {
                          d.tracks[t.id].db = n
                        }, p)
                      }
                      unit="dB"
                    />
                    <Btn
                      title={'Pre-fader · ' + t.name}
                      active={v.pre}
                      onClick={() =>
                        change((d) => {
                          d.tracks[t.id].pre = !v.pre
                        })
                      }
                    >
                      Pre-fader
                    </Btn>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
      {cue?.tracks.master && Object.keys(cue.tracks).length > 1 && (
        <small>Sending both the master and its inputs to cue can double the same signal.</small>
      )}
      <div className="actions">
        {cue && (
          <Btn
            title="Remove cue"
            onClick={() => {
              void listen(false)
              u.edit('Remove cue mix', (s) => {
                delete s.cue
              })
            }}
          >
            Remove cue
          </Btn>
        )}
        <Btn title="Done" className="primary" onClick={() => u.open()}>
          Done
        </Btn>
      </div>
    </Dialog>
  )
}
