/** Standalone test. Serve the measurement bundle from memory on loopback only. */
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from '@playwright/test'
import { build } from 'vite'

declare global {
  interface Window {
    residencyTest: typeof import('./media-residency-entry')
  }
}

const bundles = await build({
  base: './',
  configFile: false,
  publicDir: false,
  envDir: false,
  logLevel: 'error',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: 'tests/media-residency-entry.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'entry.js' },
    },
  },
})
const pages = new Map<string, string | Uint8Array>([
  [
    '',
    '<!doctype html><meta charset=utf-8><link rel="icon" href="data:,"><script type="module" src="./run.js"></script>',
  ],
  ['run.js', 'import * as tests from "./entry.js"; window.residencyTest=tests'],
])
for (const bundle of Array.isArray(bundles) ? bundles : [bundles]) {
  if (!('output' in bundle)) throw Error('Missing measurement build.')
  for (const item of bundle.output) pages.set(item.fileName, item.type === 'asset' ? item.source : item.code)
}
const server = createServer((req, res) => {
  const key = req.url?.replace(/^\/mixelry\//, '') ?? ''
  const data = pages.get(key)
  if (!data) {
    res.writeHead(404)
    res.end()
    return
  }
  res.setHeader('Content-Type', key ? 'text/javascript' : 'text/html')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval' blob:; img-src 'self' data:; connect-src 'self' blob: data:",
  )
  res.end(data)
})
const port = Number(process.env.MX_RESIDENCY_PORT ?? 4692)
server.listen(port, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + port + '/mixelry/'
try {
  const browser = await chromium.launch({
    channel: process.argv.includes('--edge') ? 'msedge' : 'chrome',
    args: ['--disable-gpu', '--mute-audio'],
  })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('requestfailed', (request) => errors.push(request.url()))
    await page.route('**/*', (route) =>
      route.request().url().startsWith(origin) ? route.continue() : route.abort(),
    )
    await page.goto(origin)
    await page.waitForFunction(() => !!window.residencyTest)
    const environment = await page.evaluate(() => ({
      isolation: crossOriginIsolated,
      shared: typeof SharedArrayBuffer === 'function',
    }))
    assert.equal(environment.isolation, false)
    assert.equal(environment.shared, false)
    const session = await page.context().newCDPSession(page)
    // Renderer backing stores exclude active worker heaps, Blob storage and native audio caches.
    const measure = async () => (await session.send('Runtime.getHeapUsage')).backingStorageSize
    let peak = await measure()
    const timer = setInterval(
      () =>
        void measure().then(
          (n) => {
            peak = Math.max(peak, n)
          },
          () => {},
        ),
      100,
    )
    try {
      const stages = []
      for (let n = 0; n < 6; n++) stages.push(await page.evaluate(() => window.residencyTest.addTake()))
      assert.equal(stages.at(-1)!.paged, 4)
      const history = await page.evaluate(() => window.residencyTest.checkHistory())
      await session.send('HeapProfiler.collectGarbage')
      const retained = await measure()
      clearInterval(timer)
      assert.ok(retained >= stages.at(-1)!.afterBytes)
      assert.ok(retained < stages.at(-1)!.withoutPagingBytes)
      const previewMs = await page.evaluate(() => window.residencyTest.previewCost())
      assert.deepEqual(errors, [])
      console.log(
        JSON.stringify(
          { browser: browser.version(), ...environment, stages, history, peak, retained, previewMs },
          null,
          2,
        ),
      )
    } finally {
      clearInterval(timer)
    }
  } finally {
    await browser.close()
  }
} finally {
  server.close()
  server.closeAllConnections()
}
