import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { writeFileSync } from 'node:fs'
import { watch } from './support'
import { signalFile } from './signals'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dimensions = [
  { width: 1366, height: 768, ratio: 1 },
  { width: 1920, height: 1080, ratio: 1 },
  { width: 2048, height: 1152, ratio: 2 },
  { width: 980, height: 728, ratio: 1.25 },
  { width: 768, height: 1024, ratio: 1.5 },
  { width: 414, height: 812, ratio: 2 },
]

test('keyboard, palette, shortcut conflicts and bounded context menus', async ({ page }) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const input = page.getByLabel('Project name', { exact: true })
  await input.click()
  await input.fill('')
  await input.pressSequentially('r l s 5')
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(page.locator('.lane-row')).toHaveCount(0)
  await input.press('Enter')
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('new audio track')
  await page.keyboard.press('Enter')
  await expect(page.locator('.lane-row')).toHaveCount(1)
  await page.keyboard.press('Control+k')
  await btn(page, 'Shortcuts').click()
  const filter = page.getByRole('searchbox', { name: 'Search commands' })
  await filter.fill('new audio track')
  const command = page.locator('.command-list button').first()
  await command.click()
  await command.press('s')
  await expect(page.getByRole('alert')).toContainText('already runs')
  await command.press('Control+Shift+9')
  await btn(page, 'Close').click()
  await page.keyboard.press('Control+Shift+9')
  await expect(page.locator('.lane-row')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.lane-row')).toHaveCount(2)
  await page.keyboard.press('Control+Shift+9')
  await expect(page.locator('.lane-row')).toHaveCount(3)
  const bounds = (await page.locator('.lanes').boundingBox())!
  await page.mouse.click(bounds.x + bounds.width - 15, bounds.y + bounds.height - 18, { button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const r = (await menu.boundingBox())!
  expect(r.y + r.height).toBeLessThanOrEqual(768)
  expect(r.x + r.width).toBeLessThanOrEqual(1366)
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.context-menu button:focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  expect(errors).toEqual([])
})
test('layout at desktop, high DPI, tablet and compact widths', async ({ browser, baseURL }, info) => {
  test.skip(
    info.project.name !== 'chrome' && info.project.name !== 'chromium',
    'DPR and size sweep on Chromium',
  )
  test.setTimeout(150000)
  for (const { width, height, ratio } of dimensions) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: ratio,
      acceptDownloads: true,
    })
    const errors = watch(page)
    try {
      await page.goto(baseURL!)
      await expect(page.locator('.busy')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      const name = 'artifacts/layout-' + width + '-' + ratio
      await page.screenshot({ path: name + '-empty.png', scale: 'css' })
      await page
        .locator('input[type=file]')
        .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
      await expect(page.locator('.clip')).toHaveCount(2)
      const first = page.locator('.clip').first()
      await expect(first).toBeInViewport()
      const scale = await first
        .locator('canvas')
        .evaluate((el) => (el as HTMLCanvasElement).width / el.getBoundingClientRect().width)
      expect(scale).toBeCloseTo(ratio, 1)
      await btn(page, 'Clip editor').click()
      await expect(page.getByRole('spinbutton', { name: 'Clip start', exact: true })).toBeVisible()
      await page.screenshot({ path: name + '-session.png', scale: 'css' })
      await btn(page, 'Mixer').click()
      await expect(page.locator('.console-channel.master')).toBeInViewport()
      await page.screenshot({ path: name + '-mixer.png', scale: 'css' })
      await btn(page, 'Export').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const rect = (await dialog.boundingBox())!
      expect(rect.x).toBeGreaterThanOrEqual(-1)
      expect(rect.y).toBeGreaterThanOrEqual(-1)
      expect(rect.y + rect.height).toBeLessThanOrEqual(height + 1)
      expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1)
      await page.screenshot({ path: name + '-export.png', scale: 'css' })
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      expect(errors).toEqual([])
    } finally {
      await page.close()
    }
  }
})
test('WCAG rule sweep across boot, populated timeline, mixer, instrument and export', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chrome' && info.project.name !== 'chromium', 'Axe rules on Chromium')
  test.setTimeout(150000)
  const errors = watch(page)
  const issues: { state: string; id: string; impact: unknown; items: unknown[] }[] = []
  async function check(state: string) {
    const report = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    for (const v of report.violations)
      issues.push({
        state,
        id: v.id,
        impact: v.impact,
        items: v.nodes.map((n) => ({ target: n.target, reason: n.failureSummary })),
      })
  }
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  await check('empty')
  await page
    .locator('input[type=file]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  await check('arrange')
  await btn(page, 'Mixer').click()
  await check('mixer')
  await btn(page, 'Add instrument track').click()
  await expect(btn(page, 'Open instrument')).toBeVisible()
  await check('roll')
  await btn(page, 'Open instrument').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await check('instrument')
  await btn(page, 'Close').click()
  await btn(page, 'Export').click()
  await expect(btn(page, 'Render mix')).toBeVisible()
  await check('export')
  writeFileSync('artifacts/' + info.project.name + '-axe.json', JSON.stringify(issues, null, 2))
  expect(errors).toEqual([])
  expect(issues.map((v) => v.state + ' ' + v.id)).toEqual([])
})
