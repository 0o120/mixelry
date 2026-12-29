import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { audioClip, head, newProject, newTrack, sliceClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { recordingWave } from '../src/media/pcm'
import { RATE, type AudioClip, type PCM } from '../src/model'
import { complete, planTransfer } from '../src/transfer/plan'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import { addBacking, audition, loadPrint, sourceRange, type Prepared } from '../src/vocal/backing/project'
import { singer, follower, validateBacking } from '../src/vocal/backing/state'
import { audio, synthetic, leadMs, takeMs } from './vocal-backing-probes'

async function media(pcm: PCM, name: string) {
  const blob = recordingWave(pcm)
  const id = createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
  return {
    blob,
    pcm,
    asset: {
      id,
      frames: pcm.channels[0].length,
      channels: pcm.channels.length,
      name,
      rate: pcm.rate,
      codec: 'WAV float',
      size: blob.size,
    },
  }
}
async function sources() {
  const a = await media(audio(synthetic(leadMs).samples), 'Source.wav')
  const b = await media(audio(synthetic(takeMs, 1).samples), 'Take.wav')
  const c = await media(audio(a.pcm.channels[0].map((v) => v * 0.4)), 'Generated.wav')
  const d = await media(audio(a.pcm.channels[0].map((v) => v * -0.5)), 'Unrelated.wav')
  const all = [a, b, c, d]
  const assets = Object.fromEntries(all.map((f) => [f.asset.id, f.asset]))
  const blobs = new Map(all.map((f) => [f.asset.id, f.blob]))
  const s = songTemplate()
  const map = new TempoMap(s.tempo)
  const lead = newTrack('audio', 'Lead'),
    take = newTrack('audio', 'Take')
  const first = audioClip(a.asset, 4580),
    second = audioClip(b.asset, 17520)
  lead.clips = [first]
  take.clips = [second]
  s.tracks = [lead, take]
  const set: Prepared = {
    recipes: [
      {
        lead: sourceRange(first, assets, map),
        take: sourceRange(second, assets, map),
        cues: [],
        voice: {
          ...follower(),
          anchors: [
            { lead: 2000, take: 2211 },
            { lead: 40000, take: 41313 },
          ],
        },
      },
    ],
    results: [{ pcm: c.pcm, start: 4600, peak: 0.15, rmsDb: -20, points: [], voiced: 0 }],
  }
  return { s, first, second, set, assets, a, b, c, d, blobs }
}

test('An aligned print alone carries both original sources to the current-only archive and cross-project transfer', async () => {
  const { s, second, set, assets, a, b, c, d, blobs } = await sources()
  const lead = structuredClone(s.tracks[0])
  const tracks = addBacking(s, set, [c.asset], second.id)
  assert.equal(second.muted, true)
  assert.deepEqual(lead, s.tracks[0])
  const pair = audition(set)
  assert.equal(pair.a.tracks.length, 2)
  assert.equal(pair.b.tracks.length, 2)
  const solo = audition(set, true)
  assert.equal(solo.a.tracks.length, 1)
  assert.equal(solo.b.tracks.length, 1)
  assert.equal(Object.keys(solo.extra).length, 1)
  s.tracks = s.tracks.slice(2)
  const original = { ...newProject(s), assets }
  validateProject(original)
  const packed = await packProject(original, blobs, false)
  const opened = await unpackProject(packed)
  assert.deepEqual([...opened.blobs.keys()].sort(), [a.asset.id, b.asset.id, c.asset.id].sort())
  assert.equal(opened.blobs.has(d.asset.id), false)
  const src = head(opened.project).song
  const mapped = planTransfer(songTemplate(), {}, src, opened.project.assets, {
    parts: complete,
    picks: new Map([[tracks.trackId, '']]),
    placement: { basis: 'seconds', offset: RATE * 3 },
    contributors: true,
  })
  assert.deepEqual(mapped.media.map((a) => a.id).sort(), [a.asset.id, b.asset.id, c.asset.id].sort())
  const clip = mapped.song.tracks[0].clips[0] as AudioClip
  const replay = loadPrint(clip, assets)
  assert.equal(replay.lead.start, 4580 + RATE * 3)
  assert.equal(replay.take?.start, 17520 + RATE * 3)
  assert.equal(replay.take?.assetId, b.asset.id)
  assert.deepEqual(replay.voice, set.recipes[0].voice)
  const trim = sliceClip(
    clip,
    { start: clip.start + 240, end: clip.start + clip.length },
    new TempoMap(s.tempo),
    assets,
  ) as AudioClip
  for (const stale of [
    trim,
    { ...clip, speed: 1.01 },
    { ...clip, reverse: true },
    { ...clip, assetId: d.asset.id },
    { ...clip, offset: 15 },
  ]) {
    assert.throws(() => loadPrint(stale, assets), /edited/)
  }
})

test('Malformed source maps, unsupported settings, unresolved assets and unordered or duplicated pins fail validation', async () => {
  const { s, set, assets, c } = await sources()
  addBacking(s, set, [c.asset])
  const clip = s.tracks[2].clips[0] as AudioClip
  const print = clip.backing!
  assert.equal(print.voice.kind, 'align')
  const damages = [
    { version: 2 },
    { lead: { ...print.lead, offset: -1 } },
    { lead: { ...print.lead, channelRight: 0 } },
    { lead: { ...print.lead, assetId: '7'.repeat(64) } },
    { take: undefined },
    {
      voice: {
        ...print.voice,
        anchors: [
          { lead: 0, take: 0 },
          { lead: 1, take: 0 },
        ],
      },
    },
    { voice: { ...print.voice, strength: NaN } },
    { voice: { ...print.voice, delayMs: -125 } },
    { voice: { ...singer('harmony'), scale: 'Unknown' }, take: undefined },
    {
      voice: {
        ...singer('double'),
        overrides: [
          { start: 0, target: 63 },
          { start: 0, target: null },
        ],
      },
      take: undefined,
    },
  ]
  for (const damage of damages)
    assert.throws(() => validateBacking({ ...print, ...damage } as typeof print, assets))
  const snapshot = structuredClone(s)
  assert.throws(() => addBacking(s, set, [{ ...c.asset, frames: 55 }]), /timing/)
  assert.deepEqual(s, snapshot)
})

test('Float sources, manual note edits and an offset warp survive cropping and portable serialization', async () => {
  const { s, first, set, assets, a, c, blobs } = await sources()
  first.reverse = true
  first.warp = [
    { frame: 0, source: 0 },
    { frame: 90000, source: 88001 },
    { frame: first.length, source: first.length },
  ]
  const cropped = sourceRange(first, assets, new TempoMap(s.tempo), {
    start: first.start + 13200,
    end: first.start + 179990,
  })
  const voice = singer('harmony')
  voice.overrides = [
    { start: 2900, target: 65 },
    { start: 54540, target: null },
  ]
  set.recipes = [{ lead: cropped, voice, cues: [] }]
  set.results[0].start = cropped.start
  addBacking(s, set, [c.asset])
  const p = { ...newProject(s), assets }
  const result = await unpackProject(await packProject(p, blobs, true))
  const render = head(result.project).song.tracks[2].clips[0] as AudioClip
  const original = loadPrint(render, result.project.assets)
  assert.equal(original.lead.assetId, a.asset.id)
  assert.equal(original.lead.reverse, true)
  assert.equal(original.lead.offset, cropped.offset)
  assert.deepEqual(original.lead.warp, cropped.warp)
  assert.deepEqual(original.voice, voice)
})
