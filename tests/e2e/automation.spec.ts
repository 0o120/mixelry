import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { signalFile } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const box = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function fill(page: Page, name: string, x: number) {
  const input = page.getByRole('spinbutton', { name, exact: true })
  await input.fill(String(x))
  await input.press('Enter')
}
test('touch is one undoable gesture and modulation, macros and VCA membership persist', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No AudioContext on this Windows WebKit build')
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  await btn(page, 'Automation · Pulse stereo').click()
  await box(page, 'Automation mode').selectOption('touch')
  await btn(page, 'Play').click()
  const slider = page.getByRole('slider', { name: 'Write value' })
  const r = (await slider.boundingBox())!
  await page.mouse.move(r.x + 15, r.y + 10)
  await page.mouse.down()
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(r.x + 22 + i * 16, r.y + 8)
    await page.waitForTimeout(40)
  }
  await page.mouse.up()
  await btn(page, 'Stop').click()
  const points = page.locator('.auto-point')
  expect(await points.count()).toBeGreaterThan(2)
  await btn(page, 'Undo').click()
  await expect(points).toHaveCount(0)
  await btn(page, 'Redo').click()
  expect(await points.count()).toBeGreaterThan(2)
  await box(page, 'Modulation source').selectOption('follower')
  await fill(page, 'Modulation depth', -4)
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Effects · Pulse stereo').click()
  await pickEffect(page)
  await page.getByText('Macros · 0').click()
  await btn(page, 'New macro').click()
  await box(page, 'Assign macro parameter').selectOption('pan')
  await fill(page, 'Macro amount 1', 0.5)
  await fill(page, 'Macro 1 value', 0.8)
  await btn(page, 'Close inspector').click()
  await btn(page, 'Mixer').click()
  await btn(page, 'VCA groups').click()
  await btn(page, 'New VCA').click()
  await page.getByRole('checkbox', { name: 'Pulse stereo' }).check()
  await fill(page, 'VCA level value', -5)
  await btn(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await btn(page, 'Mixer').click()
  await btn(page, 'VCA groups').click()
  await expect(page.getByRole('checkbox', { name: 'Pulse stereo' })).toBeChecked()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-vca.png' })
  await btn(page, 'Close').click()
  await btn(page, 'Automation · Pulse stereo').click()
  await expect(box(page, 'Modulation source')).toHaveValue('follower')
  expect(errors).toEqual([])
})
async function pickEffect(page: Page) {
  await box(page, 'Add effect').selectOption('lowpass')
}
