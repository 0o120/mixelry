import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cutFixture } from './conform-fixture'
import { parseEdl, compareLists, resolveMatches, reviewReport } from '../src/conform/edl'
import { propose } from '../src/conform/edit'
import { Envelope } from '../src/engine/math'
import { Renderer } from '../src/engine/render'
import { validateProject } from '../src/storage/validate'
import { newProject, update } from '../src/domain'
import { ripple, placeSection } from '../src/arrange'
import { decodeFile } from '../src/media/decode'

const options = { automation: true, picture: true, markers: true }
for (const [rate, len] of [
  [24, 24],
  [25, 25],
  [23.976, 19],
  [29.97, 27],
  [59.94, 59],
]) {
  test('frame-accurate recut and common lane shifts at ' + rate + ' fps', async () => {
    const drop = [29.97, 59.94].includes(rate)
    const f = await cutFixture(rate, drop, len)
    const original = structuredClone(f.s)
    const comp = compareLists(parseEdl(f.previous, f), parseEdl(f.next, f), f)
    const answer = resolveMatches(comp, new Map())
    assert.equal(answer.missing, 2)
    assert.throws(() => propose(f.s, f.p.assets, comp, answer, options), /ambiguous/)
    const matches = resolveMatches(
      comp,
      new Map([
        ['1', 2],
        ['2', 2],
      ]),
    )
    assert.equal(matches.missing, 0)
    assert.deepEqual(
      matches.rows.map((r) => r.status),
      ['Moved', 'Moved', 'Repeated', 'Inserted', 'Same'],
    )
    assert.deepEqual(
      matches.deleted.map((m) => m.shot.reel),
      ['A', 'C'],
    )
    const report = reviewReport(comp, matches)
    assert.equal(report.edits[0].old, report.edits[1].in)
    const out = propose(f.s, f.p.assets, comp, matches, options)
    const { song } = out
    assert.equal(out.shift, 0)
    assert.equal(out.additions.length, 1)
    const doc = newProject(song)
    doc.assets = f.p.assets
    validateProject(doc)
    assert.equal(song.adr?.lines.length, 2)
    assert.equal(song.adr?.spots?.length, 2)
    for (const [i, line] of song.adr!.lines.entries()) {
      const end = 2 + i
      // Source-adjacent shots may share a single physical audio clip.
      const mapped = matches.rows[i + 1]
      const prior = matches.rows[i]
      const continuous =
        prior.chosen!.record + len === mapped.chosen!.record &&
        f.start(i + 1) - f.start(i) === f.start(2) - f.start(1)
      const expected = f.start(i + 1) + 480
      assert.ok(Math.abs(line.start - expected) <= 1, 'dialogue ' + end)
      assert.equal(line.approved, line.takes[0].id)
      assert.ok(song.tracks[0].clips.some((c) => c.id === line.takes[0].clipId))
      const spot: import('../src/adr/state').Spot = song.adr!.spots![i]
      assert.equal(spot.frame - line.start, 50)
      assert.ok(song.tracks[2].clips.some((c) => c.id === spot.clipId))
      if (continuous) assert.ok(line.start >= f.start(i + 1))
    }
    const pcm = (await decodeFile(f.blob, 'test')).pcm
    const engine = new Renderer(song, { [f.asset.id]: pcm })
    const a = new Float32Array(f.asset.frames),
      b = new Float32Array(a.length)
    engine.render(a, b)
    const before = new Envelope(original.tracks[1].automation[0].points)
    const changed = new Envelope(song.tracks[1].automation[0].points)
    let max = 0
    for (const [j, k] of [1, 2, 2, -1, 4].entries()) {
      const input = k === -1 ? 0 : f.start(k)
      for (let n = 0; n < f.start(j + 1) - f.start(j); n++) {
        const real = k >= 0 && n < f.start(k + 1) - input
        const outFrame = f.start(j) + n
        const srcFrame = input + n
        for (const [i, v] of [a[outFrame], b[outFrame]].entries())
          max = Math.max(max, Math.abs(v - (real ? pcm.channels[i][srcFrame] : 0)))
        if (real && n % 53 === 1)
          assert.ok(Math.abs(before.at(srcFrame) - changed.at(outFrame)) < 2e-6, 'alignment ' + j + ' ' + n)
      }
    }
    assert.equal(max, 0)
    assert.deepEqual(f.s, original)
  })
}
test('split and merged EDL intervals, handles, named AX shots, blank decisions and timescale guards', () => {
  const config = { rate: 24, drop: false }
  const previous = parseEdl(
    '001 AX V C 00:00:00:00 00:00:01:00 01:00:00:00 01:00:01:00\n* FROM CLIP NAME: part.wav\n002 A2 A C 00:00:00:00 00:00:01:00 01:00:00:00 01:00:01:00',
    config,
  )
  assert.equal(previous.ignored, 1)
  const later = parseEdl(
    '003 AX V C 00:00:00:13 00:00:01:12 01:00:00:00 01:00:00:23\n* FROM CLIP NAME: part.wav',
    config,
  )
  const comp = compareLists(previous, later, config)
  assert.equal(comp.pieces.length, 2)
  assert.equal(comp.pieces[0].choices[0].head, 13)
  assert.deepEqual(
    resolveMatches(comp, new Map()).rows.map((r) => r.status),
    ['Moved', 'Inserted'],
  )
  const noName = parseEdl('001 AX V C 00:00:00:00 00:00:01:00 01:00:00:00 01:00:01:00', config)
  const generic = compareLists(previous, noName, config)
  assert.equal(resolveMatches(generic, new Map()).missing, 1)
  assert.equal(resolveMatches(generic, new Map([['0', -1]])).rows[0].status, 'Inserted')
  for (const edl of [
    'M2 A 100 01:00:00:00',
    '001 A V D 012 00:00:00:00 00:00:01:00 01:00:00:00 01:00:01:00',
    '001 A V C 00:00:00:00 00:00:01:00 01:00:00:00 01:00:02:00',
    'FCM: DROP FRAME',
    '001 A V C 00:00:00:25 00:00:01:00 01:00:00:00 01:00:01:00',
  ])
    assert.throws(() => parseEdl(edl, config))
})
test('ripple and copied sections also transfer verified dialogue and effect clip identities', async () => {
  const f = await cutFixture()
  const first = update(f.s, (s) => ripple(s, { start: 20000, end: 30000 }, true, f.p.assets))
  const line = first.adr!.lines[0]
  assert.equal(line.start, f.start(2) + 10480)
  assert.equal(line.takes[0].clipId, first.tracks[0].clips[1].id)
  const restored = update(first, (s) => ripple(s, { start: 20000, end: 30000 }, false, f.p.assets))
  assert.equal(restored.adr!.lines[0].start, f.s.adr!.lines[0].start)
  const duplicated = update(f.s, (s) => {
    placeSection(
      s,
      { start: f.start(2), end: f.start(3) },
      0,
      { duplicate: true, linked: false, automation: true, markers: true, tempo: false },
      f.p.assets,
    )
  })
  assert.equal(duplicated.adr!.lines.length, 2)
  assert.equal(duplicated.adr!.lines[0].start, 480)
  const p = newProject(duplicated)
  p.assets = f.p.assets
  validateProject(p)
})
