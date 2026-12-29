import { safeMode } from '../processors'
import { runtimeState } from '../processor-state'
import { effectSpecs } from '../engine/effects'
import { visibleTrack } from '../folders'
import { Playlists } from './Alternates'
import { Macros } from './ControlGroups'
import { useState } from 'react'
import { Cable, ChevronDown, Power, Settings2, Snowflake, Waypoints, X } from 'lucide-react'
import { Btn, Meter, Num, Slider, color, clearLevels, type Props } from './common'
import { findTrack, thaw } from '../domain'
import { effectName, Rack, Sends } from './Rack'
import { type Track } from '../model'
import { printTrack, freezeEligible } from '../print'

type StripProps = Props & { t: Track }
export function OutputBus({ u, t }: StripProps) {
  if (t.kind === 'master')
    return (
      <button className="to-device" title="Audio settings" onClick={() => u.open('settings')}>
        Device <ChevronDown />
      </button>
    )
  return (
    <select
      aria-label={'Output ' + t.name}
      value={t.output}
      onChange={(e) =>
        u.trackEdit(t.id, 'Change output', (d) => {
          d.output = e.target.value
        })
      }
    >
      <option value="master">Master</option>
      {u.song.tracks
        .filter((a) => a.id !== t.id && ['bus', 'return'].includes(a.kind))
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
    </select>
  )
}
function ChannelButtons({ u, t }: StripProps) {
  return (
    <div className="flex strip-buttons">
      <Btn
        title={'Channel mute · ' + t.name}
        className="mute"
        active={t.muted}
        aria-description="Ctrl-click to unmute every track"
        onClick={(e) => u.channelToggle(t.id, 'muted', t.kind !== 'master' && (e.ctrlKey || e.metaKey))}
      >
        M
      </Btn>
      {t.kind !== 'master' && (
        <Btn
          title={'Channel solo · ' + t.name}
          className="solo"
          active={t.solo}
          aria-description="Ctrl-click to clear all solos"
          onClick={(e) => u.channelToggle(t.id, 'solo', t.kind !== 'master' && (e.ctrlKey || e.metaKey))}
        >
          S
        </Btn>
      )}
      <Btn
        title={'Invert polarity · ' + t.name}
        disabled={!!t.frozen}
        active={!!t.polarity}
        onClick={() =>
          u.trackEdit(t.id, 'Polarity', (d) => {
            d.polarity = !d.polarity
          })
        }
      >
        Ø
      </Btn>
      <Btn
        title={'Automate channel · ' + t.name}
        active={t.automation.some((a) => !a.disabled && a.points.length)}
        onClick={() => {
          u.dock = 'automation'
          u.select(t.id)
        }}
      >
        <Waypoints />
      </Btn>
    </div>
  )
}
function Channel({ u, t, pre }: StripProps & { pre: boolean }) {
  const meter = (pre ? 'pre:' : '') + t.id
  const shownPan = u.writer.accepts(t.id, 'pan') ? u.writer.controlValue() : t.pan
  const writingGain = u.writer.accepts(t.id, 'gainDb')
  return (
    <div
      className={
        'console-channel' + (t.kind === 'master' ? ' master' : '') + (u.trackId === t.id ? ' selected' : '')
      }
      style={color(t.color)}
    >
      <button
        className="console-name"
        onClick={() => {
          u.inspector = true
          u.select(t.id)
        }}
        title={'Inspect ' + t.name}
      >
        <span>{t.name}</span>
        <Settings2 />
      </button>
      <OutputBus u={u} t={t} />
      <div className="insert-shortcuts">
        {!t.effects.length && (
          <button
            className="insert-add"
            onClick={() => {
              u.inspector = true
              u.select(t.id)
            }}
          >
            {t.frozen ? 'Frozen' : '+ Insert'}
          </button>
        )}
        {t.effects.map((e, i) => (
          <button
            disabled={e.locked || safeMode(u.song) || !Object.hasOwn(effectSpecs, e.type) || !runtimeState(e)}
            key={e.id}
            className={e.enabled ? '' : 'bypassed'}
            title={'Bypass ' + effectName(e.type)}
            onClick={() =>
              u.trackEdit(t.id, 'Bypass insert', (d) => {
                d.effects[i].enabled = !e.enabled
              })
            }
          >
            <Power />
            {effectName(e.type)}
          </button>
        ))}
        {t.sends.map((send) => (
          <button
            key={send.to}
            title="Edit send"
            onClick={() => {
              u.inspector = true
              u.select(t.id)
            }}
          >
            → {findTrack(u.song, send.to)?.name} {send.db} dB
          </button>
        ))}
      </div>
      <div className="pan-line">
        <Slider
          u={u}
          label={'Channel pan ' + t.name}
          write={{ trackId: t.id, param: 'pan' }}
          min={-1}
          max={1}
          step={0.01}
          value={t.pan}
          change={(n, p) =>
            u.trackEdit(
              t.id,
              'Pan',
              (d) => {
                d.pan = n
              },
              p,
            )
          }
          compact
        />
        <output>
          {shownPan === 0 ? 'C' : (shownPan < 0 ? 'L' : 'R') + Math.round(Math.abs(shownPan) * 100)}
        </output>
      </div>
      <ChannelButtons u={u} t={t} />
      <div className="fader-section">
        <Slider
          label={'Fader ' + t.name}
          write={{ trackId: t.id, param: 'gainDb' }}
          u={u}
          value={t.gainDb}
          min={-60}
          max={12}
          unit="dB"
          change={(n, p) => u.gain(t.id, n, p)}
          vertical
        />
        <div className="fader-ticks">
          {[12, 6, 0, -6, -12, -24, -36, -48, -60].map((n) => (
            <span style={{ top: ((12 - n) / 72) * 100 + '%' }} key={n}>
              {n > 0 ? '+' : ''}
              {n}
            </span>
          ))}
        </div>
        <Meter key={meter} id={meter} label={t.name + ' ' + (pre ? 'pre' : 'post') + ' fader'} vertical />
        <div className="meter-ticks">
          {[0, -6, -12, -18, -24, -30, -42, -60].map((n) => (
            <span key={n} style={{ top: (-n / 60) * 100 + '%' }}>
              {n}
            </span>
          ))}
        </div>
      </div>
      <div className="console-level">
        <Num
          label={'Fader dB ' + t.name}
          value={writingGain ? u.writer.controlValue() : t.gainDb}
          min={writingGain ? -60 : -120}
          max={12}
          step={0.1}
          digits={1}
          onSet={(n) => {
            if (writingGain) {
              u.writer.ride(n)
              u.writer.release()
            } else u.gain(t.id, n)
          }}
        />
        <button
          key={meter}
          data-peak={meter}
          className="peak"
          title="Reset peak hold"
          onClick={(e) => {
            e.currentTarget.dataset.hold = '0'
            e.currentTarget.classList.remove('hot')
          }}
        >
          −∞
        </button>
      </div>
    </div>
  )
}
export function Mixer({ u }: Props) {
  const [pre, setPre] = useState(false)
  const [query, setQuery] = useState('')
  return (
    <div className="console">
      <div className="piano-tools">
        <input
          type="search"
          placeholder="Filter channels"
          aria-label="Filter mixer channels"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Btn title={pre ? 'Pre-fader meters' : 'Post-fader meters'} active={pre} onClick={() => setPre(!pre)}>
          {pre ? 'Pre-fader' : 'Post-fader'}
        </Btn>
        <Btn title="Reset all peak holds" onClick={clearLevels}>
          Reset all peak holds
        </Btn>
        <Btn
          title="Clear solos"
          disabled={!u.song.tracks.some((t) => t.solo)}
          onClick={() =>
            u.edit('Clear solos', (s) => {
              for (const t of s.tracks) t.solo = false
            })
          }
        >
          Clear solos
        </Btn>
        <Btn title="Add bus" onClick={() => u.addTrack('bus')}>
          + Bus
        </Btn>
        <Btn title="Add return" onClick={() => u.addTrack('return')}>
          + Return
        </Btn>
        <Btn title="Cue mix" active={u.transport.auditioningCue} onClick={() => u.open('cue')}>
          Cue mix
        </Btn>
        <Btn title="Mixer snapshots" onClick={() => u.open('snapshots')}>
          Snapshots
        </Btn>
        <Btn title="VCA groups" onClick={() => u.open('vca')}>
          VCA groups
        </Btn>
        <Btn title="Routing" onClick={() => u.open('routing')}>
          <Cable />
          Routing
        </Btn>
      </div>
      <div className="mixer">
        {[
          ...u.song.tracks.filter(
            (t) => visibleTrack(u.song, t) && t.name.toLowerCase().includes(query.toLowerCase()),
          ),
          u.song.master,
        ].map((t) => (
          <Channel key={t.id} u={u} t={t} pre={pre} />
        ))}
      </div>
    </div>
  )
}
export function Inspector({ u }: Props) {
  const t = u.track ?? u.song.master
  const why = freezeEligible(u.song, t)
  const pan = t.panMode ?? 'balance'
  return (
    <aside className="inspector" style={color(t.color)}>
      <div className="shelf-title">
        <h2>Inspector</h2>
        <Btn
          title="Close inspector"
          onClick={() => {
            u.inspector = false
            u.notify()
          }}
        >
          <X />
        </Btn>
      </div>
      <div className="strip">
        <div className="between">
          <button className="strip-name" onClick={() => u.open('track')}>
            {t.name}
          </button>
          <ChannelButtons u={u} t={t} />
        </div>
        <Meter id={t.id} label={t.name} />
        <Slider
          label={'Gain ' + t.name}
          write={{ trackId: t.id, param: 'gainDb' }}
          u={u}
          value={t.gainDb}
          min={-60}
          max={12}
          unit="dB"
          change={(n, p) => u.gain(t.id, n, p)}
        />
        <Slider
          label={'Pan ' + t.name}
          write={{ trackId: t.id, param: 'pan' }}
          u={u}
          value={t.pan}
          min={-1}
          max={1}
          step={0.01}
          change={(n, p) =>
            u.trackEdit(
              t.id,
              'Set pan',
              (d) => {
                d.pan = n
              },
              p,
            )
          }
        />
        {pan === 'dual' && (
          <Slider
            label="Right pan"
            write={{ trackId: t.id, param: 'panRight' }}
            u={u}
            value={t.panRight ?? 1}
            min={-1}
            max={1}
            step={0.01}
            change={(n, p) =>
              u.trackEdit(
                t.id,
                'Right pan',
                (d) => {
                  d.panRight = n
                },
                p,
              )
            }
          />
        )}
        <details>
          <summary>Gain staging and stereo</summary>
          {!t.frozen && (
            <Slider
              label="Trim"
              write={{ trackId: t.id, param: 'trimDb' }}
              u={u}
              min={-30}
              max={30}
              unit="dB"
              value={t.trimDb ?? 0}
              change={(n, p) =>
                u.trackEdit(
                  t.id,
                  'Trim',
                  (d) => {
                    d.trimDb = n
                  },
                  p,
                )
              }
            />
          )}
          <Slider
            label="Width"
            write={{ trackId: t.id, param: 'width' }}
            u={u}
            min={0}
            max={2}
            unit="×"
            step={0.01}
            reset={1}
            value={t.width ?? 1}
            change={(n, p) =>
              u.trackEdit(
                t.id,
                'Width',
                (d) => {
                  d.width = n
                },
                p,
              )
            }
          />
          <div className="flex">
            <select
              aria-label="Pan mode"
              value={pan}
              onChange={(e) =>
                u.trackEdit(t.id, 'Pan mode', (d) => {
                  d.panMode = e.target.value as Track['panMode']
                  d.pan = d.panMode === 'dual' ? -1 : 0
                  d.panRight = 1
                  d.panLaw = d.panMode === 'balance' ? 0 : -3
                })
              }
            >
              <option value="balance">Balance</option>
              <option value="dual">Dual pan</option>
              <option value="mono">Mono</option>
            </select>
            <select
              aria-label="Pan law"
              value={t.panLaw ?? (pan === 'balance' ? 0 : -3)}
              onChange={(e) =>
                u.trackEdit(t.id, 'Pan law', (d) => {
                  d.panLaw = +e.target.value as Track['panLaw']
                })
              }
            >
              {[0, -3, -4.5, -6].map((n) => (
                <option key={n} value={n}>
                  {n} dB
                </option>
              ))}
            </select>
          </div>
          {t.kind !== 'master' && (
            <label>
              <input
                type="checkbox"
                checked={!!t.soloSafe}
                onChange={(e) =>
                  u.trackEdit(t.id, 'Solo safe', (d) => {
                    d.soloSafe = e.target.checked
                  })
                }
              />{' '}
              Solo safe
            </label>
          )}
        </details>
        <OutputBus u={u} t={t} />
      </div>
      {(t.kind === 'instrument' || t.kind === 'audio') && <Playlists u={u} t={t} />}
      {t.kind === 'instrument' && (
        <Btn title="Instrument settings" onClick={() => u.open('instruments')}>
          Instrument settings
        </Btn>
      )}
      {t.frozen ? (
        <Btn title="Unfreeze track" active onClick={() => u.trackEdit(t.id, 'Unfreeze track', thaw)}>
          <Snowflake />
          Unfreeze track
        </Btn>
      ) : (
        <Rack u={u} t={t} />
      )}
      {!t.frozen && <Macros u={u} t={t} />}
      {t.kind !== 'master' && <Sends u={u} t={t} />}
      {!t.frozen && (t.kind === 'audio' || t.kind === 'instrument') && t.clips.length > 0 && (
        <div className="stack">
          {!why && (
            <Btn title="Freeze track" onClick={() => void printTrack(u, t.id, 'freeze')}>
              <Snowflake />
              Freeze track
            </Btn>
          )}
          {why && <small>{why}</small>}
          <Btn title="Print output" onClick={() => void printTrack(u, t.id, 'route')}>
            Print channel output
          </Btn>
        </div>
      )}
    </aside>
  )
}
