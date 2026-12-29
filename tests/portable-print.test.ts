import { strict as assert } from 'node:assert'
import test from 'node:test'
import { audioClip, commit, head, newTrack } from '../src/domain'
import { decodeFile } from '../src/media/decode'
import { inspectPcm } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { renderFile } from '../src/media/render'
import { pack, unpack, currentOnly } from '../src/storage/archive'
import { hashBlob } from '../src/storage/hash'
import { validateProject } from '../src/storage/validate'
import { assemble, estimate, recover, sourceCopy } from '../src/portable-print/package'
import { renderPrints } from '../src/portable-print/render'
import { listenPlan, mutedCopies } from '../src/portable-print/review'
import { overview, processingReport } from '../src/portable-print/summary'
import { sizeFor, type Bundle } from '../src/portable-print/types'
import { processorIssues, resolveProcessor } from '../src/processors'
import { fixture } from './portable-print-fixture'

const options = { format: 'wav', bits: 32, channels: 2, tail: true, embedMarkers: false } as const
async function playback(bundle: Bundle) {
  const song = bundle.rendered.song
  return renderFile(
    song,
    Object.fromEntries(
      await Promise.all(
        bundle.rendered.portablePrint.outputs.map(async (o) => [
          o.assetId,
          (await decodeFile(bundle.blobs.get(o.assetId)!, 'Printed.wav')).pcm,
        ]),
      ),
    ),
    options,
  )
}
test('single-pass archive matches each independent master/strip render including lookahead, sidechain, shared sends, releases and a paged source', async () => {
  const input = await fixture()
  const { room, request, song, project, blobs, sources } = input
  const paged = await streamSource(room.asset.id, room.blob, await inspectPcm(room.blob))
  const rendered = await renderPrints({ ...request, sources: { ...sources, [room.asset.id]: paged } })
  assert.ok(rendered.peakCache > 0)
  assert.ok(rendered.latency >= 336)
  assert.ok(rendered.frames > rendered.body)
  assert.ok(rendered.outputs.some((o) => o.delay > 0))
  assert.equal(rendered.outputs.length, 6)
  assert.equal(rendered.frames, estimate(project, sources, new Set(request.picks)).frames)
  for (const print of rendered.outputs) {
    const result = await renderFile(song, sources, { ...options, tap: print.source })
    assert.equal(await hashBlob(print.blob), print.assetId)
    assert.equal(print.assetId, await hashBlob(result.blob))
    assert.equal(result.report.frames, rendered.frames)
    assert.ok(print.peak > 0)
  }
  const prepared = assemble(project, blobs, rendered)
  const archive = await pack(prepared.project, prepared.blobs, true)
  const restored = await unpack(archive)
  const pair = recover(restored.project, restored.blobs).bundle!
  assert.ok(pair)
  assert.notEqual(pair.project.id, project.id)
  assert.deepEqual(pair.source.song, song)
  assert.equal(pair.rendered.song.master.effects.length, 0)
  assert.deepEqual(
    pair.rendered.song.tracks.map((t) => t.muted),
    [false, true, true, true, true, true],
  )
  assert.ok(pair.rendered.song.tracks.every((t) => !t.effects.length && !t.sends.length && t.gainDb === 0))
  assert.ok(restored.blobs.has(input.hidden.asset.id))
  assert.equal(restored.blobs.has(input.old.asset.id), false)
  assert.equal(await hashBlob((await playback(pair)).blob), rendered.outputs[0].assetId)
  assert.equal(project.revisions.length, 1)
  assert.equal(blobs.size, 4)
  assert.match(processingReport(pair, overview(song)), /Key from Detector/)
})

