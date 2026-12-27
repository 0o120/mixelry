import { test, expect, chromium, type Page, type Worker } from '@playwright/test'
import { watch } from './support'
import { signalFile } from './signals'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const backend = (page: Page) => page.locator('small[aria-label="Spectrogram backend"]')
const size = (page: Page) => page.getByRole('combobox', { name: 'FFT size', exact: true })
const toggle = (page: Page) => button(page, 'GPU preview · Use WebGPU for large displays')
const floor = (page: Page) => page.getByRole('spinbutton', { name: 'Display floor', exact: true })
const canvas = (page: Page) => page.locator('.spectrum-tool canvas')
async function settle(page: Page) {
  await expect(page.locator('.spectrum-tool')).not.toContainText('Analyzing…', { timeout: 20000 })
}
async function adjustFloor(page: Page, value: number) {
  await floor(page).fill(String(value))
  await floor(page).press('Enter')
  await settle(page)
}

async function analyzer(page: Page): Promise<Worker | undefined> {
  for (const worker of page.workers())
    if ((await worker.evaluate(() => self.name).catch(() => null)) === 'mixelry spectrogram') return worker
}

async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles(signalFile('Pulse stereo.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  expect(await analyzer(page)).toBeUndefined()
  await button(page, 'Analysis').click()
  await expect(backend(page)).toHaveText('CPU', { timeout: 15000 })
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false')
  await size(page).selectOption('16384')
  await settle(page)
  await expect(canvas(page)).toHaveAttribute('aria-label', /16384 points/)
}

async function pixels(page: Page) {
  const payload = await canvas(page).evaluate((el: HTMLCanvasElement) => {
    const rgba = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    let result = ''
    for (let i = 0; i < rgba.length; i += 8192) result += String.fromCharCode(...rgba.subarray(i, i + 8192))
    return btoa(result)
  })
  const result = Buffer.from(payload, 'base64')
  expect(result.length).toBeGreaterThan(512 * 128 * 4)
  expect(result.some((v, i) => i % 4 === 0 && v > 80)).toBeTruthy()
  return result
}

test('spectrum opts in, falls back on unavailable WebGPU and returns CPU precision for deep floors', async ({
  page,
  browserName,
}) => {
  const errors = watch(page)
  await open(page)
  const reference = await pixels(page)
  const worker = browserName === 'chromium' ? await analyzer(page) : undefined
  if (browserName === 'chromium') expect(worker).toBeDefined()
  await toggle(page).click()
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(backend(page)).toHaveText('CPU · no WebGPU', { timeout: 20000 })
  await settle(page)
  expect((await pixels(page)).equals(reference)).toBeTruthy()
  await adjustFloor(page, -140)
  await expect(backend(page)).toHaveText('CPU · full precision')
  await size(page).selectOption('8192')
  await size(page).selectOption('1024')
  await size(page).selectOption('4096')
  await page.getByRole('combobox', { name: 'Display channels' }).selectOption('side')
  await settle(page)
  await expect(canvas(page)).toHaveAttribute('aria-label', /4096 points/)
  if (worker) expect(await analyzer(page)).toBe(worker)
  await button(page, 'Collapse lower panel').click()
  if (worker) await expect.poll(() => page.workers().includes(worker)).toBeFalsy()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Analysis').click()
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true')
  await toggle(page).click()
  await expect(backend(page)).toHaveText('CPU')
  expect(errors).toEqual([])
})

test('a newer visual request cancels active work and reuses immutable media without detaching it', async ({
  page,
}) => {
  const errors = watch(page)
  type Log = { op: string; id: number; window?: string; copied: boolean }
  await page.addInitScript(() => {
    const sent: Log[] = []
    ;(globalThis as typeof globalThis & { visualMessages: Log[] }).visualMessages = sent
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, options?: StructuredSerializeOptions | Transferable[]) {
      if (data?.version === 1 && (data.op === 'tile' || data.op === 'cancel')) {
        sent.push({ op: data.op, id: data.id, window: data.request?.window, copied: !!data.pcm })
      }
      if (Array.isArray(options)) post.call(this, data, { transfer: options })
      else post.call(this, data, options)
    }
  })
  const messages = () =>
    page.evaluate(() => (globalThis as typeof globalThis & { visualMessages: Log[] }).visualMessages)
  await open(page)
  const windowType = page.getByRole('combobox', { name: 'Window', exact: true })
  await windowType.selectOption('Hamming')
  await expect
    .poll(async () => (await messages()).at(-1)?.window, { intervals: [10, 20, 30] })
    .toBe('Hamming')
  const old = (await messages()).at(-1)!
  await windowType.selectOption('Blackman')
  await settle(page)
  await expect(canvas(page)).toHaveAttribute('aria-label', /Blackman window/)
  const sent = await messages()
  expect(sent.some((row) => row.op === 'cancel' && row.id === old.id)).toBe(true)
  expect(sent.filter((row) => row.op === 'tile' && row.copied)).toHaveLength(1)
  expect(sent.filter((row) => row.op === 'tile').at(-1)?.window).toBe('Blackman')
  const blackman = await pixels(page)
  await windowType.selectOption('Hann')
  await settle(page)
  expect((await pixels(page)).equals(blackman)).toBe(false)
  await windowType.selectOption('Blackman')
  await settle(page)
  expect((await pixels(page)).equals(blackman)).toBe(true)
  await button(page, 'Collapse lower panel').click()
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles(signalFile('Drift check.wav'))
  await expect(page.locator('.clip')).toHaveCount(2)
  await button(page, 'Analysis').click()
  await expect(backend(page)).toHaveText('CPU', { timeout: 20000 })
  await expect(canvas(page)).toHaveAttribute('aria-label', /Drift check/)
  expect((await messages()).filter((row) => row.op === 'tile' && row.copied)).toHaveLength(2)
  expect(errors).toEqual([])
})

