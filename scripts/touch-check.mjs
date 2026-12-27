import { chromium } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const port = process.env.MX_PORT ?? '4481'
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  windowsHide: true,
  env: { ...process.env, MX_PORT: port },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const results = []
const repeats = Number(process.env.MX_REPEATS ?? 4)
try {
  await once(server.stdout, 'data')
  const browser = await chromium.launch({
    channel: process.env.MX_BROWSER_CHANNEL ?? 'chrome',
    args: ['--mute-audio', '--disable-gpu'],
  })
  try {
    for (let i = 0; i < repeats; i++) {
      const p = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true })
      p.setDefaultTimeout(7000)
      const button = (name) => p.getByRole('button', { name, exact: true })
      await p.goto('http://127.0.0.1:' + port + '/mixelry/')
      await p.locator('.busy').waitFor({ state: 'hidden' })
      await button('Add instrument track').click()
      await button('Performance').click()
      await button('Create live set').click()
      await p.getByLabel('Launch grid').selectOption('beat')
      await button('Select Scene 1 · Prism 1').click()
      await p.evaluate(() => {
        window.levels = []
        const monitor = () => {
          window.levels.push([
            performance.now(),
            document.querySelector('#clock').textContent,
            Number(document.querySelector('.master-meter .meter').style.getPropertyValue('--a')),
          ])
          requestAnimationFrame(monitor)
        }
        monitor()
      })
      for (let j = 0; j < 2; j++) {
        if (j) await p.getByLabel('Overdub as layer').check()
        await button('Record cell').click()
        await button('Finish cell recording').waitFor()
        await p.waitForTimeout(735)
        await p.getByTitle('Play cell C4', { exact: true }).click()
        await p.waitForTimeout(220)
        await button('Finish cell recording').click()
        await button('Record cell').waitFor()
      }
      await button('Stop').click()
      await button('Return to start').click()
      await button('Capture launches').click()
      await p.evaluate(() => (window.levels = []))
      await button('Launch Scene 1').click()
      await p.waitForTimeout(2000)
      const readings = await p.evaluate(() => window.levels)
      await button('Stop').click()
      await button('Save portable project').click()
      const download = p.waitForEvent('download')
      await button('Download full history').click()
      const bytes = readFileSync(await (await download).path())
      const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12)))
      const song = project.revisions.find((r) => r.id === project.head).song
      const parts = song.liveSets[0].scenes[0].cells[0].clips
      await button('Export').click()
      const print = p.waitForEvent('download')
      await button('Render mix').click()
      const wav = await (await print).path()
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', wav, '-f', 'f32le', '-'], {
        maxBuffer: 3000000,
      })
      let peak = 0
      for (let offset = 0; offset < pcm.length; offset += 4)
        peak = Math.max(peak, Math.abs(pcm.readFloatLE(offset)))
      const obs = {
        index: i,
        renderPeak: peak,
        frames: pcm.length / 8,
        notes: parts.map((c) => ({ length: c.length, notes: c.notes.map((n) => [n.tick, n.duration]) })),
        visible: readings.filter((r) => r[2] > 0.1).length,
        maxMeter: Math.max(...readings.map((r) => r[2])),
      }
      console.log(JSON.stringify(obs))
      results.push(obs)
      await p.close()
    }
  } finally {
    await browser.close()
  }
} finally {
  server.kill()
}
for (const proof of results) {
  assert(proof.maxMeter > 0.1)
  assert(proof.renderPeak > 0.01)
  assert(proof.visible > 5)
}
