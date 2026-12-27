/** Stress frame-accurate whole-song edits against the same continuous source.
 * Uses generated signals in memory, no file access or user recordings. */
import { strict as a } from 'node:assert'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { placeSection } from '../src/arrange'
import { audioClip, commit, newProject, newTrack, songTemplate, update } from '../src/domain'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { RATE, type Lane, type Song } from '../src/model'
import { validateProject } from '../src/storage/validate'
import { pack as packProject, unpack as unpackProject } from '../src/storage/archive'
import { isDeepStrictEqual } from 'node:util'
import { recordingWave } from '../src/media/pcm'

const n = 64,
  parts = 96,
  clipSize = 12000
const frames = parts * clipSize
const range = { start: 217339, end: 503557 },
  at = frames + 20123
let seed = 12536
const pcm = {
  rate: RATE,
  channels: Array.from({ length: 2 }, (_, c) =>
    Float32Array.from({ length: RATE * 2 }, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return ((seed / 2147483648 - 1) * 0.09 + 0.06 * Math.cos(i * 0.117)) * (c ? -0.87 : 1)
    }),
  ),
}
const wave = recordingWave(pcm)
const key = createHash('sha256')
  .update(new Uint8Array(await wave.arrayBuffer()))
  .digest('hex')
const asset = {
  id: key,
  codec: 'WAV',
  name: 'Synthetic.wav',
  rate: RATE,
  channels: 2,
  size: wave.size,
  frames: RATE * 2,
  bits: 32,
}
const assets = { [key]: asset }
const sources = { [key]: pcm }
const song = songTemplate('Section stress')
const originalTempo = Array.from({ length: 32 }, (_, i) => ({
  tick: i * 1920,
  bpm: 108 + 18 * Math.sin(i * 0.88),
  ramp: i % 4 !== 3 && i !== 31,
}))
song.tempo = originalTempo
song.meters = [
  { tick: 0, unit: 4, beats: 4 },
  { tick: 15360, unit: 8, beats: 7 },
  { tick: 28800, unit: 4, beats: 3 },
]
song.keys = [
  { tick: 0, fifths: 1, minor: false },
  { tick: 13440, fifths: -2, minor: true },
]
function controls(channel: number, base: number): Lane[] {
  return [
    {
      param: 'gainDb',
      points: Array.from({ length: 513 }, (_, i) => ({
        frame: Math.round((i * frames) / 512),
        value: base + 3 * Math.cos(i * 0.019 + channel),
        curve: [0, 0.7, -0.5][i % 3],
      })),
    },
  ]
}
const buses = Array.from({ length: 8 }, (_, i) => newTrack('bus', 'Submix ' + (i + 1), i))
const total = newTrack('bus', 'All')
for (const bus of buses) bus.output = total.id
for (let ch = 0; ch < n; ch++) {
  const t = newTrack('audio', 'Channel ' + ch, ch)
  t.output = buses[Math.floor(ch / 8)].id
  t.folder = 'Project/Section ' + Math.floor(ch / 8)
  t.pan = ((ch % 7) - 3) / 3
  t.automation = controls(ch, -31)
  for (let j = 0; j < parts; j++) {
    const clip = audioClip(asset, j * clipSize)
    clip.length = clipSize
    clip.offset = (j * 833 + ch * 770) % 70000
    clip.reverse = (j + ch) % 3 === 0
    clip.fadeIn = 700 + (ch % 20)
    clip.fadeOut = 800
    clip.fadeShape = j % 2 === 0 ? 'power' : 'smooth'
    if (j % 6 === 0)
      clip.automation = [
        {
          param: 'gainDb',
          points: [
            { frame: 0, value: -11, curve: -0.67 },
            { frame: clipSize, value: 0, curve: 0 },
          ],
        },
      ]
    t.clips.push(clip)
  }
  song.tracks.push(t)
}
song.vcas = [
  {
    id: 'group',
    name: 'Faders',
    members: song.tracks.slice(0, 16).map((t) => t.id),
    gainDb: -2,
    automation: controls(10, -2),
  },
]
song.master.automation = controls(8, -2)
song.tracks.push(...buses, total)
song.markers = [
  { id: 'span', frame: range.start, end: range.end, name: 'Original' },
  {
    id: 'inside',
    frame: range.start + 1234,
    end: range.end - 512,
    name: 'Local',
    trackIds: song.tracks.slice(0, 8).map((t) => t.id),
  },
]

function render(s: Song, from: number) {
  const renderer = new Renderer(s, sources, RATE)
  // No effects in this fixture. Levels and positioning are stateless.
  renderer.seekOutputSample(from)
  const left = new Float32Array(range.end - range.start),
    right = new Float32Array(left.length)
  renderer.render(left, right)
  return [left, right]
}
const p = { ...newProject(song), assets }
validateProject(p)
const expected = render(song, range.start)
a.ok(expected[0].some((v) => Math.abs(v) > 0.00001))
const originalHash = JSON.stringify(song)
for (const duplicate of [false, true]) {
  const begin = performance.now()
  let added: string[] = []
  const next = update(song, (d) => {
    added = placeSection(
      d,
      range,
      at,
      {
        duplicate,
        linked: duplicate,
        automation: true,
        markers: true,
        tempo: true,
        signatures: true,
        picture: true,
      },
      assets,
    )
  })
  const editMs = performance.now() - begin
  const changed = commit(p, next, 'Arrange section')
  validateProject(changed)
  a.equal(JSON.stringify(song), originalHash)
  const output = render(next, at)
  let worst = 0,
    atWorst = 0,
    squares = 0
  for (let ch = 0; ch < 2; ch++)
    for (let i = 0; i < output[ch].length; i++) {
      const d = Math.abs(output[ch][i] - expected[ch][i])
      if (d > worst) {
        worst = d
        atWorst = i
      }
      squares += d * d
    }
  if (!duplicate) a.ok(render(next, range.start).every((plane) => plane.every((v) => v === 0)))
  a.equal(next.markers.length, duplicate ? 4 : 2)
  a.equal(next.markers.at(-1)?.frame, at + 1234)
  const before = new TempoMap(song.tempo),
    after = new TempoMap(next.tempo)
  let bpmError = 0
  for (let i = 0; i < range.end - range.start; i++) {
    const bpmA = before.bpmAt(before.frameToTick(range.start + i))
    const bpmB = after.bpmAt(after.frameToTick(at + i))
    bpmError = Math.max(bpmError, Math.abs(bpmB - bpmA))
  }
  const archive = await packProject(changed, new Map([[key, wave]]), true)
  const restored = await unpackProject(archive)
  a.ok(
    isDeepStrictEqual(restored.project, JSON.parse(JSON.stringify(changed))),
    'History changed during restore',
  )
  const result = {
    duplicate,
    tracks: song.tracks.length,
    sourceClips: n * parts,
    automationPoints: (n + 2) * 513,
    movedOrCopied: added.length,
    frames: range.end - range.start,
    editMs,
    archiveBytes: archive.size,
    maxError: worst,
    worstOffset: atWorst,
    rms: Math.sqrt(squares / (output[0].length * 2)),
    bpmError,
  }
  console.log(JSON.stringify(result))
  a.ok(worst < 2e-7, 'Unexpected sample change at frame ' + atWorst)
  a.ok(bpmError < 1e-7, 'Tempo discrepancy of ' + bpmError + ' BPM')
}
