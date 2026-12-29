import assert from 'node:assert/strict'
import test from 'node:test'
import { songTemplate, newTrack, audioClip, fx } from '../src/domain'
import { makeMatrix, pair, planBatch, rangeRows, outputColumns } from '../src/media/batch/matrix'
import { batchInputs } from '../src/media/batch/inputs'
import { waveHeader } from '../src/media/pcm'
import { validMatrices } from '../src/media/batch/state'
import type { GameTarget } from '../src/media/batch/game'

function source() {
  const s = songTemplate('Game')
  const t = newTrack('audio', 'Impacts')
  for (let i = 0; i < 3; i++) {
    t.clips.push(
      audioClip(
        {
          id: String(i + 1).repeat(64),
          rate: 48000,
          size: 24000 * 8,
          channels: 2,
          name: 'Pulse',
          codec: 'wav',
          frames: 24000,
        },
        i * 48000,
      ),
    )
    s.markers.push({ id: 'event' + i, frame: i * 48000, end: i * 48000 + 32000, name: 'Hit' })
  }
  s.tracks = [t]
  const job = makeMatrix(s)
  job.game = { family: job.id, variant: 1, loop: true, platform: 'desktop' }
  job.cells = rangeRows(s)
    .slice(2)
    .map((r) => pair(r, outputColumns(s)[0]))
  job.pattern = '{range}'
  job.tails = false
  const plan = () => planBatch(s, [job])
  const signatures = () => batchInputs(s, plan().files)
  return { s, t, job, plan, signatures }
}
test('asset IDs survive renaming a region, changing samples and switching platforms', () => {
  const { job, s, plan, signatures, t } = source()
  const a = plan(),
    prior = signatures()
  s.markers[1].name = 'Changed'
  const b = plan()
  assert.notEqual(a.files[1].name, b.files[1].name)
  assert.equal(b.files[1].matrix?.game?.id, a.files[1].matrix?.game?.id)
  assert.deepEqual(
    signatures().map((v, i) => v === prior[i]),
    [true, false, true],
  )
  s.markers[1].name = 'Hit'
  t.clips[1].gainDb = -4
  assert.deepEqual(
    signatures().map((v, i) => v === prior[i]),
    [true, false, true],
  )
  t.effects = [fx('delay')]
  const withState = signatures()
  t.clips[1].gainDb = -8
  assert.deepEqual(
    signatures().map((v, i) => v === withState[i]),
    [true, false, false],
  )
  job.game!.platform = 'mobile'
  job.game!.variant = 2
  job.rate = 44100
  job.before = 12
  job.after = 53
  const c = plan()
  assert.equal(c.files[1].matrix?.game?.id, b.files[1].matrix?.game?.id)
  assert.ok(!b.files.some((f) => f.name === c.files[1].name))
  const loop = c.files[1].options.sampleLoop!
  assert.equal(loop.start, 44100 - Math.round((47424 * 44100) / 48000))
  assert.equal(loop.end - loop.start, 29400)
  const header = Buffer.from(
    waveHeader({ frames: c.files[1].frames, rate: 44100, channels: 2, bits: 24, sampleLoop: loop }),
  )
  const pos = header.indexOf('smpl')
  assert.equal(header.readUInt32LE(pos + 4), 60)
  assert.equal(header.readUInt32LE(pos + 36), 1)
  assert.equal(header.readUInt32LE(pos + 52), loop.start)
  assert.equal(header.readUInt32LE(pos + 56) + 1, loop.end)
  assert.equal(header.readUInt32LE(pos + 64), 0)
})
test('invalid loop or variant and repeated identities are rejected before delivery', () => {
  const { s, job } = source()
  for (const bad of [
    { platform: 'bad' },
    { family: 'untrusted/path' },
    { variant: 0 },
    { variant: 1.2 },
    { loop: -1 },
  ]) {
    assert.equal(validMatrices([{ ...job, game: { ...job.game, ...bad } as GameTarget }]), false)
  }
  assert.throws(() => planBatch(s, [job, { ...job, id: 'duplicate' }]), /same platform/)
  assert.throws(() => planBatch(s, [{ ...job, format: 'mp3', bits: 16 }]), /lossless/)
  assert.throws(
    () => waveHeader({ frames: 16, channels: 2, rate: 48000, bits: 24, sampleLoop: { start: 1, end: 17 } }),
    /loop bounds/,
  )
})