test('when devices are unavailable on receipt the full master stays identical, restoration never overwrites the recipient mix', async () => {
  const input = await fixture()
  const rendered = await renderPrints(input.request)
  const made = assemble(input.project, input.blobs, rendered)
  const receiver = structuredClone(made.project)
  const setup = receiver.revisions[0].song
  setup.tracks[4].instrument!.stateVersion = 85
  Object.assign(setup.tracks[0].effects[1], { type: 'foreign-device', opaque: { keep: true } })
  validateProject(receiver)
  const later = structuredClone(head(receiver).song)
  later.tracks[0].gainDb = -7
  later.tracks.push(newTrack('audio', 'Recipient changes'))
  const edited = commit(receiver, later, 'Review')
  const before = structuredClone(edited)
  const pair = recover(edited, made.blobs).bundle!
  assert.equal(overview(pair.source.song).affected, 2)
  assert.equal(processorIssues(pair.rendered.song).length, 0)
  assert.equal(await hashBlob((await playback(pair)).blob), rendered.outputs[0].assetId)
  const clean = sourceCopy(pair)
  assert.notEqual(clean.id, edited.id)
  assert.deepEqual(head(clean).song, setup)
  assert.equal(clean.revisions.length, 1)
  assert.equal(recover(clean, made.blobs).bundle, undefined)
  const dry = mutedCopies(edited, later, pair, new Set([input.voice.id]), true)
  assert.equal(dry.channels.length, 4)
  assert.ok(dry.channels.every((c) => c.track.muted && !c.track.solo && c.source.id !== c.track.id))
  const copy = dry.channels.find((c) => c.source.id === input.voice.id)!.track
  assert.ok(copy.effects.every((e) => !e.enabled))
  assert.equal(copy.clips.length, 1)
  assert.notEqual(copy.clips[0].id, input.voice.clips[0].id)
  assert.deepEqual(copy.playlists?.[0].clips[0].muted, true)
  assert.equal(copy.output, dry.channels.find((c) => c.source.id === input.bus.id)!.track.id)
  assert.equal(copy.effects[1].sidechain, dry.channels.find((c) => c.source.id === input.key.id)!.track.id)
  const swap = processorIssues(dry.song).find((i) => i.type === 'foreign-device')!
  resolveProcessor(dry.song, swap, 'eq')
  assert.equal(copy.effects[1].type, 'eq')
  assert.equal(copy.effects[1].enabled, false)
  assert.deepEqual(edited, before)
  const all = mutedCopies(edited, later, pair, new Set(input.request.picks), false)
  assert.equal(all.channels.length, 5)
  assert.deepEqual(all.song.tracks.slice(0, later.tracks.length), later.tracks)
  assert.deepEqual(
    all.channels[0].track.effects,
    setup.tracks[0].effects.map((e) => (e.sidechain ? { ...e, sidechain: all.channels[1].track.id } : e)),
  )
  assert.equal(recover(currentOnly(edited), made.blobs).bundle, undefined)
  assert.match(recover(currentOnly(receiver), made.blobs).error!, /missing/i)
})

test('sender unavailable-device consent, exact timing metadata, neutral audition, malformed state and cancellation', async () => {
  const input = await fixture(1, true)
  const rendered = await renderPrints(input.request)
  assert.equal(overview(input.song).affected, 2)
  assert.equal(rendered.outputs.at(-1)?.peak, 0)
  assert.throws(() => assemble(input.project, input.blobs, rendered), /Review unavailable/)
  const pair = assemble(input.project, input.blobs, rendered, true)
  assert.ok(pair.rendered.portablePrint.acknowledged)
  const test = listenPlan(pair, 1, 'selection', 0, { start: 333, end: 2222 })
  for (const song of [test.a, test.b]) {
    assert.equal(song.tracks.length, 1)
    assert.equal(song.tracks[0].muted, false)
    assert.equal(song.tracks[0].effects.length, 0)
    assert.ok(song.master.gainDb <= -6)
  }
  assert.deepEqual(test.range, { start: 333, end: 2222 })
  assert.throws(() => listenPlan(pair, 1, 'cursor', rendered.frames + 1), /inside/)
  assert.throws(() => sizeFor(1e10, 2), /1.5 GiB/)
  assert.throws(() => sizeFor(500, 130), /128/)
  const corrupted = structuredClone(pair.project)
  Object.assign(head(corrupted), { portablePrint: { ...pair.rendered.portablePrint, outputs: [null] } })
  assert.match(recover(corrupted, pair.blobs).error!, /does not match/)
  const doubled = structuredClone(pair.project)
  head(doubled).song.tracks[1].muted = false
  assert.match(recover(doubled, pair.blobs).error!, /does not match/)
  head(doubled).song.tracks[1].muted = true
  head(doubled).song.master.effects = input.song.master.effects
  assert.match(recover(doubled, pair.blobs).error!, /does not match/)
  const missing = { ...input.sources }
  delete missing[input.room.asset.id]
  await assert.rejects(() => renderPrints({ ...input.request, sources: missing }), /Missing source/)
  const c = new AbortController()
  await assert.rejects(() => renderPrints(input.request, { signal: c.signal, progress: () => c.abort() }), {
    name: 'AbortError',
  })
  assert.equal(input.project.revisions.length, 1)
})

