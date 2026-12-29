import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { audioClip, commit, head, newProject, newTrack, sliceClip, songTemplate, update } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { Renderer } from '../src/engine/render'
import { decodePcm, recordingWave } from '../src/media/pcm'
import { renderFile } from '../src/media/render'
import { RATE, type Asset, type AudioClip, type PCM } from '../src/model'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import { assembleDialogue } from '../src/conform/dialogue'
import {
  approve,
  availableTake,
  dialogueStatus,
  guideSong,
  importTake,
  localSync,
  printChoice,
  rateTake,
  sourceSync,
  spotEffect,
  syncError,
} from '../src/adr/edit'
import { dialogueRequest } from '../src/adr/record'
import { validateAdr } from '../src/adr/state'
import { appendLines, frameAt, labelAt, readSheet, sheetReport } from '../src/adr/table'
import {
  formatCode,
  fromBwf,
  parseCode,
  pictureRates,
  timebase,
  toBwf,
  toPicture,
  toSamples,
} from '../src/adr/timecode'

const clock = { rate: 29.97, drop: true, origin: 107892 }
const table =
  'Line ID,Actor,Character,Text,TC In,TC Out\r\n01,Artist,Guide,"Check one, ""two""\nand three",01:00:01;00,01:00:02;00'
const media = (amp = 0.5, rate = 48000) => {
  const plane = new Float32Array(rate * 2)
  plane[80] = amp
  const pcm: PCM = { rate, channels: [plane] }
  const blob = recordingWave(pcm)
  return { blob, pcm }
}
async function signal(amp = 0.5, rate = 48000) {
  const { pcm, blob } = media(amp, rate)
  const asset: Asset = {
    id: createHash('sha256')
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest('hex'),
    name: 'Impulse.wav',
    channels: 1,
    rate,
    frames: pcm.channels[0].length,
    size: blob.size,
    codec: 'WAV',
  }
  return { asset, blob, pcm }
}

test('Timecode omits the right labels and round trips hours, ten-minute and drop boundaries exactly', () => {
  const expected = [
    [0, '00:00:00;00'],
    [1799, '00:00:59;29'],
    [1800, '00:01:00;02'],
    [3597, '00:01:59;29'],
    [3598, '00:02:00;02'],
    [17981, '00:09:59;29'],
    [17982, '00:10:00;00'],
    [107892, '01:00:00;00'],
    [2589408, '24:00:00;00'],
  ] as const
  for (const [frame, label] of expected) {
    assert.equal(parseCode(label, 29.97, true), frame)
    assert.equal(parseCode(label.replace(';', ':'), 30000 / 1001, true), frame)
    assert.equal(formatCode(frame, 29.97, true), label)
  }
  assert.equal(formatCode(3600, 59.94, true), '00:01:00;04')
  for (const bad of [
    '00:01:00;00',
    '00:01:00;01',
    '00:00:00;30',
    '00:00:60;00',
    '00:60:00;00',
    '12:30:00;05\nx',
  ]) {
    assert.throws(() => parseCode(bad, 29.97, true))
  }
  assert.throws(() => parseCode('00:01:00;03', 59.94, true))
  assert.throws(() => parseCode('00:00:00;00', 29.97, false))
  assert.throws(() => parseCode('01:00:00:00', 24, true))
  assert.throws(() => timebase(26))
  for (const rate of pictureRates) {
    const drop = timebase(rate).canDrop
    const origin = parseCode('01:00:00:00', rate, drop)
    for (let i = 0; i < 4e6; i += 397) {
      assert.equal(parseCode(formatCode(i, rate, drop), rate, drop), i)
      assert.equal(toPicture(toSamples(i, rate, origin), rate, origin), i)
    }
  }
})

test('BWF stamps round once at 44.1, 48 and 96 kHz including signed offsets at a fractional-rate hour', () => {
  assert.equal(toBwf(0, 48000, 29.97, 107892), 172799827)
  assert.equal(toSamples(107892, 29.97), 172799827)
  for (const rate of [23.976, 24, 25, 29.97, 30, 59.94]) {
    const stamp = parseCode('01:00:00:00', rate, timebase(rate).canDrop)
    for (const sr of [44100, 48000, 96000]) {
      for (const sample of [-50001, -2001, 0, 1, 31523, 87654321]) {
        const value = toBwf(sample, sr, rate, stamp)
        const actual = fromBwf(String(value), sr, rate, stamp)
        assert.ok(Math.abs(actual - sample) <= Number(sr < RATE))
      }
    }
  }
  assert.equal(fromBwf(1, 96000, 24), 1)
  assert.equal(fromBwf(3999, 96000, 24, 1), 0)
  assert.throws(() => fromBwf('1e9', 48000, 24))
  assert.throws(() => fromBwf('18446744073709551616', 48000, 24))
  assert.throws(() => toBwf(-1, 48000, 24))
})

