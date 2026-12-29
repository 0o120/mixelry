import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { wave } from './signals'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const search = (p: Page) => p.getByRole('searchbox', { name: 'Find a tool' })
async function viaKey(page: Page) {
  await page.keyboard.press('Control+k')
  await page
    .getByRole('dialog', { name: 'Command palette' })
    .getByRole('button', { name: 'Browse tools', exact: true })
    .click()
  await expect(search(page)).toBeFocused()
}
test('browse tasks, jump to selected drum timing, find stem separation and read the local guide', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Studio tools').click()
  await expect(search(page)).toBeFocused()
  await search(page).fill('stem')
  const first = page.locator('.tool-choices button').first()
  await expect(first).toContainText('Separate source')
  await expect(first).toBeDisabled()
  await search(page).press('Enter')
  await expect(page.getByRole('dialog', { name: 'Studio tools' })).toBeVisible()
  await button(page, 'Close').click()
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Time.wav', mimeType: 'audio/wav', buffer: wave(48000, 2) })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Studio tools').click()
  await page.screenshot({ path: info.outputPath('tools.png') })
  await search(page).fill('drum')
  await search(page).press('Enter')
  await expect(page.getByRole('region', { name: 'Grouped drum timing' })).toBeVisible()
  await button(page, 'Return to Beats').click()
  await viaKey(page)
  await search(page).fill('stem')
  await search(page).press('ArrowDown')
  await expect(page.locator('.tool-choices button').first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Separate source' })).toBeVisible()
  await button(page, 'Close').click()
  await viaKey(page)
  await button(page, 'Studio guide').click()
  await page.getByLabel('Find in guide').fill('Game asset package')
  await expect(page.locator('article.guide')).toContainText('Loop the selected range')
  expect(errors).toEqual([])
})
test('a keyboard launch at all target sizes leaves every workflow reachable and no clipped title controls', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [1024, 760],
    [844, 740],
    [768, 820],
    [390, 730],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height })
    for (const selector of ['.titlebar', '.transport']) {
      await expect
        .poll(() => page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth), {
          message: width + ' ' + selector,
        })
        .toBeLessThanOrEqual(1)
    }
    await viaKey(page)
    await button(page, 'Mix and deliver').click()
    await expect(page.locator('.tool-choices button')).toHaveCount(8)
    expect(
      await page.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
    if (width === 390 || width === 1366) {
      await page.screenshot({ path: info.outputPath('mix-' + width + '.png') })
      const result = await new AxeBuilder({ page })
        .include('dialog')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
    }
    await button(page, 'Picture').click()
    await page.locator('.tool-choices button').filter({ hasText: 'Picture changes' }).click()
    await expect(page.getByRole('dialog', { name: 'Picture changes' })).toBeVisible()
    await button(page, 'Close').click()
  }
  expect(errors).toEqual([])
})
