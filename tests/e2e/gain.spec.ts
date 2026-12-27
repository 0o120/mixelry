import { test, expect, type Page, type Locator } from '@playwright/test'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'
import { head } from '../../src/domain'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'
import { readFileSync } from 'node:fs'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function load(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(p.locator('.clip')).toHaveCount(1)
  return errors
}
async function drag(p: Page, el: Locator, dx: number, dy: number, cancel = false, fine = false) {
  const r = (await el.boundingBox())!
  const x = r.x + r.width * 0.5,
    y = r.y + r.height * 0.5
  if (fine) await p.keyboard.down('Shift')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y + dy, { steps: 9 })
  if (cancel) await p.keyboard.press('Escape')
  await p.mouse.up()
  if (fine) await p.keyboard.up('Shift')
}
async function save(p: Page) {
  await btn(p, 'Save portable project').click()
  const wait = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await wait).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(project)
  return project
}
test('both fade handles and the inline gain editor match the independently calculated envelope at every rendered sample', async ({
  page,
}, info) => {
  const errors = await load(page)
  const clip = page.locator('.clip')
  await clip.hover()
  await drag(page, clip.locator('[data-grip=in]'), 72, 0)
  await clip.hover()
  await drag(page, clip.locator('[data-grip=out]'), -96, 0)
  await btn(page, 'Clip editor').click()
  await page.getByRole('combobox', { name: 'Shape', exact: true }).selectOption('smooth')
  const fi = Number(await page.getByLabel('Fade in', { exact: true }).inputValue())
  const fo = Number(await page.getByLabel('Fade out', { exact: true }).inputValue())
  expect(fi).toBeGreaterThan(4000)
  expect(fo).toBeGreaterThan(fi)
  await btn(page, 'Clip gain envelopes').click()
  const overlay = page.locator('.inline-gain.editing')
  const bounds = (await overlay.boundingBox())!
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  const points = overlay.locator('.gain-handle')
  await expect(points).toHaveCount(3)
  const center = points.nth(1)
  const original = await center.getAttribute('aria-label')
  await drag(page, center, 54, 5, true)
  await expect(center).toHaveAttribute('aria-label', original!)
  await center.press('ArrowUp')
  await expect(center).not.toHaveAttribute('aria-label', original!)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-clipgain.png' })
  const project = await save(page)
  const c = head(project).song.tracks[0].clips[0]
  expect(c.fadeIn).toBe(fi)
  expect(c.fadeOut).toBe(fo)
  expect(c.fadeShape).toBe('smooth')
  const list = c.automation![0].points
  expect(list.map((p) => p.frame)).toEqual([0, 72000, 144000])
  expect(list[1].value).toBeLessThan(-12)
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const job = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('gain.wav')
  await (await job).saveAs(path)
  const source = decodeDownload(signalFile('Pulse stereo.flac')).samples
  const { samples, frames } = decodeDownload(path)
  expect(frames).toBe(144000)
  const smooth = (x: number) => x * x * (3 - 2 * x)
  let worst = 0
  for (let i = 0; i < frames; i++) {
    const db = list[1].value * (1 - Math.abs(i - 72000) / 72000)
    const k = 10 ** (db / 20) * smooth(Math.min(1, i / fi)) * smooth(Math.min(1, (frames - i) / fo))
    for (let ch = 0; ch < 2; ch++)
      worst = Math.max(worst, Math.abs(samples[2 * i + ch] - source[2 * i + ch] * k))
  }
  expect(worst).toBeLessThan(2e-7)
  console.log('Inline peak error', worst)
  expect(errors).toEqual([])
})
test('Shift permits exact fine fader placement and Escape cancels the complete gesture', async ({ page }) => {
  const errors = await load(page)
  await btn(page, 'Effects · Pulse stereo').click()
  const slider = page.getByRole('slider', { name: 'Gain Pulse stereo', exact: true })
  const field = page.getByLabel('Gain Pulse stereo value', { exact: true })
  const size = (await slider.boundingBox())!.width
  await drag(page, slider, -size * 0.25, 0, true, true)
  await expect(field).toHaveValue('0')
  await drag(page, slider, -size * 0.25, 0, false, true)
  expect(Math.abs(Number(await field.inputValue()) + 1.8)).toBeLessThan(0.11)
  await btn(page, 'Undo').click()
  await expect(field).toHaveValue('0')
  expect(errors).toEqual([])
})
