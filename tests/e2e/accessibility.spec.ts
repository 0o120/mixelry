import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { writeFileSync } from 'node:fs'
import { watch } from './support'
import { simulatedPorts } from './virtual-midi'
import { signalFile } from './signals'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const pick = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
test('secondary editors, device controls and project dialogs under reduced motion', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chrome', 'Additional axe-core sweep on the primary desktop browser')
  test.setTimeout(180000)
  const errors = watch(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await simulatedPorts(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  const checks: {
    name: string
    passes: number
    incomplete: string[]
    issues: { id: string; nodes: unknown[] }[]
  }[] = []
  const path = 'artifacts/editor-axe.json'
  async function inspect(name: string) {
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    checks.push({
      name,
      passes: result.passes.length,
      incomplete: result.incomplete.map((v) => v.id),
      issues: result.violations.map((v) => ({
        id: v.id,
        nodes: v.nodes
          .slice(0, 10)
          .map((n) => ({ selector: n.target, html: n.html, reason: n.failureSummary })),
      })),
    })
    writeFileSync(path, JSON.stringify(checks, null, 2))
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page
    .getByRole('navigation', { name: 'Project shortcuts' })
    .getByRole('button', { name: 'New' })
    .click()
  await expect(page.getByRole('dialog')).toHaveAccessibleName('New project')
  await inspect('project templates')
  await close()
  await page
    .locator('input[type=file]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  for (const name of ['Input and count-in', 'Studio settings', 'Versions', 'Save portable project']) {
    await button(page, name).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await inspect(name)
    await close()
  }
  await page.locator('.position').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await inspect('position')
  await close()
  await page.keyboard.press('Control+k')
  await button(page, 'Shortcuts').click()
  await inspect('key binding editor')
  await close()
  await button(page, 'Mixer').click()
  await button(page, 'Routing').click()
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Tracks and routing')
  await inspect('signal routing')
  await close()
  await button(page, 'Cue mix').click()
  await button(page, 'Create cue').click()
  await inspect('cue mix')
  await close()
  await button(page, 'Automation · Pulse stereo').click()
  await pick(page, 'Automation mode').selectOption('touch')
  await inspect('write automation')
  await pick(page, 'Automation mode').selectOption('read')
  await button(page, 'Performance').click()
  await button(page, 'Create live set').click()
  await page.getByTitle('Select Scene 1 · Pulse stereo', { exact: true }).click()
  await pick(page, 'Fill from track').selectOption({ index: 1 })
  await page.getByText(/Layer gain · 0 points/).click()
  await button(page, 'Add layer gain point').click()
  await inspect('performance cell')
  await button(page, 'Performance MIDI').click()
  await button(page, 'Enable MIDI').click()
  await pick(page, 'MIDI input').selectOption('test-input')
  await page.getByText('Incoming MIDI clock', { exact: true }).click()
  await inspect('clock and mapping')
  await close()
  await page.locator('.clip').first().dblclick()
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await inspect('audio editor')
  await button(page, 'Analysis').click()
  await inspect('analysis')
  await page.setViewportSize({ width: 834, height: 640 })
  await inspect('compact analysis')
  const found = checks.flatMap((c) => c.issues.map((v) => c.name + ' · ' + v.id))
  expect(errors).toEqual([])
  expect(found).toEqual([])
})
