import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fontFixture, sfzFixture } from '../../scripts/media-pack-fixtures'
import { decodeDownload, wave } from './signals'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page) => page.locator('input[type=file]').first()
const packDialog = (page: Page) => page.getByRole('dialog', { name: 'Instrument packs' })
async function draw(page: Page) {
  const row = page.locator('.key-row').filter({ has: button(page, 'Play C4') })
  await expect(row).toBeInViewport()
  const rect = (await row.boundingBox())!
  await page.mouse.click(rect.x + 3, rect.y + 8)
  await expect(page.locator('.roll-grid .note')).toHaveCount(1)
}
async function print(page: Page, out: string) {
  await button(page, 'Export').click()
  await page.getByLabel('Bit depth').selectOption('32')
  const event = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  await (await event).saveAs(out)
  await button(page, 'Done').click()
  return decodeDownload(out).samples
}

test('SoundFont preset, velocity mapping, real sampled playback and a fresh-origin instrument pack', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const issues = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page).setInputFiles({
    name: 'Measurement.sf2',
    mimeType: 'application/octet-stream',
    buffer: fontFixture(),
  })
  const dialog = packDialog(page)
  await expect(dialog).toContainText('2 presets')
  await dialog.getByLabel('Find preset').fill('stereo')
  await expect(dialog.getByLabel('Bank preset')).toHaveValue('1')
  await dialog.getByLabel('Find preset').clear()
  await dialog.getByLabel('Bank preset').selectOption('0')
  await button(page, 'Map preset').click()
  await expect(dialog).toContainText('2 zones')
  await expect(dialog).toContainText('Generated signals')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-sf2.png' })
  await accessibleMedia(page, info)
  await button(page, 'Add instrument to project').click()
  await draw(page)
  const first = await print(page, info.outputPath('first.wav'))
  let energy = 0
  for (let i = 0; i < first.length; i += 2) {
    if (first[i] !== 0) throw new Error('Velocity layer leaked to the left channel.')
    energy += first[i + 1] ** 2
  }
  expect(energy).toBeGreaterThan(1)
  await button(page, 'Instruments').click()
  await button(page, 'Instrument packs').click()
  await button(page, 'Export current sampler').click()
  await expect(dialog.getByLabel('License or rights')).toHaveValue('Generated signals')
  await dialog.getByLabel('Pack name').fill('Velocity sample test')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-pack.png' })
  await accessibleMedia(page, info)
  const event = page.waitForEvent('download')
  await button(page, 'Export instrument pack').click()
  const file = await event
  expect(file.suggestedFilename()).toBe('Velocity sample test.mxpack')
  const buffer = readFileSync(await file.path())
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 768 } })
  try {
    const fresh = await context.newPage()
    const other = new URL(baseURL!)
    other.port = String(+other.port + 1)
    other.pathname = other.pathname === '/' ? '/mixelry/' : '/'
    const errors = watch(fresh)
    await fresh.goto(other.href)
    await expect(fresh.locator('.busy')).toHaveCount(0)
    await input(fresh).setInputFiles({ name: 'Copy.mxpack', mimeType: 'application/octet-stream', buffer })
    await expect(packDialog(fresh)).toContainText('Velocity sample test')
    await expect(packDialog(fresh)).toContainText('Generated signals')
    await button(fresh, 'Add instrument to project').click()
    await draw(fresh)
    const second = await print(fresh, info.outputPath('second.wav'))
    expect(second.length).toBe(first.length)
    expect(
      Buffer.compare(
        Buffer.from(first.buffer, first.byteOffset, first.byteLength),
        Buffer.from(second.buffer, second.byteOffset, second.byteLength),
      ),
    ).toBe(0)
    await expect(fresh.locator('.save-status')).toHaveText('Saved in this browser')
    await fresh.reload()
    await expect(fresh.locator('.clip')).toHaveCount(1)
    const damaged = Buffer.from(buffer)
    damaged[damaged.indexOf('RIFF') + 70] ^= 1
    await input(fresh).setInputFiles({
      name: 'Broken.mxpack',
      mimeType: 'application/octet-stream',
      buffer: damaged,
    })
    await expect(fresh.locator('.toast.warning')).toBeVisible()
    await expect(fresh.locator('.clip')).toHaveCount(1)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
  expect(issues).toEqual([])
})

test('SFZ resolves only chosen samples, rejects absent and unsafe names, and keeps one undoable import', async ({
  page,
}, info) => {
  const issues = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const definition = { name: 'Signal map.sfz', mimeType: 'text/plain', buffer: Buffer.from(sfzFixture) }
  await input(page).setInputFiles(definition)
  await expect(page.locator('.toast.warning')).toContainText('missing sample')
  await button(page, 'Dismiss').click()
  await input(page).setInputFiles({ ...definition, buffer: Buffer.from('<region> sample=../invalid.wav') })
  await expect(page.locator('.toast.warning')).toContainText('may not leave')
  await expect(page.locator('.clip')).toHaveCount(0)
  await button(page, 'Dismiss').click()
  await input(page).setInputFiles([
    definition,
    { name: 'Signal A.wav', mimeType: 'audio/wav', buffer: wave(48000, 0.2, 87, 1) },
    { name: 'Signal B.wav', mimeType: 'audio/wav', buffer: wave(44100, 0.2, 18, 1) },
  ])
  await expect(packDialog(page)).toContainText('2 samples · 3 zones')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-sfz.png' })
  await button(page, 'Add instrument to project').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.locator('.clip-title').click()
  await draw(page)
  const samples = await print(page, info.outputPath('sfz.wav'))
  expect(samples.some((x) => Math.abs(x) > 0.02)).toBe(true)
  expect(issues).toEqual([])
})
