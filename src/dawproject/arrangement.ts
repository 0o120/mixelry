import { clamp, id } from '../domain'
import { RATE, type AudioClip, type Song } from '../model'
import { memberPath } from './archive'
import { automation, controlNumber, readNotes, type Reader, type Window } from './events'
import { attr, bool, children, color, integer, label, number, one, unit, unexpected } from './xml'
import { at } from './timing'
import { requireValid, LIMIT } from './types'

export type MediaRequest = { rate: number; channels: number; duration: number }
type Pin = { frame: number; source: number }

function projectPoint(points: Pin[], frame: number) {
  let a = 0,
    b = points.length - 1
  while (b - a > 1) {
    const i = (a + b) >>> 1
    if (frame < points[i].frame) b = i
    else a = i
  }
  return (
    points[a].source +
    ((frame - points[a].frame) * (points[b].source - points[a].source)) / (points[b].frame - points[a].frame)
  )
}
function applyFades(clip: AudioClip, scope: Window) {
  const start = clip.start,
    end = start + clip.length
  const [a, b] = scope.incoming ?? [0, 0]
  const [c, d] = scope.outgoing ?? [0, 0]
  const phase = (t: number, x: number, y: number) => clamp((t - x) / (y - x), 0, 1)
  if (b > a) clip.fadeIn = clamp(b - start, 0, clip.length)
  if (d > c) clip.fadeOut = clamp(end - c, 0, clip.length)
  if ((clip.fadeIn && (a !== start || b > end)) || (clip.fadeOut && (d !== end || c < start)))
    clip.fadeRange = {
      inStart: clip.fadeIn ? phase(start, a, b) : 0,
      inEnd: clip.fadeIn ? phase(end, a, b) : 1,
      outStart: clip.fadeOut ? 1 - phase(start, c, d) : 1,
      outEnd: clip.fadeOut ? 1 - phase(end, c, d) : 0,
    }
}

function audio(ctx: Reader, scope: Window, node: Element, media: Map<string, MediaRequest>, warps?: Element) {
  const { map, report } = ctx
  const { track } = scope
  requireValid(track && track.kind !== 'master', 'An audio timeline needs an assigned track.')
  const rate = integer(node, 'sampleRate', 1000, 768000)
  const channels = integer(node, 'channels', 1, 32)
  const duration = number(node, 'duration')
  requireValid(duration > 0 && duration * rate <= LIMIT.frames, 'Invalid media duration.')
  const file = one(node, 'File', true)!
  requireValid(
    !bool(file, 'external', false),
    'This session references external audio. Re-export with media included.',
  )
  const path = memberPath(attr(file, 'path'))
  const prior = media.get(path)
  requireValid(
    !prior ||
      (prior.channels === channels && prior.rate === rate && Math.abs(prior.duration - duration) * rate <= 1),
    'Conflicting media declarations for ' + path + '.',
  )
  if (channels > 2)
    report.warn(track.name, 'Multichannel media is retained. Playback uses its first channel pair.')
  if (attr(node, 'algorithm'))
    report.warn(track.name, 'Vendor audio algorithms were omitted. Verify timing and pitch.')
  let start = scope.begin,
    end = scope.end,
    offset: number
  let pins: Pin[] | undefined
  if (warps) {
    const knots = children(warps, 'Warp')
    requireValid(knots.length >= 2 && knots.length <= 8192, 'Audio warps require 2–8192 markers.')
    ctx.events(knots.length)
    const time = unit(warps, scope.basis),
      content = unit(warps, 'seconds', 'contentTimeUnit')
    const absolute: Pin[] = []
    for (const point of knots) {
      const frame = at(map, scope.origin, number(point, 'time'), time)
      const value = number(point, 'contentTime')
      const source =
        content === 'seconds'
          ? value * rate
          : ((at(map, scope.origin, value, content) - scope.origin) * rate) / RATE
      const before = absolute.at(-1)
      requireValid(
        Number.isFinite(frame) &&
          source >= 0 &&
          source <= duration * rate + 2 &&
          (!before || (frame > before.frame && source > before.source)),
        'Unsupported reversed or unordered warp markers. Supply an audio print.',
      )
      absolute.push({ frame, source })
    }
    if (!Number.isFinite(end)) end = absolute.at(-1)!.frame
    const left = report.frame(start),
      right = report.frame(end)
    const points = new Map<number, number>()
    offset = projectPoint(absolute, start)
    points.set(0, offset)
    for (const p of absolute) {
      const frame = report.frame(p.frame) - left
      if (frame > 0 && frame < right - left) points.set(frame, p.source)
    }
    points.set(right - left, projectPoint(absolute, end))
    pins = [...points].map(([frame, source]) => ({ frame, source }))
    requireValid(
      pins.every(
        (p, i) =>
          p.source >= -1e-5 && p.source <= duration * rate + 2 && (!i || p.source > pins![i - 1].source),
      ),
      'Warp range falls outside the original audio. Supply an aligned print.',
    )
    if (offset < 0) pins[0].source = offset = 0
    report.warn(
      track.name,
      'Warp markers were preserved as a varying playback rate. Pitch preservation requires an audio print.',
    )
  } else {
    const naturalEnd = scope.origin + duration * RATE
    if (start < scope.origin - 1e-6)
      report.warn(track.name, 'Leading empty time before source audio was omitted.')
    if (Number.isFinite(end) && end - naturalEnd > 1)
      report.warn(track.name, 'Empty clip time past the original was omitted.')
    start = Math.max(start, scope.origin)
    end = Math.min(end, naturalEnd)
    offset = Math.max(0, ((start - scope.origin) * rate) / RATE)
    if (Math.abs(offset - Math.round(offset)) < 1e-6) offset = Math.round(offset)
  }
  if (end <= start) return
  const from = report.frame(start),
    length = report.frame(end) - from
  requireValid(length >= 1 && from >= 0, 'An audio clip falls outside the project sample range.')
  ctx.clip()
  media.set(path, { rate, channels, duration })
  requireValid(media.size <= LIMIT.media, 'Too many embedded audio files.')
  const clip: AudioClip = {
    kind: 'audio',
    id: id(),
    assetId: path,
    name: scope.name || label(node, track.name),
    start: from,
    length,
    offset,
    speed: 1,
    ...(scope.placement === 'beats'
      ? {
          startTick: map.frameToTick(start),
          lengthTicks: map.frameToTick(end) - map.frameToTick(start),
        }
      : {}),
    ...(pins ? { warp: pins } : {}),
    muted: !scope.enabled,
    gainDb: scope.gain ?? 0,
    fadeIn: 0,
    fadeOut: 0,
    ...(scope.color ? { color: scope.color } : {}),
  }
  applyFades(clip, scope)
  track.clips.push(clip)
  report.audioClips++
}

