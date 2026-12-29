import { test, expect, type Page, type Route } from '@playwright/test'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { MODEL_URLS, PAIR } from '../../src/separation/model'
import { wave } from './signals'
import { watch } from './support'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Separate source' })
const save = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const download = (page: Page) => button(page, 'Download & separate')
const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' }
const weights = process.env.MX_SPLEETER_DIR

async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Private clip.wav',
    mimeType: 'audio/wav',
    buffer: wave(44100, 1.5, 37),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await save(page)
  await button(page, 'Analysis').click()
  await button(page, 'Separate source').click()
  await expect(dialog(page)).toContainText('Private clip.wav')
}

test('opening Analysis stays local, cancel and closing the dialog abort the request, and a bad download is retryable', async ({
  page,
}) => {
  const errors = watch(page)
  const requested: string[] = []
  page.on('request', (r) => requested.push(r.url()))
  // Keep the standard suite disconnected from the Hub, even on a regression.
  await page.route(/^https:/, (r) => r.abort())
  await page.addInitScript((target) => {
    const original = window.fetch
    let count = 0
    window.fetch = async (input, init) => {
      if (input !== target) return original(input, init)
      document.documentElement.dataset.modelAttempt = String(++count)
      if (count === 2) {
        const response = new Response('truncated')
        Object.defineProperty(response, 'url', { value: target })
        return response
      }
      return new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!
        signal.addEventListener(
          'abort',
          () => {
            document.documentElement.dataset.modelAborted = String(count)
            reject(signal.reason)
          },
          { once: true },
        )
      })
    }
  }, MODEL_URLS.vocals)
  await open(page)
  await expect(download(page)).toBeEnabled()
  await expect(dialog(page)).toContainText('75 MiB')
  await expect(page.locator('html')).not.toHaveAttribute('data-model-attempt', /.+/)
  await download(page).click()
  await expect(page.getByRole('progressbar', { name: 'Model download' })).toBeVisible()
  await button(page, 'Cancel download').click()
  await expect(page.locator('html')).toHaveAttribute('data-model-aborted', '1')
  await expect(download(page)).toBeEnabled()
  await expect(dialog(page).getByRole('alert')).toHaveCount(0)
  await download(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Unexpected size')
  await expect(button(page, 'Choose model files')).toBeEnabled()
  await expect(button(page, 'Estimate sources')).toHaveCount(0)
  await download(page).click()
  await expect(button(page, 'Cancel download')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('html')).toHaveAttribute('data-model-aborted', '3')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('stem separation')
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toBeVisible()
  await expect(download(page)).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-model-attempt', '3')
  expect(requested.filter((path) => /\/(?:ort-wasm-|separation-worker-)/.test(path))).toEqual([])
  expect(errors).toEqual([])
})

