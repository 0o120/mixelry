import { expect, test, type Page, type Locator } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { RATE, type AudioClip, type Project } from '../../src/model'
import { pack, unpack } from '../../src/storage/archive'
import { decodePcm } from '../../src/media/pcm'
import { bursts, frequency } from '../vocal-editor-signal'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const number = (p: Page, name: string) => p.getByRole('spinbutton', { name, exact: true })
const check = (p: Page, name: string) => p.getByRole('checkbox', { name, exact: true })
const note = (p: Page, index: number) => p.locator('.ve-block[data-note="' + index + '"]')
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const input = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })
async function select(p: Page) {
  await p.keyboard.press('Control+k')
  await p.getByRole('searchbox', { name: 'Search commands' }).fill('Vocal note editor')
  await p.keyboard.press('Enter')
  await expect(button(p, 'Track pitch')).toBeVisible()
}
async function fill(p: Page, name: string, n: number) {
  const field = number(p, name)
  await field.fill(String(n))
  await field.press('Enter')
}
async function initialize(p: Page, rate = 44100, chords = false) {
  const errors = watch(p)
  const file = await bursts(rate)
  if (chords)
    file.song.chords = [
      { id: 'a', tick: 0, root: 0, quality: 'major', inversion: 0 },
      { id: 'b', tick: 3800, root: 0, quality: 'none', inversion: 0 },
    ]
  const media = chords ? await pack(file.project, new Map([[file.file.asset.id, file.wav]]), true) : file.wav
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await input(p).setInputFiles({
    name: chords ? 'Chord probe.mixelry' : 'Probe.wav',
    mimeType: chords ? 'application/octet-stream' : 'audio/wav',
    buffer: Buffer.from(await media.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(1)
  await saved(p)
  await p.locator('.clip').first().click()
  return { errors, file }
}
async function snapshot(p: Page, current = true) {
  await button(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await button(p, current ? 'Download current revision only' : 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  return { bytes, ...(await unpack(new Blob([Uint8Array.from(bytes)]))) }
}
function audio(project: Project, i = 0) {
  const c = head(project).song.tracks[0].clips[i]
  expect(c.kind).toBe('audio')
  return c as AudioClip
}
async function drag(p: Page, block: Locator, x: number, y: number, cancel = false) {
  await block.scrollIntoViewIfNeeded()
  const box = (await block.boundingBox())!
  const left = box.x + box.width / 2,
    top = box.y + box.height / 2
  await p.mouse.move(left, top)
  await p.mouse.down()
  await p.mouse.move(left + x, top + y, { steps: 6 })
  if (cancel) await p.keyboard.press('Escape')
  await p.mouse.up()
}
async function scan(p: Page) {
  await select(p)
  await button(p, 'Track pitch').click()
  await expect(p.locator('.ve-block')).toHaveCount(3)
}
async function access(p: Page) {
  const result = await new AxeBuilder({ page: p })
    .include('.ve-editor')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual([])
}

test('drag pitch and both timing edges, cancel, inspect solo and A/B, print once then restore from current-only archive', async ({
  page,
}, info) => {
  const { errors, file } = await initialize(page)
  const opening = await snapshot(page, false)
  await scan(page)
  await drag(page, note(page, 1), 0, -21, true)
  await expect(button(page, 'Correct pitch')).toBeDisabled()
  await drag(page, note(page, 1), 0, -21)
  await expect(number(page, 'Pitch offset 2')).toHaveValue('1')
  const start = Number(await number(page, 'Note start').inputValue())
  const end = Number(await number(page, 'Note end').inputValue())
  await drag(page, note(page, 1), 30, 0)
  const next = Number(await number(page, 'Note start').inputValue())
  expect(next - start).toBeGreaterThan(50)
  expect(Number(await number(page, 'Note end').inputValue()) - end).toBeCloseTo(next - start, 1)
  await drag(page, note(page, 1).locator('[data-edge=start]'), -13, 0)
  expect(Number(await number(page, 'Note start').inputValue())).toBeLessThan(next - 15)
  const priorEnd = Number(await number(page, 'Note end').inputValue())
  await drag(page, note(page, 1).locator('[data-edge=end]'), 14, 0)
  expect(Number(await number(page, 'Note end').inputValue())).toBeGreaterThan(priorEnd + 16)
  await button(page, 'Undo note edit').click()
  expect(Number(await number(page, 'Note end').inputValue())).toBe(priorEnd)
  await button(page, 'Redo note edit').click()
  await fill(page, 'Note vibrato', 71)
  await fill(page, 'Note formant', 1.5)
  await expect(number(page, 'Note formant')).toHaveValue('1.5')
  await page.screenshot({ path: info.outputPath('edited.png') })
  const live = await page.evaluate(
    () => typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function',
  )
  if (live) {
    await button(page, 'Solo note').click()
    await expect(button(page, 'Corrected B')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop tuning preview').click()
    await page.getByRole('combobox', { name: 'Tuning preview range' }).selectOption('full')
    await button(page, 'Original A').click()
    await expect(button(page, 'Original A')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Difference A minus B').click()
    await expect(button(page, 'Difference A minus B')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop tuning preview').click()
  } else {
    await expect(page.locator('.ve-editor')).toContainText('Offline edits remain available')
    await button(page, 'Prepare tuning preview').click()
  }
  await button(page, 'Measure preview').click()
  await expect(page.locator('.ve-verified')).toContainText('Measured B · 466.')
  await page.screenshot({ path: info.outputPath('measured.png') })
  expect((await snapshot(page, false)).project).toEqual(opening.project)
  await button(page, 'Correct pitch').click()
  await expect(button(page, 'Reopen edits from original')).toBeVisible()
  await saved(page)
  const after = await snapshot(page, false)
  expect(after.project.revisions).toHaveLength(opening.project.revisions.length + 1)
  const c = audio(after.project)
  expect(c.vocalEdit?.sourceId).toBe(file.file.asset.id)
  expect(c.vocalEdit?.notes[1]).toMatchObject({ target: 70, vibrato: 71, formant: 1.5 })
  expect(c.vocalEdit?.notes[1].outStart).toBeGreaterThan(c.vocalEdit!.notes[1].start)
  const result = await decodePcm(after.blobs.get(c.assetId)!)
  expect(result.pcm.rate).toBe(44100)
  expect(result.pcm.channels[0].length).toBe(3 * 44100)
  expect(result.pcm.channels[0].every((v, i) => v === -result.pcm.channels[1][i])).toBe(true)
  expect(Math.abs(frequency(result.pcm.channels[0], 44100, 1.39, 1.69) - 440 * 2 ** (1 / 12))).toBeLessThan(
    0.08,
  )
  const savedPart = await snapshot(page)
  expect(savedPart.blobs.size).toBe(2)
  await button(page, 'Undo').click()
  await saved(page)
  expect(audio((await snapshot(page)).project).assetId).toBe(file.file.asset.id)
  await button(page, 'Redo').click()
  await saved(page)
  await input(page).setInputFiles({
    name: 'Current-only.mixelry',
    mimeType: 'application/octet-stream',
    buffer: savedPart.bytes,
  })
  await expect(page.locator('.busy')).toHaveCount(0)
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.locator('.clip').first().click()
  await select(page)
  await button(page, 'Reopen edits from original').click()
  await expect(number(page, 'Pitch offset 2')).toHaveValue('1')
  await note(page, 1).click()
  await expect(number(page, 'Note vibrato')).toHaveValue('71')
  await fill(page, 'Pitch offset 2', 0)
  await button(page, 'Correct pitch').click()
  await saved(page)
  const again = await snapshot(page)
  expect(audio(again.project).vocalEdit?.sourceId).toBe(file.file.asset.id)
  expect(audio(again.project).assetId).not.toBe(c.assetId)
  expect(again.blobs.size).toBe(2)
  await button(page, 'Restore original audio').click()
  await saved(page)
  const clean = await snapshot(page)
  expect(audio(clean.project).assetId).toBe(file.file.asset.id)
  expect(audio(clean.project).vocalEdit).toBeUndefined()
  expect(clean.blobs.size).toBe(1)
  expect(errors).toEqual([])
})

test('chord-aware targets, keyboard, split and merge, protected notes, presets and edited MIDI', async ({
  page,
}, info) => {
  const { errors } = await initialize(page, 48000, true)
  await scan(page)
  await note(page, 0).click()
  await button(page, 'Protect original').click()
  await check(page, 'Project chords').check()
  await button(page, 'Auto-tune notes').click()
  await expect(check(page, 'Correct note 1')).toBeDisabled()
  await expect(check(page, 'Correct note 1')).not.toBeChecked()
  await expect(number(page, 'Pitch offset 2')).toHaveValue('-2')
  await expect(number(page, 'Pitch offset 3')).toHaveValue('0')
  await button(page, 'Natural tuning').click()
  await expect(number(page, 'Correction strength')).toHaveValue('70')
  await button(page, 'Hard tuning').click()
  await expect(number(page, 'Flatten vibrato')).toHaveValue('100')
  await note(page, 1).click()
  await button(page, 'Split at center').click()
  await expect(page.locator('.ve-block')).toHaveCount(4)
  await button(page, 'Previous note').click()
  await button(page, 'Merge with next note').click()
  await expect(page.locator('.ve-block')).toHaveCount(3)
  await note(page, 1).press('Shift+ArrowUp')
  await expect(number(page, 'Pitch offset 2')).toHaveValue('-1.99')
  const at = Number(await number(page, 'Note start').inputValue())
  await note(page, 1).press('Shift+ArrowRight')
  expect(Number(await number(page, 'Note start').inputValue())).toBeCloseTo(at + 5, 2)
  await button(page, 'Expand pitch editor').click()
  await expect(button(page, 'Collapse pitch editor')).toBeVisible()
  await button(page, 'Zoom notes in').click()
  await button(page, 'Center selected note').click()
  await expect(note(page, 1)).toBeVisible()
  await page.screenshot({ path: info.outputPath('expanded.png') })
  await access(page)
  await page.setViewportSize({ width: 390, height: 740 })
  await expect
    .poll(() => page.locator('.ve-editor').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  await page.screenshot({ path: info.outputPath('narrow.png') })
  await access(page)
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Collapse pitch editor').click()
  await button(page, 'Beats analysis').click()
  await button(page, 'Pitch analysis').click()
  await expect(number(page, 'Pitch offset 2')).toHaveValue('-1.99')
  await check(page, 'Use edits').check()
  await button(page, 'Extract MIDI').click()
  await expect(page.locator('.note').first()).toBeVisible()
  const project = await snapshot(page)
  const extracted = head(project.project).song.tracks[1]
  expect(extracted.muted).toBe(true)
  const clip = extracted.clips[0]
  if (clip.kind !== 'midi') throw Error('A muted MIDI clip was expected.')
  expect(clip.notes.map((n) => n.pitch)).toEqual([69, 67, 69])
  expect(errors).toEqual([])
})

test('selection timing changes only the center region, and stale selections cannot overwrite the remainder', async ({
  page,
}) => {
  const { errors, file } = await initialize(page, 48000)
  await page.locator('.position').click()
  await fill(page, 'Selection start', 48000)
  await fill(page, 'Selection end', 96000)
  await button(page, 'Close').click()
  await select(page)
  await check(page, 'Time selection').check()
  await button(page, 'Track pitch').click()
  await expect(page.locator('.ve-block')).toHaveCount(1)
  await fill(page, 'Note start', 1250)
  await check(page, 'Time selection').uncheck()
  await expect(button(page, 'Correct pitch')).toBeDisabled()
  await expect(page.locator('.ve-editor')).toContainText('Track pitch again')
  await check(page, 'Time selection').check()
  await button(page, 'Correct pitch').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  const archive = await snapshot(page)
  const before = audio(archive.project, 0),
    changed = audio(archive.project, 1),
    after = audio(archive.project, 2)
  expect([before.assetId, after.assetId]).toEqual([file.file.asset.id, file.file.asset.id])
  expect(before).toMatchObject({ start: 0, length: RATE, offset: 0 })
  expect(after).toMatchObject({ start: 2 * RATE, length: RATE, offset: 2 * RATE })
  expect(changed).toMatchObject({ start: RATE, length: RATE, offset: 512 })
  expect(changed.vocalEdit?.notes[0].outStart).toBe(12000)
  expect(changed.vocalEdit?.nativeBase).toBe(RATE - 512)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('track import carries a source referenced only by its vocal edit through a second current-only export', async ({
  page,
}) => {
  const { file, errors } = await initialize(page)
  await scan(page)
  await button(page, 'Auto-tune notes').click()
  await button(page, 'Correct pitch').click()
  await expect(button(page, 'Reopen edits from original')).toBeVisible()
  const donor = await snapshot(page)
  const target = await bursts(48000, 1, 222, 1)
  const receiver = await pack(target.project, new Map([[target.file.asset.id, target.wav]]), true)
  await input(page).setInputFiles({
    name: 'Receiver.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await receiver.arrayBuffer()),
  })
  await expect(page.getByLabel('Project name', { exact: true })).toHaveValue('Vocal editor test')
  await saved(page)
  await button(page, 'Project menu').click()
  await button(page, 'Import tracks').click()
  await page
    .getByLabel('Source project for track import')
    .setInputFiles({ name: 'Print.mixelry', mimeType: 'application/octet-stream', buffer: donor.bytes })
  await check(page, 'Import Probe').check()
  await button(page, 'Clips only').click()
  await expect(page.getByRole('dialog', { name: 'Import tracks' })).toContainText('2 new files')
  await button(page, 'Import selected tracks').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  const merged = await snapshot(page)
  expect(merged.blobs.size).toBe(3)
  expect(merged.blobs.has(file.file.asset.id)).toBe(true)
  expect(audio(merged.project).assetId).toBe(target.file.asset.id)
  expect(head(merged.project).song.tracks[1].clips[0]).toMatchObject({
    vocalEdit: { sourceId: file.file.asset.id },
  })
  await select(page)
  await button(page, 'Reopen edits from original').click()
  await expect(page.locator('.ve-block')).toHaveCount(3)
  await button(page, 'Restore original audio').click()
  await saved(page)
  const raw = await snapshot(page)
  expect(head(raw.project).song.tracks[1].clips[0]).toMatchObject({ assetId: file.file.asset.id })
  expect(raw.blobs.size).toBe(2)
  expect(errors).toEqual([])
})

test('cancelling a render keeps the draft, selection, history and original media intact', async ({
  page,
}) => {
  const errors = watch(page)
  const signal = await bursts(44100, 16, 444, 8, 24)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page).setInputFiles({
    name: 'Cancel.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from(await signal.wav.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  const before = await snapshot(page, false)
  await select(page)
  await button(page, 'Track pitch').click()
  await expect(button(page, 'Hard tuning')).toBeEnabled()
  await button(page, 'Hard tuning').click()
  await button(page, 'Correct pitch').click()
  await button(page, 'Cancel').click()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(button(page, 'Correct pitch')).toBeEnabled()
  await expect(check(page, 'Correct note 1')).toBeChecked()
  const after = await snapshot(page, false)
  expect(after.project).toEqual(before.project)
  expect(after.blobs.size).toBe(1)
  expect(errors).toEqual([])
})

test('a shared edge inside a continuous hold changes duration without an artificial dip', async ({
  page,
}) => {
  const errors = watch(page)
  const signal = await bursts(48000, 3, 444, 1)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page).setInputFiles({
    name: 'Continuous.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from(await signal.wav.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.busy')).toHaveCount(0)
  await saved(page)
  await page.locator('.clip').first().click()
  await select(page)
  await button(page, 'Track pitch').click()
  await expect(page.locator('.ve-block')).toHaveCount(1)
  await note(page, 0).click()
  await button(page, 'Split at center').click()
  await expect(page.locator('.ve-block')).toHaveCount(2)
  await drag(page, note(page, 0).locator('[data-edge=end]'), 38, 0)
  const boundary = Number(await number(page, 'Note end').inputValue())
  await button(page, 'Next note').click()
  expect(Number(await number(page, 'Note start').inputValue())).toBeCloseTo(boundary, 2)
  await button(page, 'Correct pitch').click()
  await expect(button(page, 'Reopen edits from original')).toBeVisible()
  const result = await snapshot(page)
  const clip = audio(result.project)
  const samples = (await decodePcm(result.blobs.get(clip.assetId)!)).pcm.channels[0]
  const edge = clip.vocalEdit!.notes[0].outEnd
  expect(edge).toBeGreaterThan(1.55 * RATE)
  let minimum = 1
  for (let pos = edge - 1920; pos < edge + 1920; pos += 48) {
    let total = 0
    for (let j = pos; j < pos + 480; j++) total += samples[j] ** 2
    minimum = Math.min(minimum, Math.sqrt(total / 480))
  }
  expect(minimum).toBeGreaterThan(0.16)
  expect(errors).toEqual([])
})
