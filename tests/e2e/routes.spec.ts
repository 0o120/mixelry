import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'
import AxeBuilder from '@axe-core/playwright'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const menu = (p: Page) => p.locator('.tracks-title').click()
async function bounce(p: Page, path: string) {
  await btn(p, 'Export').click()
  await p.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = p.waitForEvent('download')
  await btn(p, 'Render mix').click()
  await (await event).saveAs(path)
  await btn(p, 'Done').click()
  return decodeDownload(path).samples
}
test('unity submix, nested send and matrix editing preserve the original mix while rejecting feedback', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  const original = await bounce(page, info.outputPath('direct.wav'))
  await menu(page)
  await btn(page, 'Create bus view').click()
  await btn(page, 'Select visible sources').click()
  await page.getByLabel('Submix name').fill('Sources')
  await btn(page, 'Create submix').click()
  await expect(page.locator('.track-head')).toHaveCount(3)
  await btn(page, 'Close inspector').click()
  const next = await bounce(page, info.outputPath('via-submix.wav'))
  expect(next.length).toBe(original.length)
  expect(next.every((v, i) => v === original[i])).toBe(true)
  await menu(page)
  await btn(page, 'New effects return').click()
  await btn(page, 'Sends view').click()
  await btn(page, 'Sources to Return 1 · +').click()
  await expect(btn(page, 'Return 1 to Sources · Feedback blocked')).toBeDisabled()
  await btn(page, 'Pre-fader send').click()
  const level = page.getByLabel('Send level value')
  await level.fill('-7.5')
  await level.press('Enter')
  await expect(btn(page, 'Sources to Return 1 · Pre -7.5 dB')).toBeVisible()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-send-matrix.png' })
  if (info.project.name === 'chrome') {
    const audit = await new AxeBuilder({ page })
      .include('.wire-table')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  await btn(page, 'Signal flow view').click()
  const channel = page.getByLabel('Channel to trace')
  await channel.selectOption({ label: 'Sources' })
  await expect(page.locator('.wire-nodes.input .wire-node')).toHaveCount(2)
  await expect(page.locator('.wire-nodes.output .wire-node')).toHaveCount(2)
  await expect(page.locator('.wire-focus')).toContainText('Sources')
  await expect(page.locator('.wire-nodes.output')).toContainText('Pre · -7.5 dB')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-signal-flow.png' })
  await page.locator('.wire-nodes.output .wire-node').filter({ hasText: 'Return 1' }).click()
  await expect(page.locator('.wire-focus')).toContainText('Return 1')
  await btn(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await menu(page)
  await btn(page, 'Sends view').click()
  await btn(page, 'Sources to Return 1 · Pre -7.5 dB').click()
  await btn(page, 'Remove selected send').click()
  await expect(btn(page, 'Return 1 to Sources · +')).toBeEnabled()
  await btn(page, 'Close').click()
  const restored = await bounce(page, info.outputPath('restored.wav'))
  expect(restored.length).toBe(original.length)
  expect(restored.every((v, i) => v === original[i])).toBe(true)
  expect(errors).toEqual([])
})

test('mono summing, dual pan, width, pan law and trim survive UI edits and match all rendered samples', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  const open = async () => {
    await btn(page, 'Effects · Pulse stereo').click()
    const mode = page.getByRole('combobox', { name: 'Pan mode' })
    if (!(await mode.isVisible())) await page.getByText('Gain staging and stereo', { exact: true }).click()
  }
  const mode = page.getByRole('combobox', { name: 'Pan mode' })
  const law = page.getByRole('combobox', { name: 'Pan law' })
  const number = async (name: string, value: number) => {
    const input = page.getByRole('spinbutton', { name: name + ' value', exact: true })
    await input.fill(String(value))
    await input.press('Enter')
  }
  const source = decodeDownload(signalFile('Pulse stereo.wav')).samples
  async function verify(name: string, expected: (a: number, b: number) => number[]) {
    const out = await bounce(page, info.outputPath(name + '.wav'))
    expect(out.length).toBe(source.length)
    let error = 0
    for (let i = 0; i < out.length; i += 2) {
      const [l, r] = expected(source[i], source[i + 1])
      error = Math.max(error, Math.abs(out[i] - l), Math.abs(out[i + 1] - r))
    }
    expect(error).toBeLessThan(2e-7)
  }
  await open()
  await mode.selectOption('mono')
  await expect(law).toHaveValue('-3')
  await verify('mono', (a, b) => [((a + b) * Math.SQRT1_2) / 2, ((a + b) * Math.SQRT1_2) / 2])
  await mode.selectOption('dual')
  await number('Pan Pulse stereo', 1)
  await number('Right pan', -1)
  await verify('exchange', (a, b) => [b, a])
  await mode.selectOption('balance')
  await number('Width', 1.5)
  await number('Trim', -2)
  await law.selectOption('-4.5')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await open()
  await expect(mode).toHaveValue('balance')
  await expect(law).toHaveValue('-4.5')
  const control = 10 ** (-2 / 20) * Math.sqrt(Math.SQRT1_2 * 0.5)
  await verify('imaging', (a, b) => [(1.25 * a - 0.25 * b) * control, (1.25 * b - 0.25 * a) * control])
  await expect(page.getByRole('spinbutton', { name: 'Width value' })).toHaveValue('1.5')
  expect(errors).toEqual([])
})
