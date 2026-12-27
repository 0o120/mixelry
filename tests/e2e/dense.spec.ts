import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { watch } from './support'
import { wave, decodeDownload } from './signals'
import { newTrack, songTemplate, audioClip, newProject, head } from '../../src/domain'
import { pack } from '../../src/storage/archive'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'

async function fixture(spaced = false) {
  const bytes = wave(48000, 2, 805),
    id = createHash('sha256').update(bytes).digest('hex')
  const asset = {
    id,
    name: 'Source.wav',
    frames: 96000,
    rate: 48000,
    channels: 2,
    codec: 'WAV',
    size: bytes.length,
    bits: 16,
  }
  const song = songTemplate(),
    t = newTrack('audio', 'Dense')
  for (let i = 0; i < (spaced ? 96 : 1500); i++)
    t.clips.push({
      ...audioClip(asset, i * (spaced ? 4800 : 64)),
      name: 'Piece ' + i,
      length: spaced ? 1920 : 64,
      offset: i * 64,
    })
  if (!spaced)
    t.automation = [
      {
        param: 'gainDb',
        points: Array.from({ length: 6001 }, (_, i) => ({ frame: i * 16, value: 0, curve: 0 })),
      },
    ]
  song.tracks.push(t)
  const project = { ...newProject(song), assets: { [id]: asset } }
  const file = await pack(project, new Map([[id, new Blob([bytes])]]), true)
  return {
    input: {
      name: 'Large.mixelry',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await file.arrayBuffer()),
    },
    bytes,
  }
}
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
test('short spaced cuts stay individually selectable, snap to the grid and stretch through the overview boundary', async ({
  page,
}) => {
  const errors = watch(page)
  const { input } = await fixture(true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(input)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const dense = page.getByRole('slider', { name: 'Dense · 96 visible clips' })
  await expect(dense).toBeVisible()
  await expect(page.locator('.clip')).toHaveCount(0)
  await dense.press('Home')
  for (let n = 2; n <= 4; n++) {
    await dense.press('Shift+ArrowRight')
    await expect(dense).toHaveAttribute('aria-valuenow', String(n))
  }
  await dense.press('Home')
  const area = (await dense.boundingBox())!
  // 92 px/sec in a fresh session. The 21st clip occupies pixels 184 to 187.68.
  const x = area.x + 186,
    y = area.y + area.height * 0.5
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 24, y, { steps: 4 })
  await expect(page.locator('.snap-line')).toHaveAttribute('data-snap-frame', '108000')
  await page.mouse.up()
  await expect(dense).toHaveAttribute('aria-valuetext', /Piece 20 .*108000 to 109920 frames/)
  await page.keyboard.press('Control+z')
  await expect(dense).toHaveAttribute('aria-valuetext', /Piece 20 .*96000 to 97920 frames/)
  await btn(page, 'Toggle snapping').click()
  await page.keyboard.down('Control')
  await page.mouse.move(x + 1, y)
  await page.mouse.down()
  await page.mouse.move(x + 6, y, { steps: 4 })
  await expect(page.locator('.stretch-hint')).toContainText('235.89%')
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.clip.selected')).toHaveAccessibleName(/Piece 20 .*96000 to 100529 frames/)
  await page.keyboard.press('Control+z')
  await expect(dense).toHaveAttribute('aria-valuetext', /Piece 20 .*96000 to 97920 frames/)
  await dense.press('Enter')
  const selected = page.locator('.clip.selected')
  await expect(selected).toHaveAccessibleName(/Piece 20 .*96000 to 97920 frames/)
  await expect(selected).toBeFocused()
  await expect(selected.locator('[data-grip="end"]')).toBeVisible()
  expect(errors).toEqual([])
})
test('dense view supports keyboard focus, exact zoom, point address, reload and unchanged full PCM', async ({
  page,
}, info) => {
  const errors = watch(page)
  const { input, bytes } = await fixture()
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[aria-label="Choose audio or project files"]').setInputFiles(input)
  const dense = page.locator('.dense-clips')
  await expect(dense).toHaveAccessibleName('Dense · 1500 visible clips')
  await expect(page.locator('.clip')).toHaveCount(0)
  await dense.press('Home')
  await dense.press('ArrowRight')
  await expect(dense).toHaveAttribute('aria-valuenow', '2')
  await dense.press('Enter')
  await expect(page.locator('.clip.selected')).toHaveAccessibleName(/Piece 1 · audio clip · 64 to 128 frames/)
  await btn(page, 'Fit song').click()
  await expect(dense).toBeVisible()
  await btn(page, 'Automation · Dense').click()
  const points = page.locator('.auto-point')
  await expect(points.first()).toBeAttached()
  expect(await points.count()).toBeLessThan(80)
  const jump = page.getByLabel('Select point by index')
  await jump.fill('3122')
  await jump.press('Enter')
  await expect(page.getByLabel('Point frame', { exact: true })).toHaveValue(String(3121 * 16))
  await points.and(page.locator('.picked')).first().press('ArrowUp')
  await expect(page.getByLabel('Point value', { exact: true })).toHaveValue('0.1')
  await btn(page, 'Undo').click()
  await expect(page.getByLabel('Point value', { exact: true })).toHaveValue('0')
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Save portable project').click()
  const archive = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const restored = readFileSync(await (await archive).path())
  const p = JSON.parse(restored.toString('utf8', 48, 48 + restored.readUInt32LE(12))).project as Project
  validateProject(p)
  expect(head(p).song.tracks[0].clips).toHaveLength(1500)
  expect(head(p).song.tracks[0].automation[0].points).toHaveLength(6001)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(dense).toBeVisible()
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('dense.wav')
  await (await event).saveAs(path)
  const { samples, frames } = decodeDownload(path)
  expect(frames).toBe(96000)
  expect(samples.every((v, i) => v === bytes.readInt16LE(44 + i * 2) / 32768)).toBe(true)
  expect(errors).toEqual([])
})
