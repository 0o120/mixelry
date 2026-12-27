import { test, expect, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { wave, decodeDownload } from './signals'
import { watch } from './support'
import { head } from '../../src/domain'
import { unpack } from '../../src/storage/archive'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const clips = (p: Page) => p.locator('.clip')
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function project(p: Page) {
  await btn(p, 'Save portable project').click()
  const file = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await file).path())
  return unpack(new Blob([new Uint8Array(bytes)]))
}
async function setup(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const buffer = wave(48000, 2)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Loop input.wav', mimeType: 'audio/wav', buffer })
  await expect(clips(page)).toHaveCount(1)
  await saved(page)
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await btn(page, 'Zoom out').click()
  await btn(page, 'Zoom out').click()
  return { errors, buffer }
}
async function right(
  page: Page,
  fraction: number,
  mode: 'ctrl' | 'loop' | 'trim',
  ghosts = 0,
  abort = false,
) {
  const r = (await clips(page).first().boundingBox())!
  const x = r.x + r.width - 3,
    y = r.y + r.height * 0.7
  if (mode === 'ctrl') await page.keyboard.down('Control')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + r.width * fraction, y, { steps: 6 })
  if (mode === 'loop') {
    await expect(page.locator('.stretch-hint')).toContainText('Loop')
    await expect(page.locator('.loop-ghost')).toHaveCount(ghosts)
  }
  if (abort) await page.keyboard.press('Escape')
  await page.mouse.up()
  if (mode === 'ctrl') await page.keyboard.up('Control')
  await saved(page)
}
test('dragging past the physical end creates exact full and partial repeats, with visible preview, cancel and one-step undo', async ({
  page,
}, info) => {
  const { errors, buffer } = await setup(page)
  await right(page, 1.25, 'loop', 2, true)
  await expect(clips(page)).toHaveCount(1)
  await right(page, 1.25, 'loop', 2)
  await expect(clips(page)).toHaveCount(3)
  const { project: p, blobs } = await project(page)
  expect(blobs.size).toBe(1)
  const copies = head(p).song.tracks[0].clips
  expect(copies.map((c) => [c.start, c.length])).toEqual([
    [0, 96000],
    [96000, 96000],
    [192000, 24000],
  ])
  expect(copies[0].group).toBeTruthy()
  expect(copies[1].group).toBe(copies[0].group)
  expect(copies[2].group).toBeUndefined()
  await btn(page, 'Export').click()
  await page.getByLabel('Bit depth', { exact: true }).selectOption('32')
  const file = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const output = info.outputPath('repeated.wav')
  await (await file).saveAs(output)
  await btn(page, 'Done').click()
  const native = info.outputPath('native.wav')
  writeFileSync(native, buffer)
  const source = decodeDownload(native),
    render = decodeDownload(output)
  expect(render.frames).toBe(216000)
  expect(render.samples.every((v, i) => v === source.samples[i % source.samples.length])).toBe(true)
  await btn(page, 'Undo').click()
  await expect(clips(page)).toHaveCount(1)
  await btn(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await expect(clips(page)).toHaveCount(3)
  expect(errors).toEqual([])
})
test('split and stretch exposes the rest of the recording before repeating, with both changes in one undo', async ({
  page,
}) => {
  const { errors } = await setup(page)
  await page.locator('.position').click()
  const f = page.getByLabel('Playhead frame', { exact: true })
  await f.fill('48000')
  await f.press('Enter')
  await btn(page, 'Close').click()
  await page.keyboard.press('s')
  await page.keyboard.press('Delete')
  await expect(clips(page)).toHaveAccessibleName(/0 to 48000 frames/)
  await right(page, 0.5, 'ctrl')
  await expect(clips(page)).toHaveAccessibleName(/0 to 72000 frames/)
  await right(page, 1.333, 'loop', 1)
  await expect(clips(page)).toHaveCount(2)
  await expect(clips(page).first()).toHaveAccessibleName(/0 to 144000 frames/)
  await expect(clips(page).last()).toHaveAccessibleName(/144000 to 168000 frames/)
  const song = head((await project(page)).project).song
  const [a, b] = song.tracks[0].clips
  expect(a.kind === 'audio' && a.stretchSource?.length).toBe(96000)
  expect(a.kind === 'audio' && b.kind === 'audio' && a.assetId === b.assetId).toBe(true)
  await btn(page, 'Undo').click()
  await expect(clips(page)).toHaveAccessibleName(/0 to 72000 frames/)
  await btn(page, 'Studio settings').click()
  await page.getByRole('checkbox', { name: 'Repeat when dragging beyond the right edge of a clip' }).uncheck()
  await btn(page, 'Close').click()
  await right(page, 1.333, 'trim')
  await expect(clips(page)).toHaveAccessibleName(/0 to 144000 frames/)
  expect(errors).toEqual([])
})
test('Add one loop walks forward on a MIDI part, keeps note data linked and works across undo', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'Add note at cursor').click()
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Zoom out').click()
  await btn(page, 'Zoom out').click()
  await btn(page, 'Add one loop').click()
  await btn(page, 'Add one loop').click()
  await expect(clips(page)).toHaveCount(3)
  await saved(page)
  const list = head((await project(page)).project).song.tracks[0].clips
  expect(list.map((c) => c.start)).toEqual([0, 192000, 384000])
  expect(new Set(list.map((c) => c.group)).size).toBe(1)
  expect(list[0].group).toBeTruthy()
  expect(list.every((c) => c.kind === 'midi' && c.notes.length === 1 && c.notes[0].tick === 0)).toBe(true)
  await btn(page, 'Undo').click()
  await expect(clips(page)).toHaveCount(2)
  expect(errors).toEqual([])
})