test('a frozen instrument keeps its original state and inactive media, and muted editing thaws only its copy', async () => {
  const f = await fixture(1)
  // Simulate a previously printed unavailable instrument. Its rendered
  // audio is ordinary PCM. Nothing reads the frozen voice on playback.
  f.inst.instrument!.stateVersion = 98
  f.inst.frozen = {
    kind: 'instrument',
    instrument: f.inst.instrument,
    clips: f.inst.clips,
    effects: [],
    automation: [],
  }
  f.inst.kind = 'audio'
  f.inst.locked = true
  f.inst.clips = [audioClip(f.hidden.asset)]
  delete f.inst.instrument
  const original = structuredClone(f.song)
  assert.equal(overview(f.song).issues, 1)
  assert.equal(overview(f.song).affected, 0)
  const result = await renderPrints({ ...f.request, picks: [f.inst.id] })
  assert.equal(result.outputs.length, 2)
  assert.ok(result.outputs[1].peak > 0)
  const pair = assemble(f.project, f.blobs, result)
  assert.equal(pair.rendered.song.markers.length, 1)
  assert.equal(pair.source.song.markers.length, 2)
  assert.equal(pair.source.song.tracks[4].frozen?.instrument?.stateVersion, 98)
  assert.equal(pair.source.song.tracks[4].kind, 'audio')
  const edits = mutedCopies(pair.project, pair.rendered.song, pair, new Set([f.inst.id]), false)
  const channel = edits.channels[0].track
  assert.equal(channel.kind, 'instrument')
  assert.equal(channel.frozen, undefined)
  assert.equal(channel.instrument?.stateVersion, 98)
  assert.equal(channel.locked, false)
  assert.equal(channel.muted, true)
  assert.equal(channel.clips[0].kind, 'midi')
  assert.deepEqual(f.song, original)
  assert.deepEqual(head(sourceCopy(pair)).song, original)
  assert.equal(overview(edits.song).issues, 1)
})

test('over-range float prints remain unclipped, safe mode is explicit and duplicated files are shared', async () => {
  const f = await fixture(0.4)
  f.song.tracks = [f.key]
  f.key.hidden = false
  f.key.output = 'master'
  f.key.sends = []
  f.key.gainDb = 21
  f.song.master.gainDb = 0
  f.song.master.effects = f.song.master.effects.map((e) => ({ ...e, enabled: false, safeBypass: true }))
  assert.equal(overview(f.song).safe, true)
  const result = await renderPrints({ ...f.request, picks: [f.key.id] })
  assert.equal(result.outputs[0].assetId, result.outputs[1].assetId)
  assert.ok(result.outputs[0].peak > 1)
  assert.ok(result.outputs[0].over > 0)
  assert.throws(() => assemble(f.project, f.blobs, result), /Review unavailable/)
  f.song.markers = f.song.markers.slice(0, 1)
  const pair = assemble(f.project, f.blobs, result, true)
  assert.equal(pair.blobs.size, 2)
  const plan = listenPlan(pair, 1, 'signal', 0)
  assert.equal(plan.ids.length, 1)
  assert.ok(plan.level < -6)
  assert.equal(await hashBlob((await playback(pair)).blob), result.outputs[0].assetId)
})
