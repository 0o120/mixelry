import { chromium } from '@playwright/test'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  windowsHide: true,
  env: { ...process.env, MX_PORT: '4493' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
try {
  await once(server.stdout, 'data')
  for (const name of ['shell', 'chromium', 'chrome', 'msedge']) {
    const browser = await chromium.launch({
      channel: name === 'shell' ? undefined : name,
      headless: true,
      args: [
        '--disable-gpu',
        '--disable-blink-features=WebGPU',
        '--use-fake-device-for-media-stream',
        '--use-file-for-fake-audio-capture=' + resolve('.test-data/mic.wav'),
        '--mute-audio',
      ],
    })
    try {
      for (const permissions of [[], ['microphone']]) {
        const page = await browser.newPage({ permissions })
        await page.goto('http://127.0.0.1:4493/mixelry/')
        console.log(
          name,
          browser.version(),
          permissions,
          await page.evaluate(async () => {
            const result = {}
            let ctx
            try {
              ctx = new AudioContext({ sampleRate: 48000 })
              await ctx.resume()
              result.context = ctx.state
            } catch (e) {
              result.ctxError = e.name + ' ' + e.message
            }
            try {
              const device = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: false,
                  autoGainControl: false,
                  noiseSuppression: false,
                  channelCount: { ideal: 2 },
                },
              })
              const settings = device.getAudioTracks()[0].getSettings()
              result.channels = settings.channelCount
              result.rate = settings.sampleRate
              result.devices = (await navigator.mediaDevices.enumerateDevices()).filter(
                (t) => t.kind === 'audioinput',
              ).length
              device.getTracks().forEach((t) => t.stop())
            } catch (e) {
              result.error = e.name + ' ' + e.message
            }
            await ctx?.close()
            return result
          }),
        )
        await page.close()
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.kill()
}
