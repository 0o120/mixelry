import { newTrack, routeSafe } from '../domain'
import type { Track, Song } from '../model'
import { LIMIT, requireValid, type ExchangeReport } from './types'
import { attr, bool, children, color, label, number, one, unexpected } from './xml'

export function level(node: Element, units: string) {
  if (units === 'decibel' && attr(node, 'value') === '-inf') return -120
  const n = number(node, 'value')
  requireValid(units === 'linear' || units === 'decibel', 'Expected linear or decibel gain.')
  requireValid(units === 'decibel' || n >= 0, 'Negative linear gain is unsupported.')
  const gain = units === 'linear' ? (n === 0 ? -120 : 20 * Math.log10(n)) : n
  requireValid(gain >= -240 && gain <= 120, 'The gain is outside the supported range.')
  return gain
}
export function balance(node: Element, units: string) {
  const n = number(node, 'value')
  const pan =
    units === 'normalized' ? 2 * n - 1 : units === 'linear' ? n : units === 'percent' ? n / 50 - 1 : NaN
  requireValid(Number.isFinite(pan) && pan >= -1 && pan <= 1, 'Invalid pan units or value.')
  return pan
}
export function channelValue(node: Element, param: 'gainDb' | 'pan', units: string) {
  return param === 'gainDb' ? level(node, units) : balance(node, units)
}

export type Registry = {
  refs: Map<string, Track>
  params: Map<string, { track: Track; param: 'gainDb' | 'pan'; units: string }>
}

export function readChannels(song: Song, structure: Element, report: ExchangeReport): Registry {
  const refs = new Map<string, Track>()
  const params: Registry['params'] = new Map()
  const pending: { track: Track; channel: Element }[] = []
  let hasMaster = false
  function visit(node: Element, parent: string) {
    requireValid(
      node.tagName === 'Channel' || node.tagName === 'Track',
      'Unsupported entry in the channel structure.',
    )
    const self = node.tagName === 'Channel'
    const channel = self ? node : one(node, 'Channel')
    const nested = self ? [] : children(node, 'Track')
    const name = label(node, attr(channel, 'name') || 'Track ' + (song.tracks.length + 1))
    const folder = [parent, name.replaceAll('/', '∕')].filter(Boolean).join('/')
    const role = attr(channel, 'role', 'regular')
    requireValid(
      ['master', 'regular', 'effect', 'submix', 'vca'].includes(role),
      'Unknown DAWproject mixer role.',
    )
    if (!self) unexpected(node, ['Track', 'Channel'], report, name)
    if (channel || !nested.length) {
      const content = attr(node, 'contentType').split(/[,\s]+/)
      for (const key of content)
        if (key && !['audio', 'notes', 'automation', 'tracks'].includes(key))
          report.warn(name, 'Track content “' + key + '” is unsupported.')
      const kind =
        role === 'master'
          ? 'master'
          : role === 'effect'
            ? 'return'
            : role === 'submix' || role === 'vca' || nested.length
              ? 'bus'
              : content.includes('notes')
                ? 'instrument'
                : 'audio'
      if (kind === 'master') {
        requireValid(!hasMaster, 'A DAWproject may contain only one master channel.')
        hasMaster = true
      }
      const track = kind === 'master' ? song.master : newTrack(kind, name, song.tracks.length)
      track.name = name
      if (parent && kind !== 'master') track.folder = parent
      track.color = color(node) ?? track.color
      if (attr(node, 'comment')) track.notes = attr(node, 'comment').slice(0, 4096)
      for (const key of [attr(node, 'id'), attr(channel, 'id')]) if (key) refs.set(key, track)
      track.muted = !bool(node, 'loaded', true)
      if (track.muted) report.warn(name, 'Unloaded channel imported muted.')
      if (role === 'vca') report.warn(name, 'VCA control links are unavailable. Imported as an empty bus.')
      if (channel) pending.push({ channel, track })
      if (kind !== 'master') song.tracks.push(track)
      requireValid(song.tracks.length <= LIMIT.tracks, 'Too many DAWproject tracks.')
    }
    for (const child of nested) visit(child, folder)
  }
  for (const node of structure.children) visit(node, '')
  requireValid(song.tracks.length, 'The project has no editable tracks.')
  for (const { track, channel } of pending) {
    const scope = track.name
    const slots = ['Devices', 'Mute', 'Pan', 'Sends', 'Volume']
    unexpected(channel, slots, report, scope)
    const devices = one(channel, 'Devices')
    if (devices)
      for (const device of devices.children) {
        const name = attr(device, 'deviceName') || attr(device, 'name') || device.tagName
        report.warn(
          scope,
          '“' +
            name +
            '” (' +
            device.tagName +
            ') and its state were left inactive. Use a print or choose a local replacement.',
        )
      }
    track.muted ||= bool(one(channel, 'Mute'), 'value', false)
    track.solo = bool(channel, 'solo', false)
    const target = attr(channel, 'destination')
    if (target && track !== song.master) {
      const destination = refs.get(target)
      requireValid(destination, 'Unknown channel routing destination on “' + scope + '”.')
      track.output = destination.id
    }
    for (const key of ['Pan', 'Volume']) {
      const control = one(channel, key)
      if (!control) continue
      const param = key === 'Pan' ? 'pan' : 'gainDb'
      const units = attr(control, 'unit')
      if (control.hasAttribute('value')) track[param] = channelValue(control, param, units)
      const id = attr(control, 'id')
      if (id) params.set(id, { track, param, units })
    }
    const sends = one(channel, 'Sends')
    unexpected(sends, ['Send'], report, scope)
    for (const node of children(sends, 'Send')) {
      const destination = refs.get(attr(node, 'destination'))
      requireValid(destination, 'A send on “' + scope + '” has no available destination.')
      const mode = attr(node, 'type', 'post')
      requireValid(mode === 'pre' || mode === 'post', 'Invalid send mode.')
      const value = one(node, 'Volume', true)!
      if (track === song.master || !bool(one(node, 'Enable'), 'value', true)) {
        report.warn(scope, 'A master or disabled send was omitted.')
        continue
      }
      if (one(node, 'Pan')) report.warn(scope, 'Send pan was omitted.')
      track.sends.push({ to: destination.id, pre: mode === 'pre', db: level(value, attr(value, 'unit')) })
    }
  }
  requireValid(
    routeSafe(song),
    'The imported output and send routes form a cycle or have a missing destination.',
  )
  report.tracks = song.tracks.length
  return { refs, params }
}
