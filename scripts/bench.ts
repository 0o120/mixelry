import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpus, totalmem, release, platform } from 'node:os'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { chromium } from '@playwright/test'
import { signalFile, wave } from '../tests/e2e/signals.ts'

const clamp = (value: number, a: number, b: number) => Math.min(b, Math.max(a, value))
const option = (key: string, otherwise: string) =>
  process.argv.find((s) => s.startsWith('--' + key + '='))?.split('=')[1] || otherwise
const tracking = process.argv.includes('--record')
const duration = clamp(Number(option('seconds', tracking ? '600' : '12')), 3, 3600)
const tracks = clamp(Math.floor(Number(option('tracks', '16'))), 1, 128)
const channel = option('browser', 'chromium')
const root = option('path', '/mixelry/')
const port = Number(process.env.MX_PORT ?? 4461)
const prefix = 'http://127.0.0.1:' + port
const results = option(
  'output',
  'artifacts/ui-' + (tracking ? 'tracking-' : 'interaction-') + channel + '-' + tracks + '.json',
)
if (
  !['chrome', 'msedge', 'chromium'].includes(channel) ||
  !Number.isFinite(duration) ||
  !Number.isFinite(tracks) ||
  !['/mixelry/', '/'].includes(root)
)
  throw Error('Invalid benchmark configuration.')
