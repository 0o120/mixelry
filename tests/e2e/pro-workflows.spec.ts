import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { signalFile } from './signals'
import { writeFileSync } from 'node:fs'

test('keyboard and accessible labels for the batch, sequence and track import dialogs at desktop and compact widths', async ({
  page,
}, info) => {
  test.setTimeout(180000)
  const errors = watch(page)
  const issues: { pane: string; rule: string; nodes: unknown[] }[] = []
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  async function check(pane: string) {
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 736 : 768 })
      await page.evaluate(() => document.fonts.ready)
      await expect
        .poll(() => dialog.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath(pane + '-' + width + '.png') })
      const report = await new AxeBuilder({ page })
        .include('dialog')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      for (const v of report.violations)
        issues.push({
          pane: pane + ' ' + width,
          rule: v.id,
          nodes: v.nodes.map((n) => ({ target: n.target, html: n.html, reason: n.failureSummary })),
        })
    }
    await page.setViewportSize({ width: 1366, height: 768 })
  }
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Drift check.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.keyboard.press('Control+k')
  await btn('Command sequences').click()
  await check('sequence')
  await btn('Save sequence').click()
  await check('sequence-saved')
  await btn('Close').click()
  await btn('Export').click()
  await btn('Batch export').click()
  await page.getByText('Filenames, handles and tails').click()
  await check('matrix')
  await btn('Save to queue').click()
  await check('queue')
  await btn('Edit Delivery 1').click()
  await check('matrix-saved')
  await btn('Close').click()
  await btn('Save portable project').click()
  const wait = page.waitForEvent('download')
  await btn('Download full history').click()
  const file = await wait
  await btn('Project menu').click()
  await btn('Import tracks').click()
  await check('choose-project')
  await page.getByLabel('Source project for track import').setInputFiles(await file.path())
  await page.getByRole('checkbox', { name: /^Import Drift check/ }).check()
  await check('track-import')
  await btn('Close').click()
  await page.locator('.clip').first().click()
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands', { exact: true }).fill('Separate source')
  await page.getByLabel('Search commands', { exact: true }).press('Enter')
  await expect(btn('Choose model files')).toBeVisible()
  if (await page.getByText('Offline runtime', { exact: true }).count())
    await page.getByText('Offline runtime', { exact: true }).click()
  await check('separate-select')
  await btn('Four parts · experimental').click()
  await check('separate-four')
  await btn('Close').click()
  writeFileSync(info.outputPath('issues.json'), JSON.stringify(issues, null, 2))
  expect(errors).toEqual([])
  expect(issues.map((i) => i.pane + ' ' + i.rule)).toEqual([])
})
