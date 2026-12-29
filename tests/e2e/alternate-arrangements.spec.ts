import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { audioClip, head, newProject, newTrack, songTemplate, extent } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import { hashBlob } from '../../src/storage/hash'
import { decodeDownload, wave } from './signals'
import { watch } from './support'
import { decodePcm } from '../../src/media/pcm'
import { compFixture } from '../comp-fixtures'
import { makeMatrix, rangeRows, pair, outputColumns } from '../../src/media/batch/matrix'
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function enter(page: Page, name: string, n: number) {
  const v = page.getByRole('spinbutton', { name, exact: true })
  await v.fill(String(n))
  await v.press('Tab')
}
async function load(page: Page) {
  const errors = watch(page)
  const s = songTemplate('Alternate')
  const original = wave(48000, 40, 811)
  const blob = new Blob([Uint8Array.from(original)])
  const asset = {
    id: await hashBlob(blob),
    frames: 1920000,
    rate: 48000,
    channels: 2,
    size: blob.size,
    name: 'Continuity.wav',
    codec: 'WAV',
  }
  const track = newTrack('audio', 'Tail')
  track.clips = [audioClip(asset)]
  s.tracks = [track]
  s.tempo = [
    { tick: 0, bpm: 120 },
    { tick: 30720, bpm: 90 },
    { tick: 61440, bpm: 150 },
  ]
  s.markers = [{ id: 'late', name: 'Tail', frame: 1792000 }]
  s.loop = { start: 0, end: 1792000 }
  s.loopEnabled = true
  const project = newProject(s)
  project.assets[asset.id] = asset
  const archive = await pack(project, new Map([[asset.id, blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Alternative.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await archive.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  return { original, project, errors }
}
async function collect(page: Page) {
  await button(page, 'Save portable project').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const full = await unpack(new Blob([Uint8Array.from(readFileSync(await (await pending).path()))]))
  return full.project
}
test('16 to 12 bars plays in context, keeps an independent branch and only moves the tail on promotion', async ({
  page,
  browserName,
}, info) => {
  test.setTimeout(140000)
  const { original, project, errors } = await load(page)
  await button(page, 'Versions').click()
  await button(page, 'Alternate arrangements').click()
  await expect(page.getByLabel('Part 1 bars', { exact: true })).toHaveValue('16')
  await enter(page, 'Part 1 bars', 12)
  await expect(page.getByLabel('Part 1 end frame', { exact: true })).toHaveValue('1280000')
  await expect(page.getByText(/Following material moves/)).toContainText('earlier')
  await page.screenshot({ path: info.outputPath('arrangements.png') })
  if (browserName !== 'webkit') {
    await button(page, 'Original').click()
    await expect(button(page, 'Stop preview')).toBeVisible()
    await button(page, 'Alternate').click()
    await expect(button(page, 'Alternate')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop preview').click()
  }
  await page.getByLabel('Alternate name').fill('Shorter break')
  await button(page, 'Save alternate').click()
  await expect(page.getByText(/working timeline is unchanged/)).toBeVisible()
  await button(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  const versions = await collect(page)
  expect(versions.head).toBe(project.head)
  const alt = versions.revisions.find((v) => v.snapshot === 'Shorter break')
  expect(alt?.arrangement?.inserted).toEqual({ start: 0, end: 1280000 })
  expect(alt?.parent).toBe(project.head)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Alternate arrangements')
  await page.getByLabel('Search commands').press('Enter')
  await page.getByLabel('Alternate source').selectOption(alt!.id)
  await expect(page.getByLabel('Part 1 bars', { exact: true })).toHaveValue('12')
  await button(page, 'Promote').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Both resulting clips should be visible after fitting the entire timeline.
  await page.keyboard.press('Escape')
  await page.keyboard.press('f')
  await expect(page.locator('.clip')).toHaveCount(2)
  const saved = await collect(page)
  const newHead = head(saved)
  expect(extent(newHead.song)).toBe(1408000)
  expect(newHead.song.markers[0].frame).toBe(1280000)
  await button(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const output = info.outputPath('shorter.wav')
  await (await event).saveAs(output)
  const { frames, samples } = decodeDownload(output)
  expect(frames).toBe(1408000)
  let peak = 0
  for (let i = 0; i < frames; i++) {
    const src = i < 1280000 ? i : i + 512000
    for (let ch = 0; ch < 2; ch++)
      peak = Math.max(
        peak,
        Math.abs(samples[i * 2 + ch] - original.readInt16LE(44 + src * 4 + ch * 2) / 32768),
      )
  }
  expect(peak).toBe(0)
  console.log({ frames, peak })
  await button(page, 'Done').click()
  await button(page, 'Undo').click()
  const prior = await collect(page)
  expect(prior.head).toBe(project.head)
  expect(prior.revisions.some((v) => v.id === alt!.id)).toBe(true)
  expect(errors).toEqual([])
})
test('arrangement part reordering and compact controls are keyboard accessible and changes can be abandoned', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Calibration.wav', mimeType: 'audio/wav', buffer: wave(48000, 4) })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Alternate arrangements')
  await page.getByLabel('Search commands').press('Enter')
  await button(page, 'Repeat part 1').click()
  await enter(page, 'Part 2 start frame', 98000)
  await button(page, 'Move part 2 up').click()
  await expect(page.getByLabel('Part 1 start frame')).toHaveValue('98000')
  await page.setViewportSize({ width: 390, height: 730 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await page.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  const result = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  await button(page, 'Close').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('a promoted middle edit retains its eight linked microphone takes and the exact batch target after reload', async ({
  page,
}) => {
  const errors = watch(page)
  const { song, project, asset, blob, channels } = await compFixture().portable()
  song.markers = [{ id: 'selected', frame: 40000, end: 50000, name: 'Body' }]
  const job = makeMatrix(song)
  job.cells = [
    pair(
      rangeRows(song).find((row) => row.key === 'marker:selected')!,
      outputColumns(song).find((c) => c.point === 'track' && c.target === song.tracks[0].id)!,
    ),
  ]
  song.renderSets = [job]
  const file = await pack(project, new Map([[asset.id, blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files').setInputFiles({
    name: 'Linked.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(page.locator('.clip').first()).toBeVisible()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Versions').click()
  await button(page, 'Alternate arrangements').click()
  await enter(page, 'Destination start frame', 24000)
  await enter(page, 'Destination end frame', 72000)
  await enter(page, 'Part 1 start frame', 36000)
  await enter(page, 'Part 1 end frame', 60000)
  await button(page, 'Promote').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  await button(page, 'Fit song').click()
  await button(page, 'Export').click()
  await button(page, 'Batch export').click()
  const wait = page.waitForEvent('download')
  await button(page, 'Render batch').click()
  const data = readFileSync(await (await wait).path())
  const reader = new ZipReader(new BlobReader(new Blob([Uint8Array.from(data)])), { useWebWorkers: false })
  try {
    const entries = await reader.getEntries()
    expect(entries).toHaveLength(2)
    const part = entries.find((e) => e.filename.endsWith('.wav'))
    if (!part || part.directory) throw Error('The selected stem is missing')
    const bytes = Buffer.from(await part.getData(new Uint8ArrayWriter(), { checkSignature: true }))
    const report = entries.find((e) => e.filename === 'Render report.json')
    if (!report || report.directory) throw Error('Missing report')
    const receipt = JSON.parse(
      new TextDecoder().decode(await report.getData(new Uint8ArrayWriter(), { checkSignature: true })),
    )
    const delivered = receipt.files[0]
    expect(delivered.start).toBe(28000)
    expect(delivered.end).toBe(38000)
    expect(delivered.report.frames).toBe(10000)
    const { pcm } = await decodePcm(bytes)
    expect(pcm.channels).toHaveLength(2)
    expect(pcm.channels[0]).toHaveLength(10000)
    let worst = 0
    for (let i = 0; i < 10000; i++) {
      const expected = channels[0][96000 * 3 + 40000 + i]
      for (let j = 0; j < 2; j++) worst = Math.max(worst, Math.abs(expected - pcm.channels[j][i]))
    }
    expect(worst).toBe(0)
  } finally {
    await reader.close()
  }
  await button(page, 'Back to queue').click()
  await button(page, 'Close').click()
  await page.locator('.clip').first().dblclick()
  const wave = page.getByRole('button', { name: /^Swipe take 2/ })
  await wave.scrollIntoViewIfNeeded()
  const box = (await wave.boundingBox())!
  const point = (x: number) => page.mouse.move(box.x + x * box.width, box.y + box.height / 2, { steps: 4 })
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('0')
  await point(0.25)
  await page.mouse.down()
  await point(0.75)
  await page.mouse.up()
  await expect(page.locator('.comp-block')).toHaveText(['T4', 'T2', 'T4'])
  const snapshot = head(await collect(page)).song
  expect(snapshot.tracks).toHaveLength(8)
  for (const t of snapshot.tracks)
    expect(t.clips.filter((c) => !c.muted && c.kind === 'audio' && c.take?.pass === 2)).toHaveLength(1)
  await button(page, 'Undo').click()
  await expect(page.locator('.comp-block')).toHaveText(['T4'])
  expect(errors).toEqual([])
})
