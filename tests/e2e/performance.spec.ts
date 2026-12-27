import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { validateProject } from '../../src/storage/validate'
import { watch } from './support'
import { signalFile, decodeDownload } from './signals'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const choose = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
async function playPanel(page: Page, instrument = false) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  if (instrument) await btn(page, 'Add instrument track').click()
  else await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  await choose(page, 'Launch grid').selectOption('beat')
  return errors
}
test('launch quantized cells, cancel scheduled replacement, capture editable audio into arrangement', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No AudioContext on this WebKit build.')
  const errors = await playPanel(page)
  for (const i of [1, 2]) {
    await page.getByTitle('Select Scene ' + i + ' · Pulse stereo', { exact: true }).click()
    await btn(page, 'Place selected clip').click()
  }
  const level = page.getByRole('spinbutton', { name: 'Cell gain' })
  await level.fill('-9')
  await level.press('Enter')
  await btn(page, 'Capture launches').click()
  await btn(page, 'Launch Scene 1').click()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
  await choose(page, 'Launch grid').selectOption('bar')
  await btn(page, 'Launch Scene 2').click()
  await expect(btn(page, 'Cancel launch')).toBeVisible()
  await btn(page, 'Cancel launch').click()
  await expect(page.locator('.live-slot.queued')).toHaveCount(0)
  await choose(page, 'Launch grid').selectOption('beat')
  await btn(page, 'Launch Scene 2').click()
  await expect(page.locator('.live-slot').nth(1)).toHaveClass(/sounding/)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-live.png' })
  await page.waitForTimeout(260)
  await btn(page, 'Stop').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  const labels = await page
    .locator('.clip')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  const first = labels.find((x) => x?.includes('· 0 to '))?.match(/0 to (\d+) frames/)
  expect(first).toBeTruthy()
  const boundary = +first![1]
  expect(boundary % 24000).toBe(0)
  await expect(page.locator('.clip-title').filter({ hasText: '-9.0 dB' })).toHaveCount(1)
  await btn(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(3)
  await btn(page, 'Export').click()
  await choose(page, 'Bit depth').selectOption('32')
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const file = info.outputPath('launch.wav')
  await (await event).saveAs(file)
  const print = decodeDownload(file),
    source = decodeDownload(signalFile('Pulse stereo.flac'))
  let diff = 0
  for (let i = 0; i < 4096; i++)
    diff = Math.max(diff, Math.abs(print.samples[boundary * 2 + i] - source.samples[i] * 10 ** (-9 / 20)))
  expect(diff).toBeLessThan(1e-6)
  expect(errors).toEqual([])
})
test('record exact beat-sized internal output straight into an empty live cell', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No AudioContext on this WebKit build.')
  const errors = await playPanel(page)
  await page.getByTitle('Select Scene 1 · Pulse stereo', { exact: true }).click()
  await btn(page, 'Input settings').click()
  await choose(page, 'Record from').selectOption('master')
  await btn(page, 'Close').click()
  await btn(page, 'Record cell').click()
  await expect(btn(page, 'Finish cell recording')).toBeVisible()
  await page.waitForTimeout(650)
  await btn(page, 'Finish cell recording').click()
  await expect(btn(page, 'Launch Scene 1 · Pulse stereo')).toBeVisible()
  await btn(page, 'Stop').click()
  await expect(page.locator('.asset')).toHaveCount(2)
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.toast')).toContainText('Take saved')
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(page.getByRole('alert')).toHaveCount(0)
  const proof = await page.locator('.toast').textContent()
  const frames = Number(proof?.match(/([0-9,]+) frames/)?.[1]?.replaceAll(',', ''))
  expect(frames).toBeGreaterThan(0)
  expect(frames % 24000).toBe(0)
  await btn(page, 'Save portable project').click()
  const archived = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await archived).path())
  const p = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(p)
  const stored = head(p).song.liveSets![0].scenes[0].cells[0].clips[0]
  expect(stored.length).toBe(frames)
  if (stored.kind !== 'audio') throw Error('The captured slot needs the recorded audio source.')
  expect(p.assets[stored.assetId].frames).toBe(frames)
  expect(p.assets[stored.assetId].incomplete).toBe(false)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await btn(page, 'Performance').click()
  await expect(btn(page, 'Launch Scene 1 · Pulse stereo')).toBeVisible()
  expect(errors).toEqual([])
})
test('record a touch note into a live slot without a device, overdub, and launch', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No AudioContext on this WebKit build.')
  const errors = await playPanel(page, true)
  await page.getByTitle('Select Scene 1 · Prism 1', { exact: true }).click()
  for (let i = 0; i < 2; i++) {
    if (i) await page.getByLabel('Overdub as layer').check()
    await btn(page, 'Record cell').click()
    await expect(btn(page, 'Finish cell recording')).toBeVisible()
    await page.waitForTimeout(735)
    await page.getByTitle('Play cell C4', { exact: true }).click()
    await page.waitForTimeout(220)
    await btn(page, 'Finish cell recording').click()
    await expect(btn(page, 'Record cell')).toBeVisible()
    await expect(btn(page, 'Launch Scene 1 · Prism 1')).toBeVisible()
  }
  await expect(choose(page, 'Cell layer').locator('option')).toHaveCount(2)
  await btn(page, 'Stop').click()
  await btn(page, 'Return to start').click()
  await btn(page, 'Launch Scene 1').click()
  await expect
    .poll(
      () =>
        page
          .locator('.master-meter .meter')
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
      { intervals: [25, 25, 40] },
    )
    .toBeGreaterThan(0.1)
  await btn(page, 'Stop').click()
  expect(errors).toEqual([])
})
