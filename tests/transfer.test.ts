import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioClip, fx, newTrack, newProject, songTemplate, midiClip, sliceClip } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { validateProject } from '../src/storage/validate'
import { complete, clipsOnly, planTransfer, type Request } from '../src/transfer/plan'
import type { Asset, Song } from '../src/model'

const asset: Asset = {
  id: 'd'.repeat(64),
  size: 480000,
  rate: 48000,
  frames: 60000,
  channels: 2,
  name: 'Lead',
  codec: 'float',
}
const assets = { [asset.id]: asset }
const request = (...keys: string[]): Request => ({
  parts: complete,
  placement: { offset: 0, basis: 'seconds' },
  picks: new Map(keys.map((k) => [k, ''])),
  contributors: true,
})
function session() {
  const s = songTemplate('Source')
  const [a, b, other] = [newTrack('audio', 'Lead'), newTrack('audio', 'Doubles'), newTrack('audio', 'Other')]
  for (const t of [a, b, other]) t.clips = [audioClip(asset)]
  const bus = newTrack('bus', 'Group'),
    room = newTrack('return', 'Room')
  for (const t of [a, b]) {
    t.output = bus.id
    t.sends = [{ to: room.id, db: -9, pre: false }]
    t.automation = [{ param: 'send:' + room.id + ':db', points: [{ frame: 1400, value: -12, curve: 0.4 }] }]
    t.macros = [
      { id: 'm', name: 'Room', value: 0.5, targets: [{ param: 'send:' + room.id + ':db', amount: 1 }] },
    ]
  }
  other.sends = [{ to: room.id, db: -8, pre: true }]
  bus.effects = [{ ...fx('compressor'), sidechain: b.id }]
  s.tracks = [a, b, other, bus, room]
  s.vcas = [{ id: 'group', name: 'Lead faders', gainDb: -6, members: [a.id, b.id, other.id], automation: [] }]
  const dest = songTemplate('Destination')
  dest.tracks = [newTrack('audio', 'Lead')]
  return { s, a, b, other, bus, room, dest }
}
function validate(song: Song) {
  const p = newProject(song)
  p.assets = assets
  validateProject(p)
}
test('send, bus, sidechain, VCA, macro, automation and identical media survive one mapping each', () => {
  const { s, a, bus, room, dest } = session()
  const snapshot = structuredClone(s)
  const plan = planTransfer(dest, assets, s, assets, request(a.id))
  const [local, vocal, doubled, mix, aux] = plan.song.tracks
  assert.equal(plan.song.tracks.length, 5)
  assert.equal(local, dest.tracks[0])
  assert.equal(vocal.name, 'Lead (2)')
  assert.notEqual(vocal.id, a.id)
  assert.notEqual(aux.id, room.id)
  assert.notEqual(mix.id, bus.id)
  assert.equal(mix.effects[0].sidechain, doubled.id)
  assert.equal(vocal.output, mix.id)
  assert.equal(vocal.sends[0].to, aux.id)
  assert.equal(doubled.automation[0].param, 'send:' + aux.id + ':db')
  assert.equal(vocal.macros![0].targets[0].param, 'send:' + aux.id + ':db')
  assert.deepEqual(plan.song.vcas![0].members, [vocal.id, doubled.id])
  assert.equal(plan.media.length, 0)
  assert.equal(plan.reused.length, 1)
  assert.deepEqual(s, snapshot)
  validate(plan.song)
  const all = planTransfer(dest, {}, s, assets, request(room.id))
  assert.equal(all.channels.length, 5)
  assert.equal(all.media.length, 1)
})
test('replacement keeps local automation, current and inactive playlists and previous audio, with locked and duplicate destinations rejected', () => {
  const { s, a, b, dest } = session()
  const current = dest.tracks[0]
  const before = audioClip(asset)
  current.clips = [before]
  current.playlists = [{ id: 'hidden', name: 'Dry', clips: [audioClip(asset)] }]
  current.effects = [fx('delay')]
  current.automation = [{ param: 'gainDb', points: [{ frame: 0, value: 1, curve: 0 }] }]
  const r = request(a.id)
  r.picks.set(a.id, current.id)
  r.parts = clipsOnly
  const result = planTransfer(dest, assets, s, assets, r)
  assert.equal(result.channels.length, 1)
  const next = result.song.tracks[0]
  assert.equal(next.playlists!.length, 2)
  assert.deepEqual(next.playlists![1].clips[0], before)
  assert.deepEqual(next.automation, current.automation)
  assert.deepEqual(next.effects, current.effects)
  assert.notEqual(next.clips[0].id, a.clips[0].id)
  validate(result.song)
  current.locked = true
  assert.throws(() => planTransfer(dest, assets, s, assets, r), /Unlock/)
  current.locked = false
  r.picks.set(b.id, current.id)
  assert.throws(() => planTransfer(dest, assets, s, assets, r), /same destination/)
})
test('timing and identity across ramps for MIDI, hidden handles, variations, notation overrides and groove chains', () => {
  const s = songTemplate('Source'),
    dest = songTemplate()
  s.tempo = [
    { tick: 0, bpm: 92, ramp: true },
    { tick: 2700, bpm: 148 },
  ]
  dest.tempo = [
    { tick: 0, bpm: 117, ramp: true },
    { tick: 3456, bpm: 62 },
  ]
  const a = newTrack('instrument', 'Notes')
  const srcMap = new TempoMap(s.tempo),
    targetMap = new TempoMap(dest.tempo)
  const c = midiClip(s, 0, 'Input', 2)
  c.notes = [
    { id: 'p', tick: 10, duration: 1100, pitch: 63, velocity: 76, harmonyPitch: 'fixed' },
    { id: 'q', tick: 4800, duration: 40, pitch: 64, velocity: 112 },
  ]
  c.controllers = [
    { tick: 0, channel: 0, cc: 64, value: 127 },
    { tick: 708, channel: 0, cc: 64, value: 0 },
  ]
  c.variations = [{ name: 'Different', notes: [{ ...c.notes[0], id: 'variant' }], controllers: [] }]
  const piece = sliceClip(
    c,
    { start: srcMap.tickToFrame(256), end: srcMap.tickToFrame(3000) },
    srcMap,
    {},
    false,
    true,
  )
  assert.ok(piece.kind === 'midi')
  piece.harmony = { mode: 'bass' }
  s.chords = [{ id: 'c', root: 2, inversion: 0, quality: 'minor', tick: 999 }]
  s.grooves = [
    {
      id: 'g',
      name: 'Accent',
      depth: 0.4,
      source: 'midi',
      stepTicks: 240,
      slots: [{ ticks: 1, velocity: 94, hits: 2 }],
    },
  ]
  piece.noteChain = { seed: 8, steps: [{ type: 'groove', templateId: 'g', timing: 0.5, velocity: 0.2 }] }
  a.clips.push(piece)
  s.tracks = [a]
  validate(s)
  for (const basis of ['beats', 'seconds'] as const) {
    const r = request(a.id)
    r.chords = true
    r.placement = { offset: 317, basis }
    const plan = planTransfer(dest, {}, s, {}, r)
    validate(plan.song)
    const next = plan.song.tracks[0].clips[0]
    assert.ok(next.kind === 'midi')
    if (basis === 'beats') {
      assert.equal(next.startTick, piece.startTick + targetMap.frameToTick(317))
      assert.deepEqual(next.notes, piece.notes)
      assert.deepEqual(next.controllers, piece.controllers)
    } else {
      assert.equal(next.start, 317 + piece.start)
      assert.equal(next.length, piece.length)
      const expected: number = srcMap.exactFrame(piece.startTick + piece.notes[0].duration) + 317
      const end = targetMap.exactFrame(next.startTick + next.notes[0].duration)
      assert.ok(Math.abs(end - expected) < 1e-6)
      const hidden = next.midiWindow!.active!.notes![0].note
      const actual = targetMap.exactFrame(next.startTick - next.midiWindow!.before + hidden.tick)
      assert.ok(Math.abs(actual - srcMap.exactFrame(4800) - 317) < 1e-6)
      assert.ok(
        Math.abs(targetMap.exactFrame(plan.song.chords![0].tick) - srcMap.exactFrame(999) - 317) < 1e-6,
      )
    }
    assert.notEqual(plan.song.chords![0].id, 'c')
    assert.notEqual(plan.song.grooves![0].id, 'g')
    assert.equal(next.noteChain!.steps[0].type, 'groove')
    assert.equal(next.noteChain!.steps[0].templateId, plan.song.grooves![0].id)
  }
})
test('copying takes preserves a common group across imported mics, independent of the source', () => {
  const { s, a, b, dest } = session()
  for (const t of [a, b]) {
    const c = t.clips[0]
    if (c.kind !== 'audio') throw Error('fixture')
    c.take = { group: 'performance', index: 1, rating: 4 }
    t.clips.push({ ...c, id: t.id + 'b', muted: true, take: { group: 'performance', index: 2, rating: 1 } })
  }
  const result = planTransfer(dest, {}, s, assets, request(a.id, b.id))
  const clips = result.song.tracks.slice(1, 3).flatMap((t) => t.clips)
  const ids = clips.map((c) => (c.kind === 'audio' ? c.take!.group : ''))
  assert.equal(new Set(ids).size, 1)
  assert.notEqual(ids[0], 'performance')
  validate(result.song)
})
test('transfer detects incompatible send automation and mismatched media before applying', () => {
  const { s, a, dest } = session()
  const r = request(a.id)
  r.parts = { ...clipsOnly, automation: true }
  assert.throws(() => planTransfer(dest, {}, s, assets, r), /required track|send/)
  assert.throws(
    () => planTransfer(dest, { [asset.id]: { ...asset, frames: 45 } }, s, assets, request(a.id)),
    /media metadata/,
  )
})
