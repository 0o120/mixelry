import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { wave } from './signals'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
function upload(name: string, bytes: Buffer) {
  return { name, mimeType: 'audio/wav', buffer: bytes }
}
test('mixed-rate analysis view, correlated shift proof, undo, manual and spectral repairs', async ({
  page,
}, info) => {
  const errors = watch(page)
  const buf = wave(48000, 4, 47)
  const other = Buffer.from(buf)
  let seed = 671
  for (let i = 0; i < 192000; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0
    const sample = Math.trunc((seed / 2147483648 - 1) * 12000)
    buf.writeInt16LE(sample, 44 + i * 4)
    buf.writeInt16LE(-sample, 46 + i * 4)
  }
  const lag = 4321
  other.fill(0, 44)
  for (let i = lag; i < 192000; i++) {
    const point = buf.readInt16LE(44 + (i - lag) * 4)
    other.writeInt16LE(-point, 44 + i * 4)
    other.writeInt16LE(point, 46 + i * 4)
  }
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles([upload('Target.wav', other), upload('Reference.wav', buf)])
  await expect(page.locator('.clip')).toHaveCount(2)
  await btn(page, 'Analysis').click()
  await expect(page.locator('.spectral-tile canvas')).toBeVisible()
  await expect
    .poll(() => page.locator('.spectral-tile canvas').evaluate((el) => (el as HTMLCanvasElement).width))
    .toBeGreaterThan(480)
  await page.getByRole('combobox', { name: 'FFT size' }).selectOption('1024')
  await page.getByRole('combobox', { name: 'Window', exact: true }).selectOption('Blackman')
  await expect(page.getByText('Analyzing…')).toHaveCount(0)
  const region = (await page.locator('.spectral-tile').boundingBox())!
  await page.mouse.move(region.x + 50, region.y + 45)
  await page.mouse.down()
  await page.mouse.move(region.x + 224, region.y + 129, { steps: 7 })
  await page.mouse.up()
  await expect(page.locator('.frequency-box')).toBeVisible()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-spectrum.png' })
  await btn(page, 'Apply repair').click()
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  await btn(page, 'Undo').click()
  await btn(page, 'Align analysis').click()
  await btn(page, 'Measure alignment').click()
  await expect(page.locator('.sync-editor')).toContainText('Consistent timing')
  await expect(page.locator('.sync-editor')).toContainText('4321.00 fr')
  await expect(page.locator('.sync-editor')).toContainText('Opposite')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-align.png' })
  await btn(page, 'Apply alignment').click()
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/0 to 187679/)
  await btn(page, 'Clip editor').click()
  await expect(page.getByRole('spinbutton', { name: 'Source offset' })).toHaveValue('4321')
  await btn(page, 'Undo').click()
  await expect(page.getByRole('spinbutton', { name: 'Source offset' })).toHaveValue('0')
  expect(errors).toEqual([])
})
test('monophonic tuning, extraction, rhythm tools and full program measurement', async ({ page }, info) => {
  const errors = watch(page)
  const buf = wave(48000, 5, 47, 1)
  for (let i = 0; i < 240000; i++)
    buf.writeInt16LE(Math.trunc(6400 * Math.sin((2 * Math.PI * i * 444) / 48000)), 44 + 2 * i)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(upload('Test oscillator.wav', buf))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Analysis').click()
  await btn(page, 'Master analysis').click()
  await btn(page, 'Measure full mix').click()
  await expect(page.locator('.master-analysis .readings')).toContainText('LUFS')
  if (info.project.name !== 'webkit') {
    await btn(page, 'Play').click()
    await expect(page.locator('.master-analysis output')).toContainText('444.0 Hz')
    await page.screenshot({ path: 'artifacts/' + info.project.name + '-scopes.png' })
    await btn(page, 'Stop').click()
  }
  await btn(page, 'Pitch analysis').click()
  await btn(page, 'Track pitch').click()
  await expect(page.locator('.pitch-notes')).toContainText('A4')
  await page.getByRole('checkbox', { name: 'Correct note 1', exact: true }).check()
  await btn(page, 'Correct pitch').click()
  await expect(page.locator('.asset')).toHaveCount(2)
  await btn(page, 'Track pitch').click()
  await btn(page, 'Extract MIDI').click()
  await expect(page.locator('.note').first()).toBeVisible()
  await expect(btn(page, 'Mute Test oscillator · pitch')).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})
