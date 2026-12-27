import { test, expect } from '@playwright/test'
import { decodeDownload } from './signals'
import { watch } from './support'

test('denial, retry, count in, journal and place dry input at exact frame', async ({
  page,
  context,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'Chrome and Edge fake device permissions')
  const errors = watch(page)
  await context.grantPermissions([])
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add audio track', exact: true }).click()
  await page.getByRole('button', { name: 'Arm Audio 1', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('permission was denied')
  await context.grantPermissions(['microphone'])
  await page.getByRole('button', { name: 'Connect input' }).click()
  await expect(page.getByLabel('Monitor through headphones')).not.toBeChecked()
  const select = page.getByLabel('Input device')
  await expect(page.getByLabel('Monitor through headphones')).toBeVisible()
  await expect.poll(() => select.locator('option').count()).toBeGreaterThan(1)
  await select.selectOption({ index: 1 })
  await expect(page.getByLabel('Monitor through headphones')).toBeVisible()
  await page.getByRole('combobox', { name: 'Count-in', exact: true }).selectOption('1')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('.position').click()
  const position = page.getByRole('spinbutton', { name: 'Playhead frame' })
  await position.fill('12001')
  await position.press('Enter')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('#clock')).toHaveText('00:00.250')
  await page.getByRole('button', { name: 'Record', exact: true }).first().click()
  await expect(page.locator('#transport-state')).toHaveText('Count-in')
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.clip')).toHaveAccessibleName(/12001 to/)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.toast')).toContainText('Take saved')
  await page.getByRole('button', { name: 'Disarm Audio 1' }).click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.clip')).toHaveAccessibleName(/12001 to/)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const event = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Render mix', exact: true }).click()
  const wav = await event
  const path = 'artifacts/' + info.project.name + '-take.wav'
  await wav.saveAs(path)
  const { samples, frames } = decodeDownload(path)
  expect(frames).toBeGreaterThan(40000)
  expect(samples.subarray(0, 12001 * 2).every((x) => x === 0)).toBe(true)
  const active = samples.subarray(12001 * 2)
  expect(active.some((v) => Math.abs(v) > 0.02)).toBe(true)
  console.log(
    'Dry take frames',
    frames - 12001,
    'non-silent samples',
    active.reduce((n, x) => n + (Math.abs(x) > 0.001 ? 1 : 0), 0),
  )
  expect(errors).toEqual([])
})
