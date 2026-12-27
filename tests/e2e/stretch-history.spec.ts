import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { wave, decodeDownload } from './signals'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const saved = (p: Page) =>
  expect(p.locator('.save-status')).toHaveText('Saved in this browser', { timeout: 35000 })

async function report(p: Page) {
  await p.getByTitle('Audio diagnostics', { exact: true }).click()
  await expect(p.getByRole('dialog', { name: 'Audio diagnostics' })).toBeVisible()
  const bytes = Number.parseFloat(await p.getByLabel('Decoded project audio', { exact: true }).innerText())
  const paged = Number(await p.getByLabel('Files read on demand', { exact: true }).innerText())
  await button(p, 'Close').click()
  return { decodedMiB: bytes, paged }
}
async function stretch(p: Page, length: number) {
  await button(p, 'Stretch selected clips').click()
  await p.getByLabel('Stretch units', { exact: true }).selectOption('seconds')
  await p.getByLabel('New clip length', { exact: true }).fill(String(length))
  await button(p, 'Apply stretch').click()
  await expect(p.locator('.clip')).toHaveAccessibleName(new RegExp('0 to ' + length * 48000 + ' frames'))
  await saved(p)
}
async function digest(p: Page, info: TestInfo, name: string, seconds: number) {
  await button(p, 'Export').click()
  await p.getByRole('combobox', { name: 'Bit depth', exact: true }).selectOption('32')
  const event = p.waitForEvent('download', { timeout: 60000 })
  await button(p, 'Render mix').click()
  const path = info.outputPath(name)
  await (await event).saveAs(path)
  const { frames, samples } = decodeDownload(path)
  await button(p, 'Done').click()
  expect(frames).toBe(seconds * 48000)
  expect(samples.some((s) => Math.abs(s) > 0.03)).toBe(true)
  return createHash('sha256').update(samples).digest('hex')
}
test('bounded repeated stretches keep old renders exact in playback, after undo, on reload and when remapped to pads', async ({
  page,
  browserName,
}, info) => {
  test.skip(!process.env.MX_PCM_PRESSURE, 'Sustained memory test, opt in with MX_PCM_PRESSURE=1')
  test.setTimeout(240000)
  const errors = watch(page)
  const source = info.outputPath('pressure.wav')
  writeFileSync(source, wave(48000, 96, 841))
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(source)
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await stretch(page, 112)
  const before = await digest(page, info, 'first.wav', 112)
  for (const length of [90, 108, 102, 120, 115]) await stretch(page, length)
  const last = await report(page)
  expect(last.decodedMiB).toBeLessThanOrEqual(192)
  expect(last.paged).toBeGreaterThanOrEqual(2)
  await page.reload()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 5520000 frames/, { timeout: 50000 })
  const reload = await report(page)
  expect(reload.decodedMiB).toBeLessThanOrEqual(192)
  expect(reload.paged).toBeGreaterThanOrEqual(2)
  for (let i = 0; i < 5; i++) await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 5376000 frames/)
  await saved(page)
  if (browserName !== 'webkit') {
    await button(page, 'Play').click()
    await expect
      .poll(() =>
        page
          .locator('.master-meter .meter')
          .evaluate((e) => Number((e as HTMLElement).style.getPropertyValue('--a'))),
      )
      .toBeGreaterThan(0.03)
    await button(page, 'Stop').click()
  }
  const after = await digest(page, info, 'undo.wav', 112)
  expect(after).toBe(before)
  await button(page, 'Clip editor').click()
  await button(page, 'Slice to pads').click()
  await expect(page.locator('.clip')).toHaveCount(2, { timeout: 15000 })
  await saved(page)
  console.log(JSON.stringify({ last, reload, before, after, reloadedSampler: await report(page) }))
  expect(errors).toEqual([])
})
