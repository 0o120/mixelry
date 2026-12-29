import { stereoClip } from '../channels'
import { mapSource } from '../domain'
import { visibleClip } from '../folders'
import { waveHeader } from '../media/pcm'
import { PPQ, RATE, type AudioClip, type Track, type MidiClip, type Asset, type Lane } from '../model'
import { expressionNumber } from './events'
import { ExchangeReport, LIMIT, requireValid, type ExchangeSource } from './types'
import { element as tag, documentXml, escape } from './xml'

export type Attached = { path: string; size: number; source: Asset; blob?: Blob; print?: AudioClip }
export type ExportPlan = { document: Blob; metadata: Blob; media: Attached[]; report: ExchangeReport }
const linear = (db: number) => (db <= -120 ? 0 : 10 ** (db / 20))
const color = (text?: string) => (text && /^#[\da-f]{6}$/i.test(text) ? text : undefined)

function real(value: number, unit: string, extra: Record<string, string | number> = {}) {
  return { value, unit, ...extra }
}
function transport(data: ExchangeSource, report: ExchangeReport) {
  const { tempo, meters } = data.song
  const initial = tag(
    'Transport',
    {},
    tag('Tempo', { id: 'tempo', ...real(tempo[0].bpm, 'bpm') }) +
      tag('TimeSignature', { id: 'signature', numerator: meters[0].beats, denominator: meters[0].unit }),
  )
  let changes = ''
  if (tempo.length > 1) {
    let points = tag('Target', { parameter: 'tempo' })
    for (const [i, point] of tempo.entries()) {
      points += tag('RealPoint', {
        time: point.tick / PPQ,
        value: point.bpm,
        interpolation: point.ramp ? 'linear' : 'hold',
      })
      const next = tempo[i + 1]
      if (point.ramp && next && point.endBpm !== undefined && next.bpm !== point.endBpm) {
        const end = next.tick / PPQ
        const near =
          end -
          Math.min((next.tick - point.tick) / PPQ / 2, Math.max(1e-9, Math.abs(end) * Number.EPSILON * 2))
        if (near > point.tick / PPQ && near < end)
          points += tag('RealPoint', { time: near, value: point.endBpm, interpolation: 'hold' })
        report.warn('Tempo', 'A ramp ending in a jump uses a separate point just before the boundary.')
      }
    }
    changes += tag('TempoAutomation', { unit: 'bpm', timeUnit: 'beats' }, points)
  }
  if (meters.length > 1)
    changes += tag(
      'TimeSignatureAutomation',
      { timeUnit: 'beats' },
      tag('Target', { parameter: 'signature' }) +
        meters
          .map((m) =>
            tag('TimeSignaturePoint', { time: m.tick / PPQ, numerator: m.beats, denominator: m.unit }),
          )
          .join(''),
    )
  return { initial, changes }
}

function controlPoints(clip: MidiClip, report: ExchangeReport) {
  const groups = new Map<string, { target: string; body: string }>()
  for (const event of clip.controllers) {
    if (event.tick < 0 || event.tick >= clip.lengthTicks) {
      report.warn(clip.name, 'Controller events outside the visible clip were omitted.')
      continue
    }
    const address = expressionNumber(event.cc)
    if (!address) {
      report.warn(clip.name, 'An unsupported controller was omitted.')
      continue
    }
    const key = event.channel + ' ' + event.cc
    let group = groups.get(key)
    if (!group) {
      group = { target: tag('Target', { ...address, channel: event.channel & 15 }), body: '' }
      groups.set(key, group)
    }
    const value = Math.round(event.value)
    requireValid(
      event.cc === -1 ? value >= -8192 && value <= 8191 : value >= 0 && value <= 127,
      'A MIDI controller is outside its standard range.',
    )
    group.body += tag('IntegerPoint', { time: event.tick / PPQ, value })
    report.controllers++
  }
  return [...groups.values()]
    .map((group) => tag('Points', { timeUnit: 'beats' }, group.target + group.body))
    .join('')
}
function gainPoint(db: number) {
  return db === 0
    ? ''
    : tag(
        'Points',
        { unit: 'linear' },
        tag('Target', { expression: 'gain' }) +
          tag('RealPoint', { time: 0, value: linear(db), interpolation: 'hold' }),
      )
}
function midi(clip: MidiClip, report: ExchangeReport) {
  requireValid(
    clip.notes.length + clip.controllers.length + report.notes + report.controllers <= LIMIT.events,
    'Too many MIDI events for DAWproject.',
  )
  report.midiClips++
  if (clip.midiWindow || clip.variations?.length)
    report.warn(clip.name, 'Hidden MIDI and alternate patterns stay in the original project.')
  if (clip.noteChain || clip.harmony)
    report.warn(
      clip.name,
      'Notes are exported before the local pattern and harmony processors. Use an audio print to preserve the processed result.',
    )
  if (clip.fadeIn || clip.fadeOut || clip.automation?.length)
    report.warn(clip.name, 'MIDI fades and clip automation require an audio print.')
  if (clip.gainDb)
    report.warn(clip.name, 'MIDI gain uses the clip gain expression. Instrument response can differ.')
  let notes = ''
  for (const note of clip.notes) {
    const duration = Math.min(note.duration, clip.lengthTicks - note.tick)
    if (note.tick < 0 || duration <= 0) {
      report.warn(clip.name, 'Notes outside the visible region were omitted.')
      continue
    }
    if (duration !== note.duration) report.warn(clip.name, 'Sustained notes were clipped at the region end.')
    if (note.probability !== undefined && note.probability !== 1)
      report.warn(clip.name, 'Probability was omitted. All exported notes will trigger.')
    notes += tag('Note', {
      time: note.tick / PPQ,
      duration: duration / PPQ,
      key: note.pitch,
      vel: note.velocity / 127,
      rel: note.releaseVelocity === undefined ? undefined : note.releaseVelocity / 127,
      channel: (note.channel ?? 0) & 15,
    })
    report.notes++
  }
  const controls = controlPoints(clip, report)
  const content = tag('Notes', { timeUnit: 'beats' }, notes)
  const extra = controls + gainPoint(clip.gainDb)
  return tag(
    'Clip',
    {
      name: clip.name,
      color: color(clip.color),
      time: clip.startTick / PPQ,
      duration: clip.lengthTicks / PPQ,
      contentTimeUnit: 'beats',
      playStart: 0,
      enable: !clip.muted,
    },
    extra ? tag('Lanes', { timeUnit: 'beats' }, content + extra) : content,
  )
}

function attachment(
  data: ExchangeSource,
  clip: AudioClip,
  report: ExchangeReport,
  files: Map<string, Attached>,
) {
  const source = data.assets[clip.assetId],
    blob = data.blobs.get(clip.assetId)
  requireValid(
    source && blob && data.sources[clip.assetId] && source.size === blob.size,
    'Relink the audio for “' + clip.name + '” before transferring.',
  )
  const reasons: string[] = []
  if (clip.reverse) reasons.push('reverse playback')
  if (clip.channel !== undefined) reasons.push('channel selection')
  if (clip.fadeRange || (clip.fadeShape && clip.fadeShape !== 'linear')) reasons.push('fade shape or phase')
  if (clip.automation?.length) reasons.push('clip automation')
  const pins = clip.warp
  const from = mapSource(clip, source.rate, 0),
    to = mapSource(clip, source.rate, clip.length)
  if (
    from < 0 ||
    to <= from ||
    to > source.frames + 1 ||
    (pins?.length &&
      (pins.length < 2 ||
        pins.length > 8192 ||
        pins.some(
          (p, i) => p.source < 0 || p.source > source.frames + 1 || (i > 0 && p.source <= pins[i - 1].source),
        )))
  )
    reasons.push('source bounds or a nonstandard warp')
  const render = reasons.length > 0
  const key = render ? 'clip-' + clip.id : source.id
  const prior = files.get(key)
  if (prior) return prior
  const direct = !render && !source.metadata?.pictureKind
  const ext =
    direct && /^(WAV|BW64|RF64) (PCM|float)$/.test(source.codec)
      ? 'wav'
      : direct && /^(AIFF|AIFC) (PCM|float)$/.test(source.codec)
        ? 'aiff'
        : direct && /^FLAC\b/.test(source.codec)
          ? 'flac'
          : undefined
  const path = 'audio/' + String(files.size + 1).padStart(4, '0') + '.' + (ext ?? 'wav')
  const channels = render ? (stereoClip(clip, source.channels) ? 2 : 1) : source.channels
  const frames = render ? clip.length : source.frames
  const rate = render ? RATE : source.rate
  const size = ext
    ? blob.size
    : frames * channels * 4 + waveHeader({ channels, rate, frames, bits: 32 }).byteLength
  requireValid(size <= LIMIT.entry, 'The audio for “' + clip.name + '” exceeds the 1 GiB member limit.')
  report.bytes += size
  requireValid(report.bytes < LIMIT.archive, 'Referenced audio exceeds the DAWproject transfer limit.')
  if (render)
    report.warn(
      clip.name,
      'This region is printed to Float32 WAV for ' +
        reasons.join(', ') +
        '. Its hidden handles and internal edits are omitted.',
    )
  else if (!ext)
    report.warn(clip.name, 'Source converted to a full-length Float32 WAV. Non-audio metadata was omitted.')
  const item: Attached = { path, source, size, ...(ext ? { blob } : {}), ...(render ? { print: clip } : {}) }
  files.set(key, item)
  return item
}
function audio(
  data: ExchangeSource,
  clip: AudioClip,
  report: ExchangeReport,
  files: Map<string, Attached>,
  beats: boolean,
) {
  const item = attachment(data, clip, report, files)
  const { source, print } = item
  report.audioClips++
  if (clip.picture)
    report.warn(clip.name, 'Linked video and picture timing are excluded. Only the audio transfers.')
  if (clip.take || clip.group || clip.stretchSource || clip.hits?.length)
    report.warn(clip.name, 'Take identity, edit links, stretch provenance and transient guides are omitted.')
  const duration = beats ? clip.lengthTicks! / PPQ : clip.length / RATE
  const channels = print ? (stereoClip(clip, source.channels) ? 2 : 1) : source.channels
  let body = tag(
    'Audio',
    {
      timeUnit: 'seconds',
      sampleRate: print ? RATE : source.rate,
      channels,
      duration: print ? duration : source.frames / source.rate,
    },
    tag('File', { path: item.path, external: false }),
  )
  const warped = !print && (clip.speed !== 1 || !!clip.warp?.length)
  if (warped) {
    const times = [
      0,
      ...(clip.warp ?? []).filter((x) => x.frame > 0 && x.frame < clip.length).map((x) => x.frame),
      clip.length,
    ]
    const points = times
      .map((n) => tag('Warp', { time: n / RATE, contentTime: mapSource(clip, source.rate, n) / source.rate }))
      .join('')
    body = tag('Warps', { timeUnit: 'seconds', contentTimeUnit: 'seconds' }, body + points)
    report.warn(
      clip.name,
      'Playback speed and warp anchors use DAWproject warps. Pitch processing can differ in another host.',
    )
  }
  if (!print && clip.gainDb) body = tag('Lanes', { timeUnit: 'seconds' }, body + gainPoint(clip.gainDb))
  return tag(
    'Clip',
    {
      time: beats ? clip.startTick! / PPQ : clip.start / RATE,
      duration,
      name: clip.name,
      color: color(clip.color),
      enable: !clip.muted,
      contentTimeUnit: 'seconds',
      playStart: print || warped ? 0 : clip.offset / source.rate,
      fadeTimeUnit: 'seconds',
      fadeInTime: print ? 0 : clip.fadeIn / RATE,
      fadeOutTime: print ? 0 : clip.fadeOut / RATE,
    },
    body,
  )
}

function lanePoints(lane: Lane, track: Track, parameter: string, report: ExchangeReport) {
  const gain = lane.param === 'gainDb'
  if (lane.points.some((p) => p.curve !== 0) || lane.mod || lane.lfo || gain)
    report.warn(
      track.name,
      'Automation retains written points. Curves, modulation and interpolation between levels may differ.',
    )
  return tag(
    'Points',
    { timeUnit: 'seconds', unit: gain ? 'linear' : 'normalized' },
    tag('Target', { parameter }) +
      lane.points
        .map((p) =>
          tag('RealPoint', {
            time: p.frame / RATE,
            value: gain ? linear(p.value) : (p.value + 1) / 2,
            interpolation: 'linear',
          }),
        )
        .join(''),
  )
}
function omissions(t: Track, report: ExchangeReport) {
  if (t.instrument)
    report.warn(
      t.name,
      'Instrument “' + t.instrument.type + '” needs an audio print to keep its sound. MIDI remains editable.',
    )
  for (const fx of t.effects)
    report.warn(
      t.name,
      'Use an audio print for “' + fx.type + '”' + (fx.sidechain ? ' and its sidechain.' : '.'),
    )
  const details: string[] = []
  if (t.trimDb) details.push('input trim')
  if (t.polarity) details.push('polarity')
  if (t.width !== undefined && t.width !== 1) details.push('stereo width')
  if (t.panLaw || (t.panMode && t.panMode !== 'balance')) details.push('pan law or mode')
  if (details.length) report.warn(t.name, 'An audio print preserves ' + details.join(', ') + '.')
  const omitted: string[] = []
  if (t.frozen) omitted.push('originals behind the frozen track')
  if (t.playlists?.length) omitted.push('alternate playlists')
  if (t.midiInput) omitted.push('live MIDI routing')
  if (t.macros?.length) omitted.push('macros')
  if (t.group) omitted.push('edit links')
  if (t.hidden) omitted.push('hidden status')
  if (t.locked) omitted.push('track lock')
  if (t.soloSafe) omitted.push('solo protection')
  if (omitted.length) report.warn(t.name, 'Omitted ' + omitted.join(', ') + '.')
}

type Group = { children: (Group | string)[]; folders: Map<string, Group>; name: string }
function branch(name: string): Group {
  return { children: [], folders: new Map(), name }
}
function structure(group: Group): string {
  return group.children
    .map((child) =>
      typeof child === 'string'
        ? child
        : tag('Track', { name: child.name, contentType: 'tracks' }, structure(child)),
    )
    .join('')
}

export function planExport(data: ExchangeSource): ExportPlan {
  const { song } = data
  const report = new ExchangeReport('Export', song.name)
  report.tracks = song.tracks.length
  requireValid(report.tracks && report.tracks <= LIMIT.tracks, 'Choose a project with 1–512 tracks.')
  const channels = new Map([...song.tracks, song.master].map((t, i) => [t.id, 'ch' + i]))
  const files = new Map<string, Attached>()
  const tree = branch('')
  let lanes = ''
  for (const [i, t] of [...song.tracks, song.master].entries()) {
    omissions(t, report)
    const track = 't' + i,
      channel = channels.get(t.id)!
    const pan = channel + 'pan',
      volume = channel + 'level'
    const role =
      t.kind === 'return'
        ? 'effect'
        : t.kind === 'bus'
          ? 'submix'
          : t.kind === 'master'
            ? 'master'
            : 'regular'
    const sends = t.sends
      .map((s) =>
        tag(
          'Send',
          { destination: channels.get(s.to), type: s.pre ? 'pre' : 'post' },
          tag('Volume', real(linear(s.db), 'linear')),
        ),
      )
      .join('')
    const fader = linear(t.gainDb)
    const body =
      tag('Mute', { value: t.muted }) +
      tag('Pan', real((t.pan + 1) / 2, 'normalized', { id: pan, min: 0, max: 1 })) +
      (sends ? tag('Sends', {}, sends) : '') +
      tag('Volume', real(fader, 'linear', { id: volume, min: 0, max: Math.max(2, fader) }))
    const strip = tag(
      'Channel',
      {
        id: channel,
        destination: t === song.master ? undefined : channels.get(t.output),
        role,
        solo: t.solo,
        audioChannels: 2,
      },
      body,
    )
    const types = [
      t.clips.some((c) => c.kind === 'audio') ? 'audio' : '',
      t.kind === 'instrument' || t.clips.some((c) => c.kind === 'midi') ? 'notes' : '',
    ].filter(Boolean)
    let folder = tree
    const names = t.folder?.split('/').filter(Boolean) ?? []
    requireValid(names.length < 20, 'Track folders are too deeply nested.')
    for (const name of names) {
      let next = folder.folders.get(name)
      if (!next) {
        next = branch(name)
        folder.folders.set(name, next)
        folder.children.push(next)
      }
      folder = next
    }
    folder.children.push(
      tag(
        'Track',
        {
          id: track,
          name: t.name,
          color: color(t.color),
          contentType: types.join(' ') || 'audio',
          loaded: true,
          comment: t.notes,
        },
        strip,
      ),
    )
    let wave = '',
      notes = '',
      automation = ''
    for (const clip of t.clips) {
      if (!visibleClip(clip)) {
        report.warn(t.name, 'Inactive take passes were omitted.')
        continue
      }
      if (clip.kind === 'audio') {
        const beats = clip.startTick !== undefined && clip.lengthTicks !== undefined && clip.lengthTicks > 0
        if (clip.startTick !== undefined && !beats)
          report.warn(clip.name, 'Missing beat duration. Absolute sample placement was used.')
        if (beats) notes += audio(data, clip, report, files, true)
        else wave += audio(data, clip, report, files, false)
      } else notes += midi(clip, report)
      requireValid(
        report.audioClips + report.midiClips <= LIMIT.clips &&
          report.notes + report.controllers <= LIMIT.events &&
          wave.length + notes.length <= LIMIT.xml,
        'The arrangement exceeds the exchange event limit.',
      )
    }
    for (const lane of t.automation) {
      if (!lane.disabled && lane.points.length && (lane.param === 'gainDb' || lane.param === 'pan'))
        automation += lanePoints(lane, t, lane.param === 'pan' ? pan : volume, report)
      else report.warn(t.name, 'Automation for “' + lane.param + '” is excluded. Use an audio print.')
    }
    const details =
      (wave ? tag('Clips', { timeUnit: 'seconds' }, wave) : '') +
      (notes ? tag('Clips', { timeUnit: 'beats' }, notes) : '') +
      automation
    if (details) lanes += tag('Lanes', { track }, details)
    requireValid(lanes.length <= LIMIT.xml, 'The arrangement XML exceeds 8 MiB.')
  }
  requireValid(files.size <= LIMIT.media, 'Too many embedded media files.')
  requireValid(report.audioClips + report.midiClips > 0, 'The arrangement has no visible clips.')
  for (const [field, name] of [
    [song.picture?.length, 'Picture edits'],
    [song.references?.length, 'Reference tracks'],
    [song.cue, 'Monitor mixes'],
    [song.liveSets?.length, 'Performance scenes'],
    [song.vcas?.length, 'VCA groups'],
    [song.collection?.length, 'The project collection'],
    [song.loopEnabled, 'The playback loop'],
    [song.grooves?.length, 'Groove templates'],
    [song.keys?.length, 'Key signatures'],
  ] as const)
    if (field) report.warn('Project', 'Left in the original project · ' + name)
  const timing = transport(data, report)
  const markers = song.markers
    .map((m) => {
      if (m.end !== undefined || m.trackIds?.length)
        report.warn(m.name, 'Region ends and marker track membership are omitted.')
      return tag('Marker', { name: m.name, time: m.frame / RATE, color: color(m.color) })
    })
    .join('')
  const arrangement = tag(
    'Arrangement',
    { name: song.name },
    tag('Lanes', { timeUnit: 'beats' }, lanes) +
      (markers ? tag('Markers', { timeUnit: 'seconds' }, markers) : '') +
      timing.changes,
  )
  const document = documentXml(
    tag(
      'Project',
      { version: '1.0' },
      tag('Application', { name: 'mixelry', version: '0.1.0' }) +
        timing.initial +
        tag('Structure', {}, structure(tree)) +
        arrangement,
    ),
    LIMIT.xml,
  )
  const metadata = documentXml(
    tag(
      'MetaData',
      {},
      tag('Title', {}, escape(song.name)) + (song.notes ? tag('Comment', {}, escape(song.notes)) : ''),
    ),
    LIMIT.manifest,
  )
  return { document, metadata, media: [...files.values()], report }
}