export function readArrangement(ctx: Reader, song: Song, arrangement: Element, ids: Map<string, Element>) {
  const { report, map, registry } = ctx
  const media = new Map<string, MediaRequest>()
  const visiting = new Set<Element>()
  const root: Window = { origin: 0, begin: 0, end: Infinity, basis: 'beats', name: '', enabled: true }

  function clip(node: Element, parent: Window) {
    const { basis } = parent
    const content = unit(node, basis, 'contentTimeUnit')
    const fade = unit(node, basis, 'fadeTimeUnit')
    const name = label(node, parent.name)
    const begin = at(map, parent.origin, number(node, 'time'), basis)
    const start = number(node, 'playStart', 0)
    let origin = at(map, begin, -start, content)
    const duration = node.hasAttribute('duration') ? number(node, 'duration') : undefined
    const stop = node.hasAttribute('playStop') ? number(node, 'playStop') : undefined
    requireValid(duration === undefined || duration > 0, 'Clip duration must be positive.')
    requireValid(stop === undefined || stop > start, 'Clip playStop must follow playStart.')
    let end =
      duration !== undefined
        ? at(map, begin, duration, basis)
        : stop !== undefined
          ? at(map, origin, stop, content)
          : parent.end
    const enabled = parent.enabled && bool(node, 'enable', true)
    const key = attr(node, 'reference')
    const timeline = key ? ids.get(key) : node.firstElementChild
    requireValid(
      timeline && node.childElementCount === (key ? 0 : 1),
      'A clip must contain one timeline or one valid reference.',
    )
    if (key) report.warn(parent.track?.name ?? 'Clip', 'Linked clips became independent copies.')
    const incoming = number(node, 'fadeInTime', 0)
    const outgoing = number(node, 'fadeOutTime', 0)
    requireValid(
      Number.isFinite(begin) &&
        Number.isFinite(origin) &&
        (end === Infinity || Number.isFinite(end)) &&
        end > begin,
      'Invalid DAWproject clip range.',
    )
    if (begin < 0 && begin < parent.begin)
      report.warn(parent.track?.name ?? 'Arrangement', 'Content before project zero was trimmed.')
    if (incoming < 0 || outgoing < 0)
      report.warn(parent.track?.name ?? 'Arrangement', 'Negative crossfades became fades inside clip bounds.')
    if (stop !== undefined && duration !== undefined && !node.hasAttribute('loopEnd')) {
      const visibleEnd = at(map, origin, stop, content)
      if (end - visibleEnd > 1)
        report.warn(
          parent.track?.name ?? 'Arrangement',
          'Empty time after the play-stop boundary was omitted.',
        )
      end = Math.min(end, visibleEnd)
    }
    const inside: Window = {
      ...parent,
      origin,
      basis: content,
      placement: basis,
      name,
      enabled,
      color: color(node) ?? parent.color,
      begin: Math.max(begin, parent.begin),
      end: Math.min(end, parent.end),
    }
    if (incoming) inside.incoming = [begin, at(map, begin, Math.abs(incoming), fade)]
    if (outgoing && Number.isFinite(end)) inside.outgoing = [at(map, end, -Math.abs(outgoing), fade), end]
    if (inside.begin >= inside.end) return
    if (node.hasAttribute('loopEnd') || node.hasAttribute('loopStart')) {
      const left = number(node, 'loopStart', 0),
        right = number(node, 'loopEnd')
      requireValid(Number.isFinite(inside.end) && right > left && right > start, 'Invalid DAWproject loop.')
      let cursor = begin
      for (let i = 0; cursor < inside.end - 1e-7; i++) {
        const boundary = at(map, origin, right, content)
        requireValid(
          i < LIMIT.clips && boundary - cursor >= 1e-7,
          'Excessive or invalid DAWproject loop expansion.',
        )
        if (boundary > inside.begin)
          visit(timeline, {
            ...inside,
            origin,
            begin: Math.max(cursor, inside.begin),
            end: Math.min(inside.end, boundary),
          })
        cursor = boundary
        origin = at(map, boundary, -left, content)
      }
      report.warn(parent.track?.name ?? 'Clip', 'Loop repetitions became independently editable clips.')
    } else visit(timeline, inside)
  }

  function visit(node: Element, parent: Window) {
    ctx.visit(1)
    requireValid(
      !visiting.has(node) && visiting.size < LIMIT.depth,
      'Circular or excessively nested timeline references.',
    )
    visiting.add(node)
    try {
      const key = attr(node, 'track')
      const track = key ? registry.refs.get(key) : parent.track
      requireValid(!key || track, 'Timeline references an unknown track.')
      const scope: Window = { ...parent, track, basis: unit(node, parent.basis) }
      const name = track?.name ?? 'Arrangement'
      switch (node.tagName) {
        case 'Lanes': {
          const notes: Element[] = [],
            control: Element[] = [],
            nested: Element[] = []
          ctx.visit(node.childElementCount)
          for (const item of node.children) {
            if (item.hasAttribute('track')) nested.push(item)
            else if (item.tagName === 'Notes') notes.push(item)
            else if (item.tagName === 'Points') {
              const target = one(item, 'Target', true)!
              if (controlNumber(target) !== undefined) control.push(item)
              else {
                const gain = automation(ctx, item, scope)
                if (gain !== undefined) scope.gain = (scope.gain ?? 0) + gain
              }
            } else nested.push(item)
          }
          if (notes.length || control.length) readNotes(ctx, scope, notes, control)
          for (const child of nested) visit(child, scope)
          break
        }
        case 'Clips':
          unexpected(node, ['Clip'], report, name)
          ctx.visit(node.childElementCount)
          for (const item of children(node, 'Clip')) clip(item, scope)
          break
        case 'Notes':
          readNotes(ctx, scope, [node], [])
          break
        case 'Points':
          if (controlNumber(one(node, 'Target', true)!) !== undefined) readNotes(ctx, scope, [], [node])
          else automation(ctx, node, scope)
          break
        case 'Audio':
          audio(ctx, scope, node, media)
          break
        case 'Warps': {
          const target = one(node, 'Audio')
          requireValid(
            target && node.childElementCount === children(node, 'Warp').length + 1,
            'Only audio timelines can be warped in this exchange subset.',
          )
          audio(ctx, scope, target, media, node)
          break
        }
        case 'Markers':
        case 'markers':
          ctx.events(node.childElementCount)
          for (const item of children(node, 'Marker')) {
            const frame = report.frame(at(map, scope.origin, number(item, 'time'), scope.basis))
            if (frame < scope.begin || frame >= scope.end) continue
            song.markers.push({
              id: id(),
              name: label(item, 'Marker'),
              frame,
              color: color(item),
              ...(track ? { trackIds: [track.id] } : {}),
            })
          }
          break
        case 'Project':
        case 'Clip':
        case 'Track':
        case 'Channel':
          throw Error('Invalid DAWproject timeline reference.')
        default:
          report.warn(name, node.tagName + ' timeline omitted. Request an aligned audio print if needed.')
      }
    } finally {
      visiting.delete(node)
    }
  }
  const lanes = one(arrangement, 'Lanes')
  if (lanes) visit(lanes, root)
  const markers = one(arrangement, 'Markers')
  if (markers) visit(markers, { ...root, basis: unit(lanes, 'beats') })
  for (const track of song.tracks) {
    if (track.clips.some((c) => c.kind === 'midi'))
      report.warn(
        track.name,
        'Imported notes use a local synthesizer. Choose a replacement instrument or use an aligned audio print.',
      )
  }
  requireValid(
    report.audioClips + report.midiClips > 0,
    'This arrangement has no supported audio or MIDI clips. Request aligned WAV and MIDI files.',
  )
  return media
}
