import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { pack, unpack } from '../../src/storage/archive'
import { head } from '../../src/domain'
import { cutFixture } from '../conform-fixture'
import { watch } from './support'
import { decodeDownload } from './signals'
const b = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function open(page: Page) {
  const errors = watch(page)
  const f = await cutFixture()
  const data = await pack(f.p, new Map([[f.asset.id, f.blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Edit.mixelry',
    buffer: Buffer.from(await data.arrayBuffer()),
    mimeType: 'application/octet-stream',
  })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Picture changes')
  await page.getByLabel('Search commands').press('Enter')
  await expect(page.getByRole('dialog', { name: 'Picture changes' })).toBeVisible()
  return { errors, f }
}
async function save(page: Page) {
  await b(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await b(page, 'Download full history').click()
  return (await unpack(new Blob([Uint8Array.from(readFileSync(await (await wait).path()))]))).project
}

test('CMX changes require a choice for repeated shots before creating a new branch and retaining the original on disk', async ({
  page,
  browserName,
}, info) => {
  const { errors, f } = await open(page)
  await page
    .getByLabel('Old EDL file')
    .setInputFiles({ name: 'old.edl', mimeType: 'text/plain', buffer: Buffer.from(f.previous) })
  await page.getByLabel('New EDL text').fill(f.next)
  await b(page, 'Compare cuts').click()
  await expect(page.getByText(/2 unresolved/)).toBeVisible()
  await expect(b(page, 'Create recut branch')).toBeDisabled()
  const selects = page.getByRole('combobox', { name: /^Old event for/ })
  await selects.nth(1).selectOption('2')
  await expect(b(page, 'Create recut branch')).toBeDisabled()
  await selects.nth(2).selectOption('2')
  await expect(page.getByText('Repeated · 1', { exact: true })).toBeVisible()
  await expect(page.getByText('Deleted · 2', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('cut-changes.png') })
  const wait = page.waitForEvent('download')
  await b(page, 'Download cut review').click()
  const report = JSON.parse(readFileSync(await (await wait).path(), 'utf8'))
  expect(report.deleted.map((x: { reel: string }) => x.reel)).toEqual(['A', 'C'])
  expect(report.unresolved).toBe(0)
  if (browserName !== 'webkit') {
    await b(page, 'Old audio').click()
    await expect(b(page, 'Stop preview')).toBeVisible()
    await b(page, 'New audio').click()
    await expect(b(page, 'New audio')).toHaveAttribute('aria-pressed', 'true')
    await b(page, 'Stop preview').click()
  }
  await b(page, 'Create recut branch').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  const next = await save(page)
  expect(head(next).branch).toBe('Alternate cut')
  expect(head(next).parent).toBe(f.p.head)
  const sheet = head(next).song.adr!
  expect(sheet.lines.map((l) => l.start)).toEqual([48480, 96480])
  expect(sheet.lines.map((l) => l.approved)).toEqual(sheet.lines.map((l) => l.takes[0].id))
  expect(sheet.spots?.map((s) => s.frame)).toEqual([48530, 96530])
  await b(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const result = page.waitForEvent('download')
  await b(page, 'Render mix').click()
  const out = info.outputPath('reconform.wav')
  await (await result).saveAs(out)
  const { frames, samples } = decodeDownload(out)
  expect(frames).toBe(240000)
  let largest = 0
  for (const [i, old] of [1, 2, 2, -1, 4].entries()) {
    for (let j = 0; j < 96000; j++) {
      const value = old >= 0 ? f.bytes.readInt16LE(44 + old * 192000 + 2 * j) / 32768 : 0
      largest = Math.max(largest, Math.abs(samples[i * 96000 + j] - value))
    }
  }
  expect(largest).toBe(0)
  await b(page, 'Done').click()
  await b(page, 'Undo').click()
  const before = await save(page)
  expect(before.head).toBe(f.p.head)
  expect(before.revisions.some((r) => r.id === next.head)).toBeTruthy()
  expect(errors).toEqual([])
})
test('invalid picture EDL is recoverable, timecode mode is explicit and review works at compact width', async ({
  page,
}, info) => {
  const { errors, f } = await open(page)
  await page.setViewportSize({ width: 390, height: 735 })
  await page.getByLabel('Old EDL text').fill(f.previous)
  await page.getByLabel('New EDL text').fill(f.next.replace(' V C ', ' V D 012 '))
  await b(page, 'Compare cuts').click()
  await expect(page.getByRole('alert')).toContainText('straight cuts')
  await page.getByLabel('New EDL text').fill(f.next)
  await b(page, 'Compare cuts').click()
  await expect(page.getByText(/2 unresolved/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await page.locator('.dialog-content').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(1)
  const results = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  await b(page, 'Close').click()
  expect((await save(page)).head).toBe(f.p.head)
  expect(errors).toEqual([])
})
