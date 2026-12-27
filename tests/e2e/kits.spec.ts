import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Instrument } from '../../src/model'
import { isDrumKit } from '../../src/library/drum-map'
import { kitDigests } from '../library-kit-fixture'
import { accessibleMedia } from '../../scripts/media-a11y'
import { watch } from './support'
import { decodeDownload } from './signals'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Local audio library' })
const bank = (page: Page, name: string) => page.locator('.kit-choice').filter({ hasText: name })
const pads = (page: Page) => page.getByRole('group', { name: 'Drum pads' }).getByRole('button')
async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await expect(panel(page)).toBeVisible()
}
async function ready(page: Page, name: string) {
  await expect(page.locator('.kit-title h3')).toHaveText(name)
  await expect(button(page, 'Create drum track')).toBeEnabled({ timeout: 20000 })
  await expect(pads(page)).toHaveCount(16)
  await expect(page.locator('.kit-wave')).toHaveCount(16)
}
async function manifest(bytes: Buffer) {
  const zip = new ZipReader(new BlobReader(new Blob([Uint8Array.from(bytes)])), { useWebWorkers: false })
  try {
    const entries = await zip.getEntries()
    const item = entries.find((e) => e.filename === 'manifest.json')
    if (!item || item.directory) throw new Error('Missing percussion manifest')
    const doc = JSON.parse(await item.getData(new TextWriter(), { checkSignature: true })) as {
      instrument: Instrument
      credit: { name: string; origin: string; license: string }
      samples: { id: string; size: number }[]
    }
    expect(isDrumKit(doc.instrument)).toBeTruthy()
    expect(doc.instrument.params.oneShot).toBe(1)
    expect(entries.length).toBe(doc.samples.length + 1)
    expect(doc.credit.license).toContain('Original mixelry percussion')
    const digest = createHash('sha256')
      .update(doc.instrument.zones!.map((z) => z.assetId).join(''))
      .digest('hex')
    expect(digest).toBe(kitDigests[doc.credit.name])
    return { ...doc, digest }
  } finally {
    await zip.close()
  }
}
async function download(page: Page) {
  const event = page.waitForEvent('download')
  await button(page, 'Download .mxpack').click()
  return readFileSync(await (await event).path())
}
async function printKick(page: Page, out: string) {
  await expect(page.getByLabel('Grid mode')).toHaveValue('drum')
  await expect(button(page, 'Play Kick')).toBeAttached()
  await expect(page.locator('.note')).toHaveCount(0)
  await button(page, 'Add note at cursor').click()
  await expect(page.locator('.note')).toHaveCount(1)
  await button(page, 'Export').click()
  await page.getByLabel('Bit depth').selectOption('32')
  const event = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  await (await event).saveAs(out)
  await button(page, 'Done').click()
  return decodeDownload(out)
}

