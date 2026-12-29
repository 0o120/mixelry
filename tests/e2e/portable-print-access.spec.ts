import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { pack } from '../../src/storage/archive'
import { fixture } from '../portable-print-fixture'
import { watch } from './support'

test('portable print setup and review stay accessible at desktop and compact widths', async ({
  page,
}, info) => {
  const errors = watch(page)
  const source = await fixture(0.65, true)
  const session = await pack(source.project, source.blobs, true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Verify.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await session.arrayBuffer()),
  })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('Portable prints')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Portable prints' })
  await expect(dialog).toContainText('unknown-probe')
  async function audit(stage: string) {
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 740 : 768 })
      await page.evaluate(() => document.fonts.ready)
      await expect
        .poll(() => dialog.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath(stage + '-' + width + '.png') })
      const result = await new AxeBuilder({ page })
        .include('dialog')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual(
        [],
      )
    }
    await page.setViewportSize({ width: 1366, height: 768 })
  }
  await audit('setup')
  await dialog.getByLabel('Print the current sound with these bypasses or silent voices').check()
  await dialog.getByRole('button', { name: 'Render portable prints' }).click()
  await expect(dialog.locator('.pp-wave canvas')).toHaveCount(2)
  await audit('review')
  const pending = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Download portable prints' }).click()
  const output = readFileSync(await (await pending).path())
  await page.keyboard.press('Escape')
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Received.mixelry', mimeType: 'application/octet-stream', buffer: output })
  await expect(page.getByLabel('Project name', { exact: true })).toHaveValue('Device audit · Prints')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('Portable prints')
  await page.keyboard.press('Enter')
  await expect(dialog.locator('.pp-wave canvas')).toHaveCount(2)
  await audit('received')
  await dialog.getByRole('button', { name: 'Review editable source' }).click()
  await dialog.getByLabel('Copy Test microphone', { exact: true }).check()
  await audit('copies')
  expect(errors).toEqual([])
})
