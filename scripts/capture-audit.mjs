import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
const port = process.env.MX_PORT ?? '4466'
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  windowsHide: true,
  env: { ...process.env, MX_PORT: port },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const channel = process.env.MX_BROWSER_CHANNEL ?? 'chromium'
const iterations = Number(process.env.MX_REPEATS ?? 8)
const mic = resolve('.test-data/mic.wav')
const signal = resolve('.test-data/Pulse stereo.flac')
const failed = []
try {
  await once(server.stdout, 'data')
  const browser = await chromium.launch({
    channel: channel === 'shell' ? undefined : channel,
    args: [
      '--disable-gpu',
      '--disable-blink-features=WebGPU',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + mic,
      '--mute-audio',
    ],
  })
  try {
    for (let run = 0; run < iterations; run++) {
      const context = await browser.newContext({
        viewport: { width: 1366, height: 768 },
        permissions: ['microphone'],
      })
      try {
        const page = await context.newPage()
        const btn = (name) => page.getByRole('button', { name, exact: true })
        const enter = async (name, value) => {
          const input = page.getByRole('spinbutton', { name, exact: true })
          await input.fill(String(value))
          await input.press('Enter')
        }
        await page.goto('http://127.0.0.1:' + port + '/mixelry/')
        await page.locator('.busy').waitFor({ state: 'hidden' })
        await page.locator('input[type=file]').setInputFiles(signal)
        await page.locator('.clip').first().waitFor()
        await page.evaluate(() => {
          window.seen = []
          let last = ''
          new MutationObserver(() => {
            const state = document.querySelector('#transport-state')?.textContent
            const toast = document.querySelector('.toast')?.textContent
            const text = [state, toast].join(' ')
            if (text !== last) {
              window.seen.push([Math.round(performance.now()), text])
              last = text
            }
          }).observe(document.body, { childList: true, subtree: true, characterData: true })
        })
        await page.locator('.position').click()
        await enter('Selection start', 20001)
        await enter('Selection end', 51819)
        await btn('Close').click()
        const physical = run % 3 === 2 && channel !== 'shell'
        if (physical) await btn('Add audio track').click()
        await btn('Input and count-in').click()
        if (physical) {
          await btn('Connect input').click()
          await page.getByLabel('Monitor through headphones').waitFor({ timeout: 4000 })
        } else await page.getByLabel('Record from', { exact: true }).selectOption('master')
        await page.getByLabel('Punch into time selection').check()
        await enter('Pre-roll', 325)
        await enter('Post-roll', 225)
        await btn('Start recording').click()
        await page
          .waitForFunction(
            () =>
              window.seen.some(
                ([, s]) =>
                  s.includes('Take saved') ||
                  s.includes('Recording incomplete') ||
                  s.includes('Stopped before'),
              ),
            {},
            { timeout: 5500 },
          )
          .catch(() => {})
        const labels = await page
          .locator('.clip')
          .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
        const events = await page.evaluate(() => window.seen)
        if (await page.getByRole('dialog').count()) {
          console.log(await page.getByRole('dialog').textContent())
          failed.push(run)
          continue
        }
        await page.locator('footer [title="Audio diagnostics"]').click()
        const result = page.waitForEvent('download')
        await btn('Export diagnostics').click()
        const diagnostics = JSON.parse(readFileSync(await (await result).path(), 'utf8'))
        const { interruptions, skippedDeviceFrames, deviceStats, gaps } = diagnostics.audio
        console.log(
          JSON.stringify({
            index: run,
            path: physical ? 'simulated-input' : 'bus',
            labels,
            events,
            interruptions,
            skippedDeviceFrames,
            deviceStats,
            gaps,
          }),
        )
        if (!labels.at(-1)?.includes('20001 to 51819') || gaps || diagnostics.recording.incomplete)
          failed.push(run)
      } finally {
        await context.close()
      }
    }
  } finally {
    await browser.close()
  }
} finally {
  server.kill()
}
assert.deepEqual(failed, [])