test('Atomic CSV and TSV import including quotes, Unicode, precise errors, actor fallback and a 20-line report', () => {
  const first = readSheet('\ufeff' + table, clock)
  assert.equal(first.lines[0].text, 'Check one, "two"\nand three')
  assert.equal(first.lines[0].start, 48048)
  assert.equal(labelAt(frameAt('01:01:00;02', clock), clock), '01:01:00;02')
  const rows = Array.from({ length: 19 }, (_, i) =>
    [
      String(i + 2),
      'Δ',
      '+SUM(B2)',
      formatCode(clock.origin + 90 + 60 * i, clock.rate, true),
      formatCode(clock.origin + 120 + 60 * i, clock.rate, true),
    ].join('\t'),
  )
  const rest = readSheet('Code\tRole\tLine\tIn\tOut\n' + rows.join('\n'), clock)
  const all = appendLines(first, rest)
  assert.equal(all.lines.length, 20)
  assert.equal(all.lines[19].actor, 'Δ')
  assert.match(sheetReport(all, dialogueStatus({ ...songTemplate(), adr: all }).labels), /"'\+SUM\(B2\)"/)
  assert.throws(() => appendLines(all, rest), /already exists/)
  assert.throws(() => readSheet(table + '\r\n02,A,B,C,01:01:00;01,01:01:00;05', clock), /Record 3.+skipped/)
  assert.throws(() => readSheet(table.replace('01:00:01', '00:00:00'), clock), /origin/)
  assert.throws(() => readSheet(table.replace('01:00:02', '01:00:01'), clock), /must follow/)
  assert.throws(() => readSheet(table.replace('TC In', 'TC Out'), clock), /Missing|Multiple/)
  assert.throws(() => readSheet(table.replace('three"', 'three'), clock), /closing quote/)
  assert.equal(all.lines.length, 20)
})

test('A choice is undoable, absent from rehearsal and survives full and current-only portable transfers', async () => {
  const s = songTemplate()
  s.adr = readSheet(table, clock)
  s.loopEnabled = true
  const a = await signal(0.25),
    b = await signal(-0.75)
  const line = s.adr.lines[0]
  const c = importTake(s, line.id, a.asset)
  const d = importTake(s, line.id, b.asset)
  assert.ok(c.muted && d.muted)
  assert.equal(s.tracks.length, 1)
  const [take1, take2] = line.takes
  rateTake(s, line.id, take1.id, 4)
  rateTake(s, line.id, take2.id, 5)
  approve(s, line.id, take1.id)
  assert.ok(!c.muted && d.muted)
  const changed = update(s, (draft) => approve(draft, line.id, take2.id))
  assert.equal(availableTake(changed, changed.adr!.lines[0])?.clip.id, d.id)
  assert.equal(availableTake(s, line)?.clip.id, c.id)
  const monitor = guideSong(changed, changed.adr!.lines[0])
  assert.ok(monitor.tracks[0].clips.every((c) => c.muted))
  assert.equal(monitor.loopEnabled, false)
  assert.equal(changed.loopEnabled, true)
  const p = newProject(s)
  p.assets = { [a.asset.id]: a.asset, [b.asset.id]: b.asset }
  const project = commit(p, changed, 'Take 2')
  validateProject(project)
  for (const full of [true, false]) {
    const zip = await packProject(
      project,
      new Map([
        [a.asset.id, a.blob],
        [b.asset.id, b.blob],
      ]),
      full,
    )
    const result = await unpackProject(zip)
    assert.deepEqual(head(result.project).song.adr, changed.adr)
    assert.equal(result.project.revisions.length, full ? 2 : 1)
    assert.equal(result.blobs.size, 2)
  }
  const { plan, options } = printChoice(changed, changed.adr!.lines[0])
  const { blob } = await renderFile(plan, { [b.asset.id]: b.pcm }, options)
  const output = await decodePcm(blob)
  assert.equal(output.metadata?.timeReference, String(172799827 + 48048))
  assert.equal(output.pcm.channels[0].length, 48048)
  for (const plane of output.pcm.channels) {
    assert.equal(plane[80], -0.75)
    assert.equal(plane.filter((v) => v !== 0).length, 1)
  }
  const missing = structuredClone(changed)
  missing.tracks[0].clips[1].start++
  assert.equal(availableTake(missing, missing.adr!.lines[0]), undefined)
  assert.throws(() => approve(missing, line.id, take2.id), /moved/)
  assert.throws(() => printChoice(missing, missing.adr!.lines[0]), /Approve/)
})

