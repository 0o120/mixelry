/** Production UI benchmark. No studio state access, browser extension or
 * worklet changes. These timestamps measure the UI, not DAC latency. */
import { strict as assert } from 'node:assert'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { chromium, type Page } from '@playwright/test'
import { preview } from 'vite'
import { wave } from '../tests/e2e/signals.ts'
import { watch } from '../tests/e2e/support.ts'

const option = (key: string, otherwise: string) =>
  process.argv.find((v) => v.startsWith('--' + key + '='))?.split('=')[1] ?? otherwise
const channel = option('browser', 'chrome')
const durations = option('seconds', '2,12,60,120').split(',').map(Number)
if (!durations.every((n) => Number.isInteger(n) && n >= 2 && n <= 180 && n % 2 === 0))
  throw Error('Use even calibration durations from 2 through 180 seconds.')
const rate = 48000
type Timing = {
  free: number
  rendered: number
  saved: number
  maxFrameMs: number
  frames: number
  modal: boolean
}
declare global {
  interface Window {
    __edgeMetrics?: Timing
  }
}
function signal(seconds: number) {
  const buffer = wave(rate, seconds)
  for (let i = 0; i < rate * seconds; i++) {
    const v = Math.round(6800 * Math.sin((i * 440 * 2 * Math.PI) / rate))
    buffer.writeInt16LE(v, 44 + i * 4)
    buffer.writeInt16LE(-v, 46 + i * 4)
  }
  return { buffer, name: 'Stretch calibration.wav', mimeType: 'audio/wav' }
}
async function measure(page: Page, initial: number, goal: number) {
  const clip = page.locator('.clip')
  const b = (await clip.boundingBox())!
  const x = Math.floor(b.x + b.width - 4),
    y = Math.round(b.y + b.height * 0.64)
  const dx = Math.round(b.width * (goal / initial - 1))
  await page.keyboard.down('Control')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 8 })
  assert.equal(await page.locator('.stretch-hint').count(), 1)
  const predicted = await clip.getAttribute('aria-label')
  assert.ok(
    predicted?.endsWith(' to ' + Math.round(goal * rate) + ' frames'),
    predicted ?? 'Missing duration',
  )
  await page.evaluate(() => {
    delete window.__edgeMetrics
    window.addEventListener(
      'pointerup',
      () => {
        const start = performance.now()
        let last = start
        const result = { free: -1, rendered: -1, saved: -1, maxFrameMs: 0, frames: 0, modal: false }
        const tick = () => {
          const wall = performance.now(),
            elapsed = wall - start
          result.maxFrameMs = Math.max(result.maxFrameMs, wall - last)
          last = wall
          result.frames++
          const busy = document.querySelector('.busy')
          if (busy) result.modal = true
          if (!busy && !document.querySelector('.clip.stretching') && result.free < 0) result.free = elapsed
          if (result.free >= 0 && !document.querySelector('.stretch-progress') && result.rendered < 0)
            result.rendered = elapsed
          if (
            result.rendered >= 0 &&
            document.querySelector('.save-status')?.textContent === 'Saved in this browser'
          ) {
            result.saved = elapsed
            window.__edgeMetrics = result
          } else if (elapsed < 86000) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      },
      { capture: true, once: true },
    )
  })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await page.waitForFunction(() => !!window.__edgeMetrics, null, { timeout: 90000 })
  const result = await page.evaluate(() => window.__edgeMetrics!)
  assert.equal(result.modal, false)
  assert.equal(await clip.getAttribute('aria-label'), predicted)
  assert.equal(await page.locator('.toast.warning').count(), 0)
  return result
}
async function run() {
  const port = Number(process.env.MX_PORT ?? 4377)
  const server = await preview({ preview: { port, strictPort: true, host: '127.0.0.1' } })
  try {
    const browser = await chromium.launch({
      channel,
      args: ['--mute-audio', '--disable-gpu', '--disable-blink-features=WebGPU'],
    })
    try {
      const cases = []
      for (const seconds of durations) {
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
        const errors = watch(page)
        page.on('pageerror', (e) => console.error(e.message))
        await page.goto('http://127.0.0.1:' + port + '/')
        await page.locator('.busy').waitFor({ state: 'hidden' })
        const build = await page.locator('script[type=module]').first().getAttribute('src')
        await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(signal(seconds))
        await page.locator('.clip').waitFor()
        await page.waitForFunction(
          () => document.querySelector('.save-status')?.textContent === 'Saved in this browser',
        )
        await page.getByLabel('Snap', { exact: true }).selectOption('960')
        await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
        const first = await measure(page, seconds, seconds * 1.25)
        const warm = await measure(page, seconds * 1.25, seconds * 1.5)
        const recall = await measure(page, seconds * 1.5, seconds * 1.25)
        assert.match(await page.locator('.toast').innerText(), /reused previous audio/)
        assert.deepEqual(errors, [])
        const item = { build, seconds, first, warm, recall }
        cases.push(item)
        console.log(JSON.stringify(item))
        await page.close()
      }
      const report = {
        utc: new Date().toISOString(),
        channel,
        browser: browser.version(),
        os: release(),
        cpu: cpus()[0].model,
        ram: totalmem(),
        rate,
        muted: true,
        accelerated: false,
        cases,
      }
      mkdirSync('artifacts', { recursive: true })
      writeFileSync(
        option('output', 'artifacts/stretch-latency.json'),
        JSON.stringify(report, null, 2) + '\n',
      )
    } finally {
      await browser.close()
    }
  } finally {
    await server.close()
  }
}
await run()
