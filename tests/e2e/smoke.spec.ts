import { test, expect } from '@playwright/test'
import { signalFile, decodeDownload } from './signals'

import { watch } from './support'
test('empty boot, true import, audio meter, autosave, decoded mix', async ({ page }, testInfo) => {
  const errors = watch(page)
  const webkit = testInfo.project.name === 'webkit'
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(false)
  expect(await page.evaluate(() => !!navigator.serviceWorker?.controller)).toBeFalsy()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: 'artifacts/' + testInfo.project.name + '-empty.png' })
  await page
    .locator('input[type=file]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.screenshot({ path: 'artifacts/' + testInfo.project.name + '-audio.png' })
  if (!webkit) {
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect
      .poll(() =>
        page
          .locator('.master-meter .meter')
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
      )
      .toBeGreaterThan(0.3)
    await expect(page.locator('#clock')).not.toHaveText('00:00.000')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
  }
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const waiting = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Render mix', exact: true }).click()
  const wav = await waiting
  const output = 'artifacts/' + testInfo.project.name + '-mix.wav'
  await wav.saveAs(output)
  const result = decodeDownload(output)
  expect(result.metadata.sample_rate).toBe('48000')
  expect(result.frames).toBe(192000)
  expect(result.samples[24000]).toBeGreaterThan(0.8)
  expect(errors).toEqual([])
})