test('Dry punch routes and offsets place one muted line, retain an early BWF handle and reject malformed approvals', async () => {
  const s = songTemplate()
  s.adr = readSheet(table, clock)
  const { asset } = await signal(0.5, 96000)
  const line = s.adr.lines[0]
  const request = dialogueRequest(s, line.id, 3 * RATE, async () => undefined, undefined, 0)
  const clip = request.place(s, asset, {
    routes: [request.route],
    start: line.start,
    offset: 333,
    punch: request.punch,
    replace: false,
  })
  assert.equal(clip.start, line.start)
  assert.equal(clip.length, line.end - line.start)
  assert.equal(clip.offset, 666)
  assert.equal(clip.channel, 0)
  assert.ok(clip.muted)
  asset.metadata = { timeReference: String(toBwf(line.start - 1024, asset.rate, clock.rate, clock.origin)) }
  const stamped = importTake(s, line.id, asset, true)
  assert.equal(stamped.offset, 2048)
  assert.equal(stamped.start, line.start)
  asset.metadata.timeReference = String(Number(asset.metadata.timeReference) - 1)
  assert.equal(importTake(s, line.id, asset, true).offset, 2049)
  const assets = { [asset.id]: asset }
  validateAdr(s, assets)
  for (const damage of [
    { approved: 'wrong' },
    { end: line.start },
    { takes: [{ ...line.takes[0], rating: 6 }] },
    { takes: [{ ...line.takes[0], assetId: '0'.repeat(64) }] },
  ]) {
    assert.throws(() => validateAdr({ adr: { ...s.adr!, lines: [{ ...line, ...damage }] } }, assets))
  }
})

test('A native impact stays on the target frame after a leading trim at 24, 25 and 29.97 DF, also under reverse, speed and warp', async () => {
  for (const rate of [24, 25, 29.97]) {
    const s = songTemplate()
    const t = newTrack('audio', 'FX')
    s.tracks.push(t)
    const { asset, pcm } = await signal()
    const assets = { [asset.id]: asset }
    const source = audioClip(asset)
    const point = sourceSync(source, asset, 80)
    const c = sliceClip(source, { start: 32, end: 9600 }, new TempoMap(s.tempo), assets) as AudioClip
    t.clips = [c]
    s.adr = { rate, drop: rate === 29.97, origin: 0, lines: [] }
    const frame = frameAt('00:00:01:05', s.adr)
    const spot = spotEffect(s, t.id, c.id, asset, point, frame)
    assert.equal(c.start + 48, frame)
    assert.equal(syncError(s, assets, spot), 0)
    validateAdr(s, assets)
    const left = new Float32Array(frame + 1000),
      right = new Float32Array(left.length)
    new Renderer(s, { [asset.id]: pcm }).render(left, right)
    assert.equal(left.indexOf(0.5), frame)
    c.start += 55
    assert.equal(syncError(s, assets, spot), 55)
    spotEffect(s, t.id, c.id, asset, point, frame)
    assert.equal(s.adr.spots!.length, 1)
    for (const reverse of [false, true]) {
      for (const warp of [
        undefined,
        [
          { frame: 0, source: 32 },
          { frame: 450, source: 962 },
          { frame: c.length, source: 14000 },
        ],
      ]) {
        const mapped = { ...c, speed: 1.03, reverse, warp }
        const index = sourceSync(mapped, asset, mapped.start + 173)
        assert.equal(localSync(mapped, asset, index), 173)
      }
    }
    assert.throws(() => localSync(c, asset, 30), /excludes/)
  }
})

test('Conforming a repeated and a trimmed shot preserves actor, original source and a separate approval per complete occurrence', async () => {
  const s = songTemplate()
  const sheet = readSheet(table, clock)
  s.adr = sheet
  const { asset } = await signal()
  const line = sheet.lines[0]
  const clip = importTake(s, line.id, asset)
  const take = line.takes[0]
  approve(s, line.id, take.id)
  rateTake(s, line.id, take.id, 5)
  const original = structuredClone(sheet)
  const { start, end } = line
  const duplicate = { ...clip, start: end, id: 'copy' }
  const cropped = { ...clip, start: 2 * end, id: 'cropped', length: 12000 }
  s.tracks[0].clips.push(duplicate, cropped)
  s.adr = assembleDialogue(sheet, [
    { sheet, start, end, at: start },
    { sheet, start, end, at: end, copy: true, ids: new Map([[clip.id, duplicate.id]]) },
    {
      sheet,
      start,
      end: start + cropped.length,
      at: cropped.start,
      copy: true,
      ids: new Map([[clip.id, cropped.id]]),
    },
  ])
  const collapsed = s.adr
  validateAdr(s, { [asset.id]: asset })
  assert.deepEqual(sheet, original)
  assert.equal(collapsed.lines.length, 3)
  const [a, b, c] = collapsed.lines
  for (const line of collapsed.lines) {
    assert.equal(line.actor, 'Artist')
    assert.equal(line.takes[0].rating, 5)
    assert.equal(line.takes[0].assetId, asset.id)
  }
  assert.equal(availableTake(s, a)?.clip.id, clip.id)
  assert.equal(availableTake(s, b)?.clip.id, duplicate.id)
  assert.notEqual(a.approved, b.approved)
  assert.equal(c.approved, undefined)
  assert.equal(availableTake(s, c), undefined)
  assert.deepEqual([...dialogueStatus(s).labels.values()], ['Approved', 'Approved', 'Review'])
  approve(s, c.id, c.takes[0].id)
  assert.equal(availableTake(s, c)?.clip.id, cropped.id)
  approve(s, b.id)
  assert.equal(availableTake(s, a)?.clip.id, clip.id)
  assert.equal(availableTake(s, b), undefined)
  assert.equal(availableTake(s, c)?.clip.id, cropped.id)
})