test('the production network policy restricts the Hub to six pinned files and keeps executable code local', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  const sources = (type: string) =>
    policy!
      .split(';')
      .map((x) => x.trim().split(/\s+/))
      .find((x) => x[0] === type)
      ?.slice(1)
  expect(sources('connect-src')).toEqual([
    "'self'",
    'blob:',
    'data:',
    MODEL_URLS.vocals,
    MODEL_URLS.accompaniment,
    'https://us.aws.cdn.hf.co/xet-bridge-us/682ec21a5fa8c5df85c2238b/',
    ...['vocals', 'drums', 'bass', 'other'].map(
      (role) =>
        'https://huggingface.co/Best-Practice/spleeter-4stems-onnx/resolve/486643021f18a4d057d282fff1d11b89a30e9887/' +
        role +
        '.onnx',
    ),
    'https://us.aws.cdn.hf.co/xet-bridge-us/6a59a17ec576ea285245c409/',
  ])
  expect(sources('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'", 'blob:'])
  expect(sources('worker-src')).toEqual(["'self'", 'blob:'])
  expect(errors).toEqual([])
})

if (weights) {
  test('one click separates with a verified pair and reuses it until reload', async ({ page }) => {
    test.setTimeout(165000)
    const calls: string[] = []
    const errors: string[] = []
    let pickers = 0,
      downloads = 0
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('filechooser', () => pickers++)
    page.on('download', () => downloads++)
    const routeFiles = async (route: Route) => {
      const r = route.request()
      const url = r.url()
      const role =
        url === MODEL_URLS.vocals ? 'vocals' : url === MODEL_URLS.accompaniment ? 'accompaniment' : null
      if (
        !role ||
        r.method() !== 'GET' ||
        r.postDataBuffer() ||
        r.headers().referer ||
        r.headers().authorization ||
        r.headers().cookie
      ) {
        errors.push('Unexpected request for ' + url.split('?')[0])
        return route.abort()
      }
      calls.push(role)
      return route.fulfill({ status: 200, headers: cors, path: resolve(weights, role + '.onnx') })
    }
    await page.route(/^https:/, routeFiles)
    await open(page)
    expect(calls).toEqual([])
    await download(page).click()
    await expect(page.locator('.clip')).toHaveCount(3, { timeout: 65000 })
    await save(page)
    await expect(button(page, 'Mute Vocals · Private clip')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Mute Accompaniment · Private clip')).toHaveAttribute('aria-pressed', 'true')
    expect(calls).toEqual(['vocals', 'accompaniment'])
    await button(page, 'Undo').click()
    await expect(page.locator('.clip')).toHaveCount(1)
    await button(page, 'Separate source').click()
    await expect(dialog(page)).toContainText('Ready in this tab')
    await button(page, 'Estimate sources').click()
    await expect(page.locator('.clip')).toHaveCount(3, { timeout: 60000 })
    await save(page)
    expect(calls).toEqual(['vocals', 'accompaniment'])
    expect([pickers, downloads]).toEqual([0, 0])
    await button(page, 'Save portable project').click()
    const dl = page.waitForEvent('download')
    await button(page, 'Download full history').click()
    const archive = readFileSync(await (await dl).path())
    expect(archive.length).toBeLessThan(PAIR.vocals.size)
    const manifest = archive.toString('utf8', 48, 48 + archive.readUInt32LE(12))
    expect(manifest).not.toMatch(/huggingface\.co|\.onnx|xet-bridge/)
    await page.reload()
    await save(page)
    await page.locator('.clip').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Separate source', exact: true }).click()
    await expect(download(page)).toBeVisible()
    expect(calls).toEqual(['vocals', 'accompaniment'])
    expect(await page.evaluate(async () => await caches.keys())).toEqual([])
    expect(errors).toEqual([])
  })

  test('a damaged second model never reaches inference, retry and Forget models reset the tab cleanly', async ({
    page,
  }) => {
    test.setTimeout(160000)
    let damaged = true
    const calls: string[] = [],
      errors: string[] = [],
      runtime: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (/\/(?:ort-wasm-|separation-worker-)/.test(r.url())) runtime.push(r.url())
    })
    await page.route(/^https:/, async (route) => {
      const url = route.request().url()
      const role =
        url === MODEL_URLS.vocals ? 'vocals' : url === MODEL_URLS.accompaniment ? 'accompaniment' : null
      if (!role) {
        errors.push('Unexpected remote URL')
        return route.abort()
      }
      calls.push(role)
      const path = resolve(weights, role + '.onnx')
      if (damaged && role === 'accompaniment') {
        const body = readFileSync(path)
        body[body.length - 1] ^= 1
        return route.fulfill({ status: 200, headers: cors, body })
      }
      return route.fulfill({ status: 200, headers: cors, path })
    })
    await open(page)
    await download(page).click()
    await expect(dialog(page).getByRole('alert')).toContainText('accompaniment model failed its checksum', {
      timeout: 60000,
    })
    await expect(page.locator('.clip')).toHaveCount(1)
    await expect(button(page, 'Estimate sources')).toHaveCount(0)
    expect(runtime).toEqual([])
    expect(calls).toEqual(['vocals', 'accompaniment'])
    damaged = false
    await download(page).click()
    await button(page, 'Cancel').click({ timeout: 60000 })
    await expect(page.locator('.toast')).toContainText('Cancelled')
    await expect(page.locator('.clip')).toHaveCount(1)
    await button(page, 'Separate source').click()
    await expect(dialog(page)).toContainText('Ready in this tab')
    await button(page, 'Forget models').click()
    await expect(download(page)).toBeEnabled()
    await page.keyboard.press('Escape')
    await button(page, 'Separate source').click()
    await expect(download(page)).toBeEnabled()
    await expect(button(page, 'Estimate sources')).toHaveCount(0)
    expect(calls).toEqual(['vocals', 'accompaniment', 'vocals', 'accompaniment'])
    expect(errors).toEqual([])
  })
}