if (process.env.MX_WEBGPU === '1') {
  test('hardware WebGPU spectrum agrees with CPU pixels and recovers after real device destruction', async ({
    baseURL,
    browserName,
  }, info) => {
    test.skip(browserName !== 'chromium', 'This opt-in device test uses a desktop Chromium channel.')
    test.setTimeout(120000)
    const channel =
      info.project.name === 'chrome' || info.project.name === 'msedge' ? info.project.name : undefined
    const browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] })
    try {
      const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 768 } })
      const errors = watch(page)
      await open(page)
      const worker = await analyzer(page)
      if (!worker) throw new Error('The spectrogram worker did not start.')
      // Keep a reference only in this isolated test worker, to exercise
      // actual device loss after the first regular user-initiated request.
      await worker.evaluate(() => {
        const request = GPUAdapter.prototype.requestDevice
        GPUAdapter.prototype.requestDevice = async function (...args) {
          const device = await request.apply(this, args)
          ;(globalThis as typeof globalThis & { probeDevice?: GPUDevice }).probeDevice = device
          return device
        }
      })
      const reference = await pixels(page)
      await toggle(page).click()
      await expect(backend(page)).toHaveText('WebGPU', { timeout: 20000 })
      await settle(page)
      const gpu = await pixels(page)
      expect(gpu.length).toBe(reference.length)
      let delta = 0,
        changed = 0
      for (let i = 0; i < gpu.length; i++) {
        delta = Math.max(delta, Math.abs(gpu[i] - reference[i]))
        if (gpu[i] !== reference[i]) changed++
      }
      expect(delta).toBeLessThanOrEqual(1)
      expect(changed / gpu.length).toBeLessThan(0.001)
      await page.screenshot({ path: 'artifacts/accel-' + info.project.name + '-spectrum.png' })
      await adjustFloor(page, -150)
      await expect(backend(page)).toHaveText('CPU · full precision')
      await adjustFloor(page, -90)
      await expect(backend(page)).toHaveText('WebGPU')
      await page.getByRole('combobox', { name: 'Window', exact: true }).selectOption('Blackman')
      await settle(page)
      await expect(backend(page)).toHaveText('WebGPU')
      const reason = await worker.evaluate(async () => {
        const device = (globalThis as typeof globalThis & { probeDevice: GPUDevice }).probeDevice
        device.destroy()
        return (await device.lost).reason
      })
      expect(reason).toBe('destroyed')
      await page.getByRole('combobox', { name: 'Window', exact: true }).selectOption('Hamming')
      await expect(backend(page)).toHaveText('CPU · no WebGPU', { timeout: 20000 })
      await settle(page)
      console.log(
        'Spectrum bytes',
        gpu.length,
        'peak RGB change',
        delta,
        'changed bytes',
        changed,
        'loss',
        reason,
      )
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  })
}
