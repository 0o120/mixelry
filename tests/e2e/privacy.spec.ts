import { test, expect, type Page, type Request } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { wave, decodeDownload } from './signals'
import { watch } from './support'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const token = 'mx-local-4938'
test('studio requests only its immutable static files, including offline reload and disconnected codec use', async ({
  page,
  context,
  baseURL,
  browserName,
}, info) => {
  test.setTimeout(120000)
  const errors = watch(page)
  const base = new URL(baseURL!)
  const root = resolve(process.env.MX_DIST ?? 'dist')
  const allowed = new Set(
    readdirSync(root, { recursive: true, encoding: 'utf8' }).map(
      (k) => new URL(k.replaceAll('\\', '/'), base).href,
    ),
  )
  allowed.add(base.href)
  const observed = new Set<string>(),
    violations: string[] = []
  function observe(req: Request) {
    const address = req.url()
    if (!/^https?:/.test(address)) return
    observed.add(address)
    if (
      !allowed.has(address) ||
      req.method() !== 'GET' ||
      req.postDataBuffer() ||
      JSON.stringify(req.headers()).includes(token)
    )
      violations.push(req.method() + ' ' + address)
  }
  context.on('request', observe)
  page.on('websocket', (socket) => violations.push(socket.url()))
  // Keep the production app on its static test origin even on assertion failure.
  await context.route(/^https?:/, async (route) => {
    const req = route.request()
    if (!allowed.has(req.url()) || req.method() !== 'GET') await route.abort('blockedbyclient')
    else await route.continue()
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()
  expect(await page.evaluate(() => window.__mixelryBusEvidence)).toBeUndefined()
  const project = page.getByLabel('Project name', { exact: true })
  await project.fill('Studio ' + token)
  await project.press('Enter')
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles({ name: token + '.wav', mimeType: 'audio/wav', buffer: wave(44100, 2) })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  const report = page.waitForEvent('download')
  await btn(page, 'Export diagnostics').click()
  const json = readFileSync(await (await report).path(), 'utf8')
  expect(json).not.toContain(token)
  expect(json).not.toMatch(/deviceId|fileName|[a-z]:\\\\/i)
  await btn(page, 'Close').click()
  await btn(page, 'Project menu').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Storage', exact: true }).click()
  await dialog.getByRole('button', { name: 'Enable offline studio', exact: true }).click()
  await expect(dialog).toContainText('Ready offline', { timeout: 45000 })
  await btn(page, 'Close').click()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  const cache = await page.evaluate(async () => {
    const result: string[] = []
    for (const k of await caches.keys())
      if (k.startsWith('mixelry:offline:')) {
        for (const request of await (await caches.open(k)).keys()) result.push(request.url)
      }
    return result
  })
  expect(cache.length).toBeGreaterThan(20)
  expect(cache.every((url) => allowed.has(url) && !url.includes(token))).toBe(true)
  expect(cache.some((url) => url.includes('/worklet-'))).toBe(true)
  expect(
    cache.some((url) => url.includes('/ExportPanel-')) || cache.some((url) => url.includes('/Panels-')),
  ).toBe(true)
  await context.unrouteAll({ behavior: 'wait' })
  await context.setOffline(true)
  try {
    const loaded = await page.reload()
    expect(loaded?.fromServiceWorker()).toBe(true)
    await expect(page.locator('.clip')).toHaveAccessibleName(new RegExp(token))
    await expect(project).toHaveValue('Studio ' + token)
    if (browserName !== 'webkit') {
      await btn(page, 'Play').click()
      await expect
        .poll(() =>
          page
            .locator('.master-meter .meter')
            .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
        )
        .toBeGreaterThan(0.05)
      await btn(page, 'Stop').click()
    }
    for (const format of ['flac', 'mp3']) {
      await btn(page, 'Export').click()
      await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption(format)
      const file = page.waitForEvent('download')
      await btn(page, 'Render mix').click()
      const path = info.outputPath('disconnected.' + format)
      await (await file).saveAs(path)
      const decoded = decodeDownload(path)
      expect(decoded.metadata.codec_name).toBe(format)
      expect(decoded.frames).toBe(96000)
      expect(decoded.samples.some((n) => Math.abs(n) > 0.05)).toBe(true)
      await btn(page, 'Done').click()
    }
  } finally {
    await context.setOffline(false)
  }
  expect(violations).toEqual([])
  expect(errors).toEqual([])
  console.log('Verified static resources', observed.size, 'cached', cache.length)
})