test('drum kits are lazy and reversible with per-hit tags, preview, cancellation and selective removal', async ({
  page,
  browserName,
}, info) => {
  const issues = watch(page)
  let prepared = 0
  page.on('worker', (worker) => {
    if (worker.url().includes('kit.worker')) prepared++
  })
  await open(page)
  expect(prepared).toBe(0)
  await button(page, 'Drum kits').click()
  await ready(page, 'Close room')
  await expect(panel(page)).toContainText('8 kits · 240 hits')
  await expect(page.locator('.asset')).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(0)
  await bank(page, 'Arena').click()
  await button(page, 'Cancel preparation').click()
  await expect(panel(page)).toContainText('Preparation cancelled')
  await expect(page.locator('.asset')).toHaveCount(0)
  await bank(page, 'Sub pulse').click()
  await ready(page, 'Sub pulse')
  await button(page, 'Soft strike').click()
  await expect(page.getByLabel('Pad velocity')).toHaveValue('56')
  await pads(page).first().press('ArrowRight')
  await expect(pads(page).nth(1)).toBeFocused()
  await expect(page.locator('.kit-data')).toContainText('Snare')
  await expect(page.locator('.kit-data')).toContainText('Soft')
  await button(page, 'Firm strike').click()
  await expect(page.locator('.kit-data')).toContainText('Firm')
  await pads(page).nth(1).press('Home')
  if (browserName === 'chromium') {
    await pads(page).first().click()
    await expect(button(page, 'Stop pad preview')).toBeEnabled()
    await button(page, 'Stop pad preview').click()
    await expect(button(page, 'Stop pad preview')).toBeDisabled()
    expect(prepared).toBe(3)
  }
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-drum-kits.png' })
  await accessibleMedia(page, info)
  await page.setViewportSize({ width: 480, height: 720 })
  await expect(page.getByRole('combobox', { name: 'Drum kit', exact: true })).toHaveValue('sub')
  expect(
    await panel(page)
      .locator('.dialog-content')
      .evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1)
  await expect(button(page, 'Create drum track')).toBeInViewport()
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-drum-compact.png' })
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Collect hit').click()
  await expect(page.locator('.asset')).toHaveCount(1)
  await button(page, 'Show collected hits').click()
  await expect(page.getByLabel('Audio tags')).toHaveValue(/Kick.*Firm/)
  await expect(page.getByLabel('Audio collection')).toHaveValue('Sub pulse')
  await expect(page.getByLabel('License or rights')).toHaveValue(/Original mixelry/)
  await button(page, 'Drum kits').click()
  await bank(page, 'Circuit').click()
  await ready(page, 'Circuit')
  await button(page, 'Collect kit').click()
  await expect(page.locator('.asset')).toHaveCount(33)
  await button(page, 'Collect kit').click()
  await expect(panel(page)).toContainText('Added 0 · 32 already in project audio')
  await button(page, 'Remove kit from collection').click()
  await expect(page.locator('.asset')).toHaveCount(1)
  await expect(page.locator('.clip')).toHaveCount(0)
  await button(page, 'Close').click()
  await button(page, 'Undo').click()
  await expect(page.locator('.asset')).toHaveCount(33)
  await button(page, 'Redo').click()
  await expect(page.locator('.asset')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.asset')).toHaveCount(1)
  await button(page, 'Open local audio library').click()
  await button(page, 'Show history files').click()
  await expect(page.locator('.sound-list>.between')).toHaveCount(33)
  expect(issues).toEqual([])
})

test('a new empty drum grid and a fresh-origin instrument pack render identical isolated kick samples', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const issues = watch(page)
  await open(page)
  await button(page, 'Drum kits').click()
  await ready(page, 'Close room')
  const bytes = await download(page)
  const data = await manifest(bytes)
  expect(data.samples).toHaveLength(32)
  expect(data.credit.origin).toContain('mixelry-close-room-v1')
  await expect(page.locator('.asset')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Drum kits').click()
  await ready(page, 'Close room')
  await button(page, 'Create drum track').click()
  await expect(page.locator('.asset')).toHaveCount(32)
  const a = await printKick(page, info.outputPath('mapped.wav'))
  expect(a.samples.subarray(14000, 15400).some((v) => Math.abs(v) > 0.001)).toBe(true)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.locator('.clip').dblclick()
  await expect(page.getByLabel('Grid mode')).toHaveValue('drum')
  const context = await browser.newContext({ acceptDownloads: true })
  try {
    const fresh = await context.newPage()
    const observed = watch(fresh)
    const url = new URL(baseURL!)
    url.port = String(+url.port + 1)
    url.pathname = url.pathname === '/' ? '/mixelry/' : '/'
    await fresh.goto(url.href)
    await expect(fresh.locator('.busy')).toHaveCount(0)
    await fresh
      .locator('input[type=file]')
      .first()
      .setInputFiles({ name: 'Kit.mxpack', mimeType: 'application/octet-stream', buffer: bytes })
    await expect(fresh.getByRole('dialog', { name: 'Instrument packs' })).toContainText('32 zones')
    await button(fresh, 'Add instrument to project').click()
    const b = await printKick(fresh, info.outputPath('reopened.wav'))
    expect(a.frames).toBe(b.frames)
    const raw = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength)
    expect(raw(a.samples).equals(raw(b.samples))).toBeTruthy()
    expect(observed).toEqual([])
  } finally {
    await context.close()
  }
  expect(issues).toEqual([])
})

if (process.env.MX_KIT_AUDIT === '1')
  test('all native bank identities and storage budgets', async ({ page }, info) => {
    test.setTimeout(180000)
    const issues = watch(page)
    await open(page)
    const stats = []
    const known = new Set<string>()
    for (const name of [
      'Studio hits',
      'Close room',
      'Sub pulse',
      'Circuit',
      'Soft brush',
      'Woodwork',
      'Foundry',
      'Arena',
    ]) {
      if (stats.length) {
        await expect(panel(page)).toHaveCount(0)
        await button(page, 'Open local audio library').click()
      }
      await button(page, 'Drum kits').click()
      const before = performance.now()
      if (name !== 'Close room') await bank(page, name).click()
      await expect(page.locator('.kit-title h3')).toHaveText(name)
      await expect(pads(page).first()).toBeEnabled({ timeout: 10000 })
      const firstPadMs = Math.round(performance.now() - before)
      await ready(page, name)
      const elapsedMs = Math.round(performance.now() - before)
      const data = await manifest(await download(page))
      const bytes = data.samples.reduce((n, item) => n + item.size, 0)
      expect(data.credit.name).toBe(name)
      expect(bytes).toBeLessThan(16 * 1024 * 1024)
      for (const item of data.samples) known.add(item.id)
      stats.push({ name, count: data.samples.length, bytes, firstPadMs, elapsedMs, digest: data.digest })
    }
    expect(known.size).toBe(240)
    await expect(page.locator('.asset')).toHaveCount(0)
    await expect(page.locator('.clip')).toHaveCount(0)
    expect(issues).toEqual([])
    writeFileSync('artifacts/media-kits-' + info.project.name + '.json', JSON.stringify(stats, null, 2))
    console.log(JSON.stringify(stats))
  })