mkdirSync('artifacts', { recursive: true })
mkdirSync('.test-data', { recursive: true })
const mic = resolve('.test-data/bench-mic.wav')
writeFileSync(mic, wave(48000, 11, 5398, 2))
const names = Array.from({ length: tracks }, (_, i) => {
  const name = signalFile('Bench ' + (i + 1) + '.wav')
  const data = wave(48000, 8.1, i * 7253 + 19, 2)
  for (let offset = 44; offset < data.length; offset += 2)
    data.writeInt16LE(Math.trunc(data.readInt16LE(offset) / tracks), offset)
  writeFileSync(name, data)
  return name
})
function stats(xs: number[]) {
  const sorted = xs.slice().sort((a, b) => a - b)
  const p = (fraction: number) => sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0
  return { count: xs.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) }
}
declare global {
  interface Window {
    mxStats: {
      intervals: number[]
      tasks: number[]
      inputs: number[]
      stop: boolean
      last: number
      paint: number
      captureStart: number
    }
  }
}
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  env: { ...process.env, MX_PORT: String(port), MX_ONE_PORT: '1' },
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
})
async function main() {
  const listening = await Promise.race([
    once(server.stdout, 'data').then(() => true),
    once(server, 'exit').then(() => false),
  ])
  if (!listening) throw Error('The benchmark server failed to start. Check MX_PORT and the production build.')
  const browser = await chromium.launch({
    channel,
    args: [
      '--disable-gpu',
      '--disable-webgpu',
      '--disable-features=WebGPU',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + mic,
    ],
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 768 },
      permissions: ['microphone'],
    })
    const page = await context.newPage()
    page.setDefaultTimeout(120000)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const errors: string[] = []
    const requests: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('request', (req) => {
      if (/^https?:/.test(req.url())) {
        requests.push(req.url())
        if (!req.url().startsWith(prefix + '/') || req.method() !== 'GET')
          errors.push('Unexpected network request')
      }
    })
    const started = performance.now()
    await page.goto(prefix + root)
    await page.locator('.busy').waitFor({ state: 'hidden' })
    await page.evaluate(() => document.fonts.ready)
    const ready = performance.now()
    const environment = await page.evaluate(async () => {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
      return {
        isolated: crossOriginIsolated,
        serviceWorker: !!navigator.serviceWorker?.controller,
        adapter: !!(await gpu?.requestAdapter()),
        firstPaint: window.performance.getEntries().find((e) => e.entryType === 'paint')?.startTime,
        cores: navigator.hardwareConcurrency,
        initialResources: performance.getEntriesByType('resource').length,
      }
    })
    const initial = requests.length
    const importing = performance.now()
    await page.locator('input[aria-label="Choose audio or project files"]').setInputFiles(names)
    await page.locator('.clip').first().waitFor({ state: 'visible' })
    const waves = performance.now()
    await page.getByText('Saved in this browser', { exact: true }).waitFor()
    const saved = performance.now()
    await page.reload()
    await page.locator('.clip').first().waitFor({ state: 'visible' })
    const reopened = performance.now()
    if (tracking) {
      await btn('Add audio track').click()
      await btn('Input and count-in').click()
      await btn('Connect input').click()
      await page.getByLabel('Monitor through headphones').check()
      await btn('Close').click()
    }
    await btn('Loop').click()
    await page.evaluate(() => {
      const stats = (window.mxStats = {
        intervals: [] as number[],
        tasks: [] as number[],
        inputs: [] as number[],
        stop: false as boolean,
        last: 0,
        paint: 0,
        captureStart: 0,
      })
      const observe = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!stats.stop) stats.tasks.push(e.duration)
      })
      observe.observe({ type: 'longtask' })
      const measure = (time: number) => {
        if (stats.stop) {
          observe.disconnect()
          return
        }
        if (stats.last && time > stats.last) stats.intervals.push(time - stats.last)
        stats.last = time
        requestAnimationFrame(measure)
      }
      const record = () => {
        const now = performance.now()
        requestAnimationFrame(() => {
          stats.inputs.push(performance.now() - now)
        })
      }
      document.addEventListener('input', record, { capture: true })
      document.addEventListener('wheel', record, { capture: true })
      requestAnimationFrame(measure)
    })
    let recordedFrames = 0
    const play = performance.now()
    await btn(tracking ? 'Record' : 'Play').click()
    await page.waitForFunction(
      () =>
        Number(
          (document.querySelector('.master-meter .meter') as HTMLElement)?.style.getPropertyValue('--a'),
        ) > 0.1,
    )
    const sound = performance.now()
    await page.waitForTimeout(500)
    const location = await page.locator('.timeline').boundingBox()
    if (!location) throw Error('Timeline missing')
    let iteration = 0
    const measuring = performance.now()
    await page.evaluate(() => {
      window.mxStats.intervals = []
      window.mxStats.tasks = []
      window.mxStats.inputs = []
    })
    let next = measuring
    while (performance.now() - measuring < duration * 1000) {
      await page.mouse.move(location.x + location.width * 0.6, location.y + 78)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, (iteration % 4 < 2 ? -1 : 1) * 75)
      await page.keyboard.up('Control')
      await page.mouse.wheel((iteration % 4 === 0 ? 1 : -1) * 40, 0)
      // Plain wheel on the timeline zooms. Header space is the vertical
      // scroll surface, clear of the track volume controls.
      await page.mouse.move(location.x + 7, location.y + 82)
      await page.mouse.wheel(0, (iteration % 8 < 4 ? 1 : -1) * 95)
      const slider = page.locator('.track-head input[type=range]').first()
      await slider.press(iteration % 2 ? 'ArrowRight' : 'ArrowLeft')
      iteration++
      next += tracking ? 1000 : 250
      if (iteration % 30 === 0)
        console.log('Active seconds', Math.round((performance.now() - measuring) / 1000), 'edits', iteration)
      const pause = next - performance.now()
      if (pause > 0) await page.waitForTimeout(pause)
    }
    const actual = performance.now() - measuring
    const measurement = await page.evaluate(() => {
      window.mxStats.stop = true
      return window.mxStats
    })
    await btn('Stop').click()
    if (tracking) {
      await page.waitForFunction(
        () =>
          document.querySelector('.toast')?.textContent?.includes('Take saved') ||
          document.querySelector('.toast.warning'),
      )
      const status = await page.locator('.toast').textContent()
      if (!status?.includes('Take saved')) throw Error('Test take did not complete: ' + status)
      recordedFrames = Number(status.match(/([0-9,]+) frames/)?.[1].replaceAll(',', ''))
      if (!recordedFrames || recordedFrames < duration * 48000 * 0.998)
        throw Error('Recorded take was shorter than the tracking interval.')
      console.log(status)
    }
    await page.locator('footer button[title="Audio diagnostics"]').click()
    const waiting = page.waitForEvent('download')
    await btn('Export diagnostics').click()
    const diagnostic = JSON.parse(readFileSync(await (await waiting).path(), 'utf8'))
    await btn('Close').click()
    const result = {
      test: 'Production UI using generated PCM',
      time: new Date().toISOString(),
      build: readFileSync(resolve(process.env.MX_DIST ?? 'dist', 'index.html'), 'utf8').match(
        /index-[\w-]+.js/,
      )?.[0],
      environment: {
        ...environment,
        platform: platform() + ' ' + release(),
        cpu: cpus()[0].model,
        ram: totalmem(),
        node: process.version,
        browser: channel,
        version: browser.version(),
        virtual: true,
      },
      tracking,
      recordedFrames,
      tracks,
      root,
      initialNetworkRequests: initial,
      allRequests: requests.length,
      bootMs: ready - started,
      importToWaveMs: waves - importing,
      additionalSaveMs: saved - waves,
      reloadMs: reopened - saved,
      playClickCommandToMeterMs: sound - play,
      sustainedMs: actual,
      edits: iteration,
      displayMs: stats(measurement.intervals),
      inputToNextAnimationCallbackMs: stats(measurement.inputs),
      longTasksMs: stats(measurement.tasks),
      diagnostic,
      errors,
    }
    console.log(JSON.stringify(result, null, 2))
    writeFileSync(results, JSON.stringify(result, null, 2))
    if (
      errors.length ||
      diagnostic.audio.deviceStats?.underrunEvents ||
      diagnostic.audio.faults ||
      diagnostic.audio.gaps ||
      diagnostic.audio.underruns ||
      diagnostic.recording.incomplete
    )
      throw Error('See benchmark errors and audio diagnostics.')
  } finally {
    await browser.close()
  }
}
try {
  await main()
} finally {
  server.kill()
}
