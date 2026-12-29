import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { wave } from './signals'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const choose = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
const cue = (p: Page, i: number) => p.locator('.show-list button').nth(i)
async function start(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'Performance').click()
  await btn(page, 'Show setlist').click()
  return errors
}
async function fill(page: Page, name: string, text: string) {
  const el = page.getByLabel(name, { exact: true })
  await el.fill(text)
  await el.press('Tab')
}
async function add(page: Page, i: number, duration: number) {
  await page
    .getByLabel('Show backing file')
    .setInputFiles({ name: 'Stage ' + i + '.wav', mimeType: 'audio/wav', buffer: wave(48000, duration, i) })
  await expect(cue(page, i - 1)).toContainText('Stage ' + i)
}
test('stage rehearsal follows three tempo maps, respects holds, and returns to the original transport', async ({
  page,
  browserName,
}, info) => {
  const errors = await start(page)
  for (let i = 1; i <= 3; i++) {
    await add(page, i, 2)
    await fill(page, 'Cue tempo', String(i * 31 + 52))
    if (i < 3) await choose(page, 'After cue').selectOption('advance')
  }
  await fill(page, 'Stage notes', 'End on blackout')
  await cue(page, 0).click()
  await expect(page.getByText(/3 cues in this run/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('rehearse.png') })
  if (browserName !== 'webkit') {
    await btn(page, 'Start cue').click()
    for (let i = 1; i <= 3; i++) {
      await expect(page.locator('.show-monitor strong')).toHaveText('Stage ' + i)
      await expect(page.locator('.show-monitor output')).toContainText(i * 31 + 52 + ' BPM')
    }
    await expect(page.getByText('Held after Stage 3.')).toBeVisible()
    await cue(page, 0).click()
    await choose(page, 'After cue').selectOption('hold')
    await btn(page, 'Start cue').click()
    await expect(page.getByText('Held after Stage 1.')).toBeVisible()
    await expect(cue(page, 1)).toHaveAttribute('aria-current', 'true')
  }
  await btn(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Show setlist')
  await page.getByLabel('Search commands').press('Enter')
  await expect(page.locator('.show-list button')).toHaveCount(3)
  await page.setViewportSize({ width: 390, height: 736 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await page.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  const axe = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  expect(errors).toEqual([])
})
test('shared stage rack, keyboard pause, manual advance and emergency stop release a held audition', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in this WebKit build')
  const errors = await start(page)
  for (let i = 1; i <= 2; i++) {
    await add(page, i, 5)
    await choose(page, 'Live instrument').selectOption({ index: 1 })
  }
  await cue(page, 0).click()
  await choose(page, 'After cue').selectOption('advance')
  await expect(page.getByText(/Release the instrument/)).toBeVisible()
  await page.getByRole('checkbox', { name: /Carry held/ }).check()
  await expect(page.getByText(/2 cues in this run/)).toBeVisible()
  await btn(page, 'Start cue').click()
  await expect(btn(page, 'Play key 1')).toBeVisible()
  await page.screenshot({ path: info.outputPath('live.png') })
  await btn(page, 'Play key 2').focus()
  await page.keyboard.down('Enter')
  await page.keyboard.press('Space')
  await page.keyboard.up('Enter')
  await expect(btn(page, 'Resume show')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(btn(page, 'Pause show')).toBeVisible()
  await page.keyboard.press('PageDown')
  await expect(page.locator('.show-monitor strong')).toHaveText('Stage 2')
  await btn(page, 'Play key 3').focus()
  await page.keyboard.down('Enter')
  await page.keyboard.press('Escape')
  await page.keyboard.up('Enter')
  await expect(page.getByRole('dialog', { name: 'Show setlist' })).toBeVisible()
  await expect(btn(page, 'Start cue')).toBeVisible()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await btn(page, 'Close').click()
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
