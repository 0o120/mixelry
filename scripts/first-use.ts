import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, type Browser } from '@playwright/test'
import { wave, decodeDownload } from '../tests/e2e/signals.ts'
import { watch } from '../tests/e2e/support.ts'

const option = (key: string, otherwise: string) =>
  process.argv.find((s) => s.startsWith('--' + key + '='))?.split('=')[1] || otherwise
const mode = option('mode', 'static')
const channel = option('browser', 'chrome')
const port = Number(process.env.MX_PORT ?? 4580)
const runs = Number(option('runs', mode === 'static' ? '3' : '1'))
assert(
  ['dev', 'static', 'preview', 'studio'].includes(mode) && ['chromium', 'chrome', 'msedge'].includes(channel),
)
assert(Number.isInteger(runs) && runs > 0 && runs <= 25)
const base = 'http://127.0.0.1:' + port
mkdirSync('artifacts', { recursive: true })
async function serve() {
  if (mode === 'static' || mode === 'studio') {
    const child = spawn(process.execPath, ['scripts/serve.mjs', ...(mode === 'studio' ? ['--studio'] : [])], {
      env: { ...process.env, MX_PORT: String(port), MX_ONE_PORT: mode === 'static' ? '1' : '0' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const ready = await Promise.race([
      once(child.stdout, 'data').then(() => true),
      once(child, 'exit').then(() => false),
    ])
    assert(ready, 'Static test server did not start')
    return async () => {
      child.kill()
    }
  }
  const vite = await import('vite')
  const listen = { host: '127.0.0.1', port, strictPort: true }
  if (mode === 'preview') {
    const server = await vite.preview({ preview: listen, logLevel: 'error' })
    return async () => {
      await server.close()
    }
  }
  const server = await vite.createServer({ server: { ...listen, hmr: false }, logLevel: 'error' })
  await server.listen()
  return async () => {
    await server.close()
  }
}

type Times = {
  ready: number
  action: number
  instrument: number
  signal: number
  drawn: number
  edit: number
  started: number
  played: number
  events: number
}
declare global {
  interface Window {
    firstUse: Times
  }
}
async function launch(browser: Browser, path: string) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true })
  page.setDefaultTimeout(mode === 'dev' ? 45000 : 16000)
  const errors = watch(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.addInitScript(() => {
    const t: Times = (window.firstUse = {
      ready: 0,
      action: 0,
      instrument: 0,
      signal: 0,
      drawn: 0,
      edit: 0,
      started: 0,
      played: 0,
      events: 0,
    })
    document.addEventListener(
      'pointerdown',
      (e) => {
        const name = (e.target as HTMLElement)?.closest('button')?.getAttribute('aria-label')
        if (!t.action && name === 'Add instrument track') t.action = performance.now()
        if (!t.instrument && name === 'Play C4') t.instrument = performance.now()
        if (!t.started && name === 'Play') t.started = performance.now()
        if (!t.signal) t.events++
      },
      true,
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 's') t.edit = performance.now()
      },
      true,
    )
    function observe() {
      if (!t.ready && document.querySelector('.timeline') && !document.querySelector('.busy'))
        t.ready = performance.now()
      if (!t.drawn && t.edit && document.querySelectorAll('.clip').length === 2) t.drawn = performance.now()
      const level = document
        .querySelector<HTMLElement>('.master-meter [data-level]')
        ?.style.getPropertyValue('--a')
      if (Number(level) > 0.02) {
        if (!t.signal && t.instrument) t.signal = performance.now()
        if (!t.played && t.started) t.played = performance.now()
      }
      requestAnimationFrame(observe)
    }
    requestAnimationFrame(observe)
  })
  try {
    const address = base + path
    await page.goto(address)
    await page.waitForFunction(() => !!window.firstUse.ready)
    await page.evaluate(() => document.fonts.ready)
    if (mode === 'dev') await page.waitForLoadState('networkidle')
    await button('Add instrument track').click()
    await button('Play C4').click()
    await page.waitForFunction(() => !!window.firstUse.signal)
    const instrument = await page.evaluate(() => window.firstUse)
    assert.equal(instrument.events, 2)
    await button('Undo').click()
    await page.locator('.clip').waitFor({ state: 'detached' })
    await button('Collapse lower panel').click()
    await page
      .locator('input[aria-label="Choose audio or project files"]')
      .setInputFiles({ name: 'Control.wav', mimeType: 'audio/wav', buffer: wave(44100, 2) })
    await page.locator('.clip canvas').waitFor()
    await page.getByText('Saved in this browser', { exact: true }).waitFor()
    await page.reload()
    await page.locator('.clip canvas').waitFor()
    await button('Play').click()
    await page.waitForFunction(() => !!window.firstUse.played)
    await button('Stop').click()
    await page.locator('.ruler').click({ position: { x: 205, y: 25 } })
    await page.keyboard.press('s')
    await page.waitForFunction(() => !!window.firstUse.drawn)
    const song = await page.evaluate(() => window.firstUse)
    await button('Undo').click()
    await page.waitForFunction(() => document.querySelectorAll('.clip').length === 1)
    await button('Export').click()
    const job = page.waitForEvent('download')
    await button('Render mix').click()
    const output = resolve('artifacts/first-use-' + mode + '-' + channel + '.wav')
    await (await job).saveAs(output)
    const decoded = decodeDownload(output)
    assert.equal(decoded.frames, 96000)
    assert(decoded.samples.some((v) => Math.abs(v) > 0.025))
    assert.deepEqual(errors, [])
    return {
      path,
      firstUseActions: instrument.events,
      coldReady: instrument.ready,
      firstActionToMeter: instrument.signal - instrument.action,
      pianoPressToMeter: instrument.signal - instrument.instrument,
      playPressToMeter: song.played - song.started,
      splitToAnimation: song.drawn - song.edit,
      renderedFrames: decoded.frames,
      errors,
    }
  } catch (e) {
    await page.screenshot({ path: 'artifacts/first-use-' + mode + '-failure.png' }).catch(() => {})
    console.error(
      'Observed application errors',
      errors.slice(0, 12),
      await page.locator('[role=alert]').allTextContents(),
    )
    throw e
  } finally {
    await page.context().close()
  }
}
const stop = await serve()
try {
  const browser = await chromium.launch({
    channel,
    args: [
      '--disable-gpu',
      '--disable-blink-features=WebGPU',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
    ],
  })
  try {
    const results = []
    for (let i = 0; i < runs; i++) {
      const path = mode !== 'static' || i % 2 ? '/' : '/mixelry/'
      const row = await launch(browser, path)
      results.push(row)
      console.log(row)
    }
    const build =
      mode === 'dev'
        ? 'Vite development'
        : readFileSync(resolve(process.env.MX_DIST ?? 'dist', 'index.html'), 'utf8').match(
            /index-[\w-]+.js/,
          )?.[0]
    const report = {
      time: new Date().toISOString(),
      build,
      mode,
      browser: channel,
      version: browser.version(),
      results,
    }
    writeFileSync('artifacts/first-use-' + mode + '-' + channel + '.json', JSON.stringify(report, null, 2))
  } finally {
    await browser.close()
  }
} finally {
  await stop()
}
