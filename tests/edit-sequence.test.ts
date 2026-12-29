import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioClip, newTrack, midiClip, songTemplate, update } from '../src/domain'
import {
  applySequence,
  freshSequence,
  validSequence,
  sequenceScope,
  type Sequence,
} from '../src/edit-sequence'
import { bindingIssue } from '../src/shortcuts'
import { visibleClip } from '../src/folders'
function scenario() {
  const song = songTemplate('Multi')
  const asset = {
    id: 'base',
    rate: 48000,
    channels: 2,
    frames: 25000,
    size: 200000,
    codec: 'float',
    name: 'Clip',
  }
  const assets = { base: asset }
  const a = newTrack('audio', 'Near'),
    b = newTrack('audio', 'Far')
  const left = audioClip(asset),
    right = audioClip(asset, 5000)
  a.clips = [left]
  b.clips = [right]
  song.tracks = [a, b]
  const context = { selected: [left.id, right.id], trackId: a.id, range: { start: 125, end: 22500 } }
  return { song, a, b, left, right, assets, context, seq: freshSequence() }
}
test('two selected tracks receive only the intersecting edits, with independent original source offsets', () => {
  const { song, assets, context, seq } = scenario()
  const result = update(song, (s) => {
    const selection = applySequence(s, assets, seq, context)
    assert.equal(selection.length, 2)
  })
  const state = result.tracks.map((t) =>
    t.clips.map((c) => [c.start, c.length, c.gainDb, c.fadeIn, c.fadeOut, c.kind === 'audio' && c.offset]),
  )
  assert.deepEqual(state, [
    [
      [0, 125, 0, 0, 0, 0],
      [125, 22375, -3, 240, 240, 125],
      [22500, 2500, 0, 0, 0, 22500],
    ],
    [
      [5000, 17500, -3, 240, 240, 0],
      [22500, 7500, 0, 0, 0, 17500],
    ],
  ])
  assert.equal(song.tracks[0].clips.length, 1)
})
test('locked, hidden, unselected linked and invalid targets never commit the beginning of a sequence', () => {
  const { song, b, left, right, assets, seq, context } = scenario()
  b.locked = true
  assert.throws(() => update(song, (s) => applySequence(s, assets, seq, context)), /unlock/)
  b.locked = false
  b.hidden = true
  assert.throws(() => sequenceScope(song, seq, context), /Show/)
  b.hidden = false
  right.gainDb = 47
  seq.steps = [{ op: 'gain', value: 2 }]
  assert.throws(() => update(song, (s) => applySequence(s, assets, seq, context)), /gain range/)
  assert.equal(left.gainDb, 0)
  assert.equal(song.tracks[0].clips.length, 1)
  left.group = right.group = 'linked'
  seq.scope = 'clips'
  context.selected = [left.id]
  assert.throws(() => update(song, (s) => applySequence(s, assets, seq, context)), /linked copy/)
  seq.steps.unshift({ op: 'unlink' })
  const result = update(song, (s) => applySequence(s, assets, seq, context))
  assert.equal(result.tracks[0].clips[0].group, undefined)
  assert.equal(result.tracks[1].clips[0].gainDb, 47)
})
test('grouped split on a loop take retains a complete pass, hidden takes and the scope stay intact', () => {
  const { song, a, assets, seq, left, context } = scenario()
  left.take = { group: 'performance', rating: 5, index: 1 }
  a.clips.push({ ...left, muted: true, id: 'hidden', take: { ...left.take, index: 2 } })
  seq.scope = 'track'
  const next = update(song, (s) => applySequence(s, assets, seq, context))
  const targets = next.tracks[0].clips
  assert.equal(targets.filter(visibleClip).length, 3)
  const passes = targets.filter((c) => c.kind === 'audio' && c.take?.index)
  assert.equal(passes.length, 2)
  assert.ok(passes.every((c) => c.muted && c.length === 25000 && c.gainDb === 0))
  assert.equal(next.tracks[1], song.tracks[1])
})
test('sequence allowlist, short-clip safety, repeated commands and reserved keys', () => {
  const { song, a, left, assets, seq, context } = scenario()
  seq.scope = 'track'
  context.range = { start: 2, end: 5 }
  const tiny = update(song, (s) => applySequence(s, assets, seq, context))
  assert.equal(tiny.tracks[0].clips[1].fadeIn, 1)
  for (const op of ['export', 'eval', '__proto__', 'constructor', 'fetch']) {
    assert.equal(validSequence({ ...seq, steps: [{ op }] } as Sequence), false)
  }
  assert.equal(validSequence({ ...seq, steps: [{ op: 'gain', value: NaN }] }), false)
  assert.equal(validSequence({ ...seq, steps: Array(17).fill({ op: 'reverse' }) }), false)
  assert.match(bindingIssue([], 'sequence-1', 'Space'), /reserved/)
  assert.match(
    bindingIssue([{ id: 'undo', shortcut: 'Ctrl+Z', title: 'Undo' }], 'sequence-1', 'Ctrl+Z'),
    /Undo/,
  )
  assert.equal(bindingIssue([], 'sequence-1', 'F8'), '')
  seq.steps = [{ op: 'nudge', value: -5 }]
  assert.throws(() => update(song, (s) => applySequence(s, assets, seq, context)), /boundary/)
  a.clips.push(midiClip(song, left.start, 'Part'))
  assert.throws(() => sequenceScope(song, seq, context), /audio without/)
})
