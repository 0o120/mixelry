import { audioClip, fx, midiClip, newProject, newTrack, songTemplate } from '../src/domain'
import { decodeFile } from '../src/media/decode'
import type { Blobs, Sources } from '../src/model'
import { wave } from './e2e/signals'

/** No imported music. Calibrated impulses, seeded low-level noise and a
 * single gated test oscillator exercise the media and extension paths. */
export async function fixture(seconds = 1, unknown = false) {
  const room = await decodeFile(new Blob([Uint8Array.from(wave(44100, seconds, 812, 2))]), 'Room probe.wav')
  const trigger = await decodeFile(new Blob([Uint8Array.from(wave(48000, seconds, 841, 1))]), 'Key probe.wav')
  const hidden = await decodeFile(
    new Blob([Uint8Array.from(wave(48000, 0.125, 857, 1))]),
    'Alternate probe.wav',
  )
  const old = await decodeFile(
    new Blob([Uint8Array.from(wave(48000, 0.125, 788, 1))]),
    'Unrelated history.wav',
  )
  const song = songTemplate('Device audit')
  song.tempo = [
    { tick: 0, bpm: 120 },
    { tick: 960, bpm: 84 },
  ]
  song.meters = [
    { tick: 0, beats: 4, unit: 4 },
    { tick: 3840, beats: 3, unit: 4 },
  ]
  song.markers = [{ frame: 3024, id: 'start', name: 'Reference impulse' }]
  const voice = newTrack('audio', 'Test microphone'),
    key = newTrack('audio', 'Detector'),
    aux = newTrack('return', 'Shared send'),
    bus = newTrack('bus', 'Both channels'),
    inst = newTrack('instrument', 'Calibration')
  voice.output = bus.id
  key.output = bus.id
  key.hidden = true
  song.markers.push({
    id: 'group',
    name: 'Linked region',
    frame: 7000,
    end: 14000,
    trackIds: [voice.id, key.id],
  })
  key.gainDb = -17
  const hit = audioClip(room.asset, 3024)
  hit.offset = 200
  hit.length -= 400
  hit.fadeIn = 277
  hit.fadeOut = 180
  voice.clips = [hit]
  const alt = audioClip(hidden.asset)
  alt.muted = true
  voice.playlists = [{ id: 'take-b', name: 'Alternate', clips: [alt] }]
  key.clips = [audioClip(trigger.asset)]
  const echo = fx('delay')
  echo.params.time = 0.023
  echo.params.feedback = 0.12
  echo.wet = 1
  aux.effects = [echo]
  voice.effects = [
    Object.assign(fx('tremolo'), { stateVersion: 0, params: { depthPercent: 72, rate: 4, spread: 0.3 } }),
    Object.assign(fx('compressor'), { sidechain: key.id }),
  ]
  voice.sends = [{ to: aux.id, db: -12, pre: true }]
  key.sends = [{ to: aux.id, db: -17, pre: false }]
  voice.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -3, curve: 0 },
        { frame: 30000, value: -11, curve: 0 },
      ],
    },
  ]
  const pre = fx('limiter')
  pre.params.lookahead = 7
  bus.effects = [pre]
  const color = fx('saturation')
  color.params.oversample = 2
  color.params.drive = 2
  song.master.effects = [color, fx('tremolo')]
  song.master.gainDb = -4.75
  const event = midiClip(song, 0, 'Oscillator test', 1)
  event.notes = [{ id: 'signal', pitch: 69, duration: 120, tick: 120, velocity: 87 }]
  inst.clips = [event]
  inst.instrument = { type: 'phase', stateVersion: 1, params: { gainDb: -12, color: 0.23, skew: 0.17 } }
  if (unknown) {
    voice.effects.push(
      Object.assign(fx('eq'), {
        type: 'unknown-probe',
        params: { probe: 7 },
        opaque: { inert: 'https://example.invalid/blocked.js', token: 'retain-me' },
      }),
    )
    inst.instrument.stateVersion = 124
  }
  song.tracks = [voice, key, aux, bus, inst]
  const project = newProject(song)
  const blobs: Blobs = new Map(),
    sources: Sources = {}
  for (const file of [room, trigger, hidden, old]) {
    project.assets[file.asset.id] = file.asset
    blobs.set(file.asset.id, file.blob)
    sources[file.asset.id] = file.pcm
  }
  const request = { op: 'portablePrint' as const, song, sources, picks: song.tracks.map((t) => t.id) }
  return { project, sources, blobs, song, voice, key, aux, bus, inst, hidden, old, room, trigger, request }
}
