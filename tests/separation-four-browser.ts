/** Explicitly opt in to a four-graph browser assessment. Never part of npm test or the app. */
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { build } from 'vite'
import { chromium } from '@playwright/test'
import { profiles, delivery, revision } from './separation-four-model'

declare global {
  interface Window {
    four: typeof import('./separation-four-lab')
  }
}
const options = process.argv.slice(2)
if (!options.includes('--online') && !options.includes('--offline'))
  throw Error('Use --online to permit a verified 150 MiB in-memory model download.')
const gpu = options.includes('--gpu')
const compiled = await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  base: './',
  logLevel: 'error',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    modulePreload: false,
    rolldownOptions: {
      input: 'tests/separation-four-lab.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'lab.js' },
    },
  },
})
const files = new Map<string, string | Uint8Array>([
  ['', '<!doctype html><link rel="icon" href="data:,"><script type="module" src="./start.js"></script>'],
  ['start.js', 'import * as four from "./lab.js";window.four=four;'],
])
for (const b of Array.isArray(compiled) ? compiled : [compiled]) {
  if (!('output' in b)) throw Error('Missing assessment build.')
  for (const item of b.output) files.set(item.fileName, item.type === 'asset' ? item.source : item.code)
}
const base = '/mixelry/'
const port = 4796
const host = 'http://127.0.0.1:' + port + base
let hideGpu = false
const server = createServer((req, res) => {
  if (req.method !== 'GET' || !req.url?.startsWith(base)) return res.writeHead(404).end()
  const name = req.url.slice(base.length)
  let data = files.get(name)
  if (!data) return res.writeHead(404).end()
  const policy =
    "default-src 'none'; worker-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src data:; connect-src 'self'"
  res.setHeader(
    'Content-Security-Policy',
    name ? policy : [policy, ...profiles.map((p) => p.url), delivery].join(' '),
  )
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Type',
    name ? (name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript') : 'text/html',
  )
  if (name.includes('separation-four-worker-'))
    data =
      (hideGpu ? 'Object.defineProperty(navigator,"gpu",{value:undefined});' : '') +
      (typeof data === 'string' ? data : Buffer.from(data).toString())
  res.end(data)
})
assert.ok([...files.keys()].some((k) => k.includes('separation-four-worker-')))
server.listen(port, '127.0.0.1')
await once(server, 'listening')
try {
  const browser = await chromium.launch({
    channel: options.includes('--edge') ? 'msedge' : 'chrome',
    headless: true,
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--disable-component-update',
      ...(gpu ? [] : ['--disable-gpu', '--disable-blink-features=WebGPU']),
    ],
  })
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    const calls: string[] = []
    const errors: string[] = []
    const allowed = profiles.map((p) => p.url)
    page.on('request', (r) => {
      if (!r.url().startsWith('https://')) return
      if (
        r.method() !== 'GET' ||
        r.postDataBuffer() ||
        r.headers().authorization ||
        r.headers().cookie ||
        r.headers().referer ||
        !(allowed.includes(r.url()) || r.url().startsWith(delivery))
      )
        errors.push('Unexpected remote request.')
      calls.push(allowed.includes(r.url()) ? 'Hub' : 'CDN')
    })
    page.on('console', (m) => {
      if (m.text().startsWith('Verified ')) console.error(m.text())
    })
    page.on('pageerror', (e) => errors.push(e.name))
    await page.goto(host)
    await page.waitForFunction(() => !!window.four)
    assert.deepEqual(calls, [])
    assert.equal(await page.evaluate(() => window.four.preflight()), true)
    if (options.includes('--offline')) {
      assert.deepEqual(calls, [])
      console.log('Worker preflight passed without model requests.')
    } else {
      const cdp = await page.context().newCDPSession(page)
      const before = await cdp.send('Runtime.getHeapUsage')
      const download = await page.evaluate(() => window.four.load())
      assert.equal(calls.filter((s) => s === 'Hub').length, 4)
      assert.deepEqual(errors, [])
      const loaded = await cdp.send('Runtime.getHeapUsage')
      const verified = calls.length
      const report: Record<string, unknown> = {
        revision,
        browser: browser.version(),
        downloadMs: download,
        requestKinds: calls.slice(),
        pageBackingBytes: { before: before.backingStorageSize, after: loaded.backingStorageSize },
      }
      const cancelled = await page.evaluate(() => window.four.run({ gpu: false, cancel: true }))
      assert.equal(cancelled.cancelled, true)
      report.cancelled = cancelled
      console.error('Cancellation while the first graph was running passed.')
      const cpu = await page.evaluate(
        (repeat) => window.four.run({ gpu: false, repeat }),
        options.includes('--suite') ? 12 : 2,
      )
      report.cpu = cpu
      console.error('CPU completed.')
      if (gpu) {
        report.graphics = await page.evaluate(() => window.four.run({ gpu: true }))
        console.error('WebGPU preference completed.')
      }
      hideGpu = true
      const fallback = await page.evaluate(() => window.four.run({ gpu: true }))
      report.forcedFallback = fallback
      assert.equal(fallback.provider, 'CPU')
      assert.ok(!!fallback.fallback)
      type Run = { runs: { seed: number; reconstructionPeak: number; digests: string[] }[] }
      const probes = (r: unknown) => (r as Run).runs
      assert.deepEqual(probes(cpu)[0].digests, probes(fallback)[0].digests)
      for (const run of [...probes(cpu), ...probes(fallback)]) assert.ok(run.reconstructionPeak < 1e-5)
      await page.evaluate(() => window.four.clear())
      await cdp.send('HeapProfiler.collectGarbage')
      report.finalBackingBytes = (await cdp.send('Runtime.getHeapUsage')).backingStorageSize
      assert.equal(calls.length, verified)
      assert.deepEqual(errors, [])
      assert.deepEqual(await page.evaluate(() => caches.keys()), [])
      console.log(JSON.stringify(report, null, 2))
    }
  } finally {
    await browser.close()
  }
} catch (error) {
  const message = String(error).replace(/https?:\/\/[^\s"'<>]+/g, '[redacted URL]')
  console.error(message.slice(0, 500))
  process.exitCode = 1
} finally {
  server.close()
  server.closeAllConnections()
}
