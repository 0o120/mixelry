import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { wave, decodeDownload } from './signals'
import { watch } from './support'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function panel(page: Page) {
  await page.keyboard.press('Control+k')
  await button(page, 'Command sequences').click()
  await expect(page.getByRole('dialog', { name: 'Command sequences' })).toBeVisible()
}
async function project(page: Page) {
  await button(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const bytes = readFileSync(await (await wait).path())
  return JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
}

test('one bound action isolates the exact time range, prints the correct PCM, and undoes all operations together', async ({
  page,
}, info) => {
  const errors = watch(page)
  const input = wave(48000, 1)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Test.wav', buffer: input, mimeType: 'audio/wav' })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('.clip-title').first().click()
  await page.locator('.position').click()
  for (const [field, n] of [
    ['Selection start', '1234'],
    ['Selection end', '28765'],
  ]) {
    const spin = page.getByRole('spinbutton', { name: field, exact: true })
    await spin.fill(n)
    await spin.press('Tab')
  }
  await button(page, 'Close').click()
  await panel(page)
  await page.getByLabel('Command name').fill('Tame a breath')
  const keys = page.getByLabel('Sequence shortcut')
  await keys.press('Control+z')
  await expect(page.getByRole('alert')).toContainText('already runs')
  await expect(button(page, 'Save sequence')).toBeDisabled()
  await keys.press('Space')
  await expect(page.getByRole('alert')).toContainText('Play or pause')
  await keys.press('F8')
  await expect(page.getByText('1 clip · 2 cuts')).toBeVisible()
  await button(page, 'Add step').click()
  await page.getByLabel('Step 3', { exact: true }).selectOption('reverse')
  await button(page, 'Move step 3 up').click()
  await expect(page.getByLabel('Step 2', { exact: true })).toHaveValue('reverse')
  await button(page, 'Remove step 2').click()
  await page.getByRole('spinbutton', { name: 'Step 1 dB' }).fill('-6')
  await page.getByRole('spinbutton', { name: 'Step 1 dB' }).press('Tab')
  await page.screenshot({ path: info.outputPath('sequence.png') })
  await button(page, 'Save sequence').click()
  await expect(page.getByText(/Saved in this browser. Run by name/)).toBeVisible()
  await button(page, 'Close').click()
  await page.keyboard.press('F8')
  await expect(page.locator('.clip')).toHaveCount(3)
  const saved = await project(page)
  const now = head(saved)
  expect(now.label).toBe('Tame a breath')
  const clips = now.song.tracks[0].clips
  expect(clips.map((c) => [c.start, c.length, c.gainDb, c.fadeIn, c.fadeOut])).toEqual([
    [0, 1234, 0, 0, 0],
    [1234, 27531, -6, 240, 240],
    [28765, 19235, 0, 0, 0],
  ])
  await button(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const down = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const path = info.outputPath('phrase.wav')
  await (await down).saveAs(path)
  const result = decodeDownload(path)
  expect(result.frames).toBe(48000)
  let maxError = 0
  for (let i = 0; i < 48000; i++) {
    if ((i >= 1234 && i < 1474) || (i >= 28525 && i < 28765)) continue
    const gain = i >= 1234 && i < 28765 ? Math.pow(10, -6 / 20) : 1
    for (let c = 0; c < 2; c++) {
      const ref = (input.readInt16LE(44 + 4 * i + 2 * c) / 32768) * gain
      maxError = Math.max(maxError, Math.abs(result.samples[2 * i + c] - ref))
    }
  }
  expect(maxError).toBeLessThan(1e-7)
  await button(page, 'Done').click()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(1)
  const old = await project(page)
  expect(old.head).toBe(now.parent)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Tame a breath')
  await expect(page.locator('.command-list button')).toHaveText(['Tame a breathF8'])
  await button(page, 'Close').click()
  await page.getByRole('textbox', { name: 'Track name 1' }).press('F8')
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})
test('compact command sequence editor validates stored data, scopes an edit and releases the key on removal', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.addInitScript(() =>
    localStorage.setItem(
      'mixelry:commandSequences',
      JSON.stringify([{ id: 'op', name: 'bad', scope: 'clips', steps: [{ op: 'network' }] }]),
    ),
  )
  await page.setViewportSize({ width: 390, height: 730 })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await panel(page)
  await expect(page.getByLabel('Choose sequence').locator('option')).toHaveCount(1)
  await expect(button(page, 'Run sequence')).toBeDisabled()
  await page.getByLabel('Sequence shortcut').press('F8')
  await page.getByLabel('Sequence scope').selectOption('clips')
  await page.screenshot({ path: info.outputPath('compact.png') })
  const dialog = page.locator('.dialog-content')
  expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await button(page, 'Save sequence').click()
  await button(page, 'Delete sequence').click()
  await expect(page.getByText('Sequence removed.')).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mixelry:keymap')!))).toEqual({})
  expect(errors).toEqual([])
})
