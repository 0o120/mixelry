import { defineConfig } from '@playwright/test'
import { resolve } from 'node:path'

const port = Number(process.env.MX_PORT || 4187)
const path = process.env.MX_PATH || '/mixelry/'
const args = [
  '--disable-gpu',
  '--disable-blink-features=WebGPU',
  '--use-fake-device-for-media-stream',
  '--use-file-for-fake-audio-capture=' + resolve('.test-data/mic.wav'),
  '--mute-audio',
]
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results',
  workers: 1,
  globalSetup: './tests/e2e/setup.ts',
  reporter: 'list',
  timeout: 90000,
  expect: { timeout: 8000 },
  use: {
    actionTimeout: 8000,
    baseURL: 'http://127.0.0.1:' + port + path,
    acceptDownloads: true,
    viewport: { width: 1366, height: 768 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    ...['chromium', 'chrome', 'msedge'].map((name) => ({
      name,
      use: { browserName: 'chromium' as const, channel: name, launchOptions: { args } },
    })),
    {
      name: 'firefox',
      use: {
        browserName: 'firefox',
        launchOptions: {
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
            'dom.webgpu.enabled': false,
          },
        },
      },
    },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'node scripts/serve.mjs',
    url: 'http://127.0.0.1:' + port + path,
    reuseExistingServer: false,
  },
})
