import { routing } from '../engine/graph'
import { effectSpecs } from '../engine/effects'
import { instrumentSpecs } from '../engine/instruments'
import { runtimeState } from '../processor-state'
import type { Effect, Instrument, Song, Track } from '../model'
import type { Bundle, Capture } from './types'

export type Device = {
  label: string
  type: string
  state: string
  unavailable: boolean
  affected: boolean
  frozen: boolean
}
export type Channel = {
  track: Track
  role: string
  route: string
  switches: string[]
  devices: Device[]
  issues: number
  affected: number
}
export type Overview = {
  channels: Channel[]
  byId: Map<string, Channel>
  affected: number
  issues: number
  safe: boolean
}

function devices(t: Track) {
  const list: Device[] = []
  function add(v: Effect | Instrument, label: string, insert: boolean, frozen: boolean) {
    const available = Object.hasOwn(insert ? effectSpecs : instrumentSpecs, v.type)
    const loaded = available ? runtimeState(v) : undefined
    const unavailable = !loaded
    const status = !available
      ? 'Unavailable'
      : !loaded
        ? 'Unsupported state'
        : loaded === v
          ? 'Available'
          : 'Converted at playback'
    const fx = insert ? (v as Effect) : undefined
    const bypass = fx && !fx.enabled
    const where = [label, v.type, v.stateVersion === undefined ? '' : 'v' + v.stateVersion]
      .filter(Boolean)
      .join(' · ')
    const action = frozen
      ? 'Behind freeze'
      : bypass
        ? fx.safeBypass
          ? 'Safe mode bypass'
          : 'Disabled'
        : unavailable
          ? insert
            ? 'Bypassed'
            : 'Silent voice'
          : fx
            ? 'Enabled · ' + Math.round((fx.wet ?? 1) * 100) + '% wet setting'
            : 'Active voice'
    list.push({
      label: where,
      type: v.type,
      state: status + ' · ' + action,
      unavailable,
      affected: unavailable && !bypass && !frozen,
      frozen,
    })
  }
  function visit(voice: Instrument, path: number[], frozen: boolean) {
    add(voice, path.length ? 'Layer ' + path.join('.') : 'Instrument', false, frozen)
    voice.layers?.forEach((n, i) => visit(n, [...path, i + 1], frozen))
  }
  for (const part of [t, t.frozen]) {
    if (!part) continue
    if (part.instrument) visit(part.instrument, [], part !== t)
    part.effects.forEach((fx, i) => add(fx, 'Insert ' + (i + 1) + ' · ' + fx.id, true, part !== t))
  }
  return list
}
const roles = {
  master: 'Full mix',
  audio: 'Audio',
  instrument: 'Instrument',
  bus: 'Bus',
  return: 'Return',
}
export function overview(song: Song): Overview {
  const routes = new Map(routing(song).map((r) => [r.track.id, r]))
  const name = (key: string) => routes.get(key)?.track.name ?? key
  let safe = false,
    affected = 0,
    issues = 0
  const channels = [song.master, ...song.tracks].map((track) => {
    const path = routes.get(track.id)!
    const items = devices(track)
    const switches = [
      track.muted ? 'Muted' : '',
      track.hidden ? 'Hidden' : '',
      track.solo ? 'Solo' : '',
      !path.audible ? (path.trigger ? 'Detector only' : 'Outside solo') : '',
      track.frozen ? 'Frozen' : '',
      track.locked ? 'Locked' : '',
      track.playlists?.length
        ? track.playlists.length + (track.playlists.length === 1 ? ' saved playlist' : ' saved playlists')
        : '',
    ].filter(Boolean)
    const routesText = [
      track === song.master ? 'Final stereo output' : 'Post-fader → ' + name(track.output || 'master'),
      ...track.sends.map((v) => (v.pre ? 'Pre' : 'Post') + ' send → ' + name(v.to) + ' · ' + v.db + ' dB'),
      ...track.effects.flatMap((fx) => (fx.sidechain ? ['Key from ' + name(fx.sidechain)] : [])),
      ...(track.midiInput ? ['Notes from ' + name(track.midiInput.trackId)] : []),
      ...(song.vcas ?? [])
        .filter((v) => v.members.includes(track.id))
        .map((v) => 'VCA ' + v.name + (v.muted ? ' muted' : '')),
    ].join(' · ')
    if (track.effects.some((e) => e.safeBypass)) safe = true
    const missing = items.filter((d) => d.unavailable).length,
      active = items.filter((d) => d.affected).length
    affected += active
    issues += missing
    return {
      track,
      role: roles[track.kind],
      route: routesText,
      switches,
      devices: items,
      issues: missing,
      affected: active,
    }
  })
  return { channels, byId: new Map(channels.map((c) => [c.track.id, c])), affected, issues, safe }
}

export function peakText(amplitude: number) {
  return amplitude > 0 ? (20 * Math.log10(amplitude)).toFixed(2) + ' dBFS' : 'Silence'
}
export function timingText(c: Capture) {
  const activity =
    c.first < 0 ? 'No signal above −120 dBFS' : 'Signal from sample ' + c.first + ' to ' + (c.end - 1)
  return (
    activity +
    ' · ' +
    c.delay +
    ' alignment samples · ' +
    peakText(c.peak) +
    (c.over ? ' · ' + c.over + ' frames above 0 dBFS' : '')
  )
}
export function summary(c: Channel) {
  return [
    c.role + ' · ' + c.track.name + ' · ' + c.track.id,
    c.route,
    c.switches.join(' · '),
    c.track.clips.length +
      ' clips · ' +
      c.track.automation.length +
      ' automation lanes · ' +
      c.track.gainDb +
      ' dB fader',
    ...(c.devices.length ? c.devices.map((d) => d.label + ' · ' + d.state) : ['No inserted devices']),
  ]
    .filter(Boolean)
    .join('\n')
}

export function processingReport(bundle: Bundle, detail: Overview) {
  const { source, rendered } = bundle
  const info = rendered.portablePrint
  const captures = new Map(info.outputs.map((o, i) => [o.source, { o, i }]))
  const text = [
    'mixelry · Portable prints · ' + source.song.name,
    'Source revision ' + source.id + ' · Print revision ' + rendered.id,
    'Stereo WAV · 48 kHz · Float32 · first sample 0 · length ' + info.frames + ' samples',
    'Program ' +
      info.body +
      ' samples · tail ' +
      (info.frames - info.body) +
      ' samples · compensated latency ' +
      info.latency +
      ' samples',
    'Only the full mix is active on opening. Channel prints are muted post-fader inspection copies.',
    'A bus or return may contain other channels. Summing these files can duplicate audio.',
    'Use Portable prints to audition. Open an editable copy for the original routing or add muted tracks.',
    'Use Download full history to preserve both source and recipient edits.',
    info.acknowledged
      ? 'Sender accepted missing devices or a safe-mode bypass.'
      : 'No active unsupported devices or safe-mode bypass reported by sender.',
  ]
  for (const channel of detail.channels) {
    const found = captures.get(channel.track.id)
    const sender = found && rendered.song.tracks[found.i].notes
    text.push('', summary(channel))
    if (found) {
      text.push('Audio SHA-256 ' + found.o.assetId, timingText(found.o))
      if (typeof sender === 'string') text.push('Sender report', sender)
    } else text.push('Editable source only · no separate print requested')
  }
  return text.join('\n') + '\n'
}
