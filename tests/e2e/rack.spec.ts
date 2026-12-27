import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'
import AxeBuilder from '@axe-core/playwright'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const select = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
const inserts = (p: Page) => p.locator('.insert')
async function open(p: Page, url: string) {
  const errors = watch(p)
  await p.goto(url)
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.wav'))
  await expect(p.locator('.clip')).toHaveCount(1)
  await btn(p, 'Effects · Pulse stereo').click()
  return errors
}
async function edit(p: Page, name: string, value: string) {
  const field = p.getByLabel(name, { exact: true })
  await field.fill(value)
  await field.press('Enter')
}
async function render(p: Page) {
  await btn(p, 'Export').click()
  await select(p, 'Bit depth').selectOption('32')
  const download = p.waitForEvent('download')
  await btn(p, 'Render mix').click()
  const audio = decodeDownload(await (await download).path())
  await btn(p, 'Done').click()
  expect(audio.frames).toBeGreaterThanOrEqual(144000)
  expect(audio.samples.some((x) => Math.abs(x) > 0.0001)).toBe(true)
  return audio.samples
}
async function importRack(p: Page, bytes: Buffer) {
  const event = p.waitForEvent('filechooser')
  await btn(p, 'Import rack').click()
  await (await event).setFiles({ name: 'Settings.mxrack', mimeType: 'application/json', buffer: bytes })
}

test('ten inserts remain navigable and a fresh profile reproduces the parallel rack and macro print', async ({
  page,
  browser,
}, info) => {
  const errors = await open(page, './')
  const add = select(page, 'Add effect')
  for (const type of ['eq', 'highpass']) await add.selectOption(type)
  await page.getByLabel('Parallel with previous').check()
  for (const type of [
    'compressor',
    'lowShelf',
    'highShelf',
    'notch',
    'tremolo',
    'lowpass',
    'eq',
    'compressor',
  ])
    await add.selectOption(type)
  await expect(inserts(page)).toHaveCount(10)
  await expect(page.locator('.insert fieldset')).toHaveCount(1)
  await btn(page, 'Collapse all inserts').click()
  await expect(page.locator('.insert fieldset')).toHaveCount(0)
  await select(page, 'Jump to insert').selectOption({ index: 1 })
  const first = page.locator('.effect-label').first()
  await expect(first).toBeFocused()
  await first.press('Alt+ArrowDown')
  const names = async (p: Page) => p.locator('.effect-label span:last-child').allTextContents()
  expect((await names(page)).slice(0, 3)).toEqual(['Compressor', 'Parametric EQ', 'High-pass filter'])
  await expect(page.locator('.effect-label').nth(1)).toBeFocused()
  await btn(page, 'Undo').click()
  expect((await names(page)).slice(0, 2)).toEqual(['Parametric EQ', 'High-pass filter'])
  await btn(page, 'Redo').click()
  await select(page, 'Jump to insert').selectOption({ index: 3 })
  await expect(inserts(page).nth(2).getByLabel('Parallel with previous')).toBeChecked()
  await inserts(page).nth(2).getByRole('button', { name: 'Lock insert controls' }).click()
  await expect(inserts(page).nth(1).getByRole('button', { name: 'Move insert up' })).toBeDisabled()
  await page.getByText('Macros · 0', { exact: true }).click()
  await btn(page, 'New macro').click()
  await select(page, 'Assign macro parameter').selectOption({ label: '2 · Parametric EQ · Gain' })
  await edit(page, 'Macro label', 'Contour')
  await edit(page, 'Macro amount 1', '-8')
  await edit(page, 'Contour value', '.73')
  await page.getByText('Rack presets', { exact: true }).click()
  await page.getByLabel('Rack name', { exact: true }).fill('Layered image')
  await btn(page, 'Save rack').click()
  await expect(btn(page, 'Append rack Layered image')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search racks' }).fill('Contour')
  const event = page.waitForEvent('download')
  await btn(page, 'Download preset Layered image').click()
  const saved = await event
  expect(saved.suggestedFilename()).toBe('Layered image.mxrack')
  const bytes = readFileSync(await saved.path())
  const exported = JSON.parse(bytes.toString('utf8'))
  expect(exported.effects).toHaveLength(10)
  expect(exported.macros[0]).toMatchObject({
    name: 'Contour',
    value: 0.73,
    targets: [{ param: 'fx:insert-2:gain', amount: -8 }],
  })
  expect(exported.effects[2].parallel).toBe(exported.effects[1].parallel)
  expect(exported.effects[2].locked).toBe(true)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-rack.png' })
  if (info.project.name === 'chrome') {
    const report = await new AxeBuilder({ page })
      .include('.rack-presets')
      .include('.rack-navigation')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  const original = await render(page)
  const other = new URL(page.url())
  other.port = String(+other.port + 1)
  other.pathname = other.pathname === '/mixelry/' ? '/' : '/mixelry/'
  const next = await browser.newPage({ acceptDownloads: true })
  try {
    const issues = await open(next, other.href)
    await next.getByText('Rack presets', { exact: true }).click()
    await importRack(next, Buffer.from('{"format":"mixelry.rack","version":88}'))
    await expect(next.locator('.rack-presets [role=alert]')).toBeVisible()
    await expect(inserts(next)).toHaveCount(0)
    await importRack(next, bytes)
    await expect(btn(next, 'Append imported rack')).toBeVisible()
    await expect(inserts(next)).toHaveCount(0)
    await btn(next, 'Append imported rack').click()
    await expect(inserts(next)).toHaveCount(10)
    expect(await names(next)).toEqual(await names(page))
    await btn(next, 'Undo').click()
    await expect(inserts(next)).toHaveCount(0)
    await btn(next, 'Redo').click()
    await expect(inserts(next)).toHaveCount(10)
    await expect(next.locator('.save-status')).toHaveText('Saved in this browser')
    await next.reload()
    await expect(next.locator('.clip')).toHaveCount(1)
    const copy = await render(next)
    expect(copy.length).toBe(original.length)
    expect(copy.every((value, i) => value === original[i])).toBe(true)
    await btn(next, 'Effects · Pulse stereo').click()
    await next.getByText('Macros · 1', { exact: true }).click()
    await edit(next, 'Contour value', '0')
    const changed = await render(next)
    expect(changed.some((value, i) => Math.abs(value - original[i]) > 1e-5)).toBe(true)
    console.log('Portable 10-insert rack, exactly matching samples', copy.length)
    expect(issues).toEqual([])
  } finally {
    await next.close()
  }
  expect(errors).toEqual([])
})
