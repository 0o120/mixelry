import { test } from 'node:test'
import { strict as a } from 'node:assert'
import {
  choiceId,
  inputLevel,
  inputLabel,
  inputBank,
  inputOptions,
  inputRoute,
  minimumInputs,
  outputChannels,
} from '../src/inputs'
import { audioClip, newTrack, songTemplate } from '../src/domain'
import { placeTake } from '../src/takes'
import type { Asset } from '../src/model'

const source: Asset = {
  name: 'six discrete channels.wav',
  id: 'f'.repeat(64),
  codec: 'wav',
  channels: 6,
  frames: 92003,
  rate: 48000,
  size: 92003 * 24 + 80,
}
const assets = { [source.id]: source }
test('input banks cover odd and even delivered channel counts once and never require a missing channel', () => {
  for (let count = 1; count <= 8; count++)
    for (const mode of ['mono', 'stereo'] as const) {
      const bank = inputBank(count, mode)
      const options = inputOptions(count)
      a.equal(new Set(options.map((o) => choiceId(o.choice))).size, options.length)
      a.deepEqual(
        bank.flatMap((c) => outputChannels(c, count)),
        Array.from({ length: count }, (_, i) => i),
      )
      const ids = new Set(options.map((o) => choiceId(o.choice)))
      if (count > 1) for (const c of bank) a.ok(ids.has(choiceId(c)))
      const need = minimumInputs(bank.map((v, i) => inputRoute(String(i), v)))
      a.equal(need, mode === 'stereo' && count === 2 ? undefined : count)
    }
  a.equal(minimumInputs([inputRoute('auto', undefined)]), undefined)
  a.equal(minimumInputs([inputRoute('ordered', [5, 2]), inputRoute('mono', 3)]), 6)
  a.equal(minimumInputs([inputRoute('pair', [1, 4])]), 5)
})

test('six-channel loop capture keeps reordered stereo and mono sources phase-aligned with signed placement', () => {
  const song = songTemplate()
  const a1 = newTrack('audio', 'Front'),
    a2 = newTrack('audio', 'Side'),
    a3 = newTrack('audio', 'Room')
  song.tracks.push(a1, a2, a3)
  const routes = [inputRoute(a1.id, undefined), inputRoute(a2.id, [5, 2]), inputRoute(a3.id, 4)]
  const placed = placeTake(
    song,
    source,
    { start: 2048, offset: 31, loop: { start: 2048, end: 32048 }, routes, replace: false },
    assets,
  )
  a.equal(placed.length, 3)
  a.deepEqual(
    placed.map((c) => [c.channel, c.channelRight]),
    [
      [undefined, undefined],
      [5, 2],
      [4, undefined],
    ],
  )
  for (const t of song.tracks) {
    a.equal(t.clips.length, 4)
    a.deepEqual(
      t.clips.map((c) => c.kind === 'audio' && [c.start, c.offset, c.length, !!c.muted, c.assetId]),
      [
        [2017, 0, 30031, true, source.id],
        [2048, 30031, 30000, true, source.id],
        [2048, 60031, 30000, false, source.id],
        [2048, 90031, 1972, true, source.id],
      ],
    )
  }
})
test('a missing or malformed source assignment cannot erase an existing take in replace mode', () => {
  const song = songTemplate()
  const t = newTrack('audio', 'Existing')
  song.tracks.push(t)
  t.clips.push(audioClip(source))
  const expected = structuredClone(song)
  for (const bad of [
    { channel: 6 },
    { channel: -1 },
    { channel: 0.5 },
    { channelRight: 3 },
    { channel: 1, channelRight: 6 },
    { channel: 2, channelRight: 2 },
  ]) {
    a.throws(
      () =>
        placeTake(
          song,
          source,
          { start: 0, offset: 0, routes: [{ id: t.id }, { id: 'new', ...bad }], replace: true },
          assets,
        ),
      /unavailable/,
    )
    a.deepEqual(song, expected)
  }
})

test('armed meters follow explicit mono and stereo routes with no leakage on missing inputs', () => {
  const source = new Float32Array([1, 0.25, 0.5, -1, 0.125, 0.375])
  for (const side of [0, 1]) {
    a.equal(inputLevel(undefined, side, 1, source), 1)
    a.equal(inputLevel(4, side, 6, source), 0.125)
    a.equal(inputLevel([5, 2], side, 6, source), side === 0 ? 0.375 : 0.5)
    a.equal(inputLevel(5, side, 2, source), 0)
    a.equal(inputLevel(undefined, side, 0, source), 0)
  }
  a.equal(inputLabel(undefined, 1), '1')
  a.equal(inputLabel(undefined, 2), '1+2')
  a.equal(inputLabel(4, 6), '5')
  a.equal(inputLabel([5, 2], 6), '6+3')
})
