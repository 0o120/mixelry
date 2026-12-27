import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { chromium, firefox, webkit, type Page } from '@playwright/test'
import { build } from 'vite'

declare global {
  interface Window {
    mediaTest: typeof import('./media-cache-entry')
  }
}

const seconds = Number(process.env.MX_STREAM_SECONDS ?? '181.125')
assert.ok(seconds >= 180 && seconds <= 7200)
mkdirSync('artifacts', { recursive: true })
const fixture = resolve('artifacts/media-compressed-' + seconds + '.mp3')
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=0.25*sin(2*PI*997*t)|0.18*cos(2*PI*1709*t):s=48000:d=' + seconds,
  '-c:a',
  'libmp3lame',
  '-b:a',
  '192k',
  fixture,
])
const buildOutput = await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  base: './',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: 'scripts/media-cache-entry.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'test.js' },
    },
  },
})
const files = new Map<string, string | Uint8Array>([
  [
    '',
    '<!doctype html><meta charset=utf-8><link rel="icon" href="data:,"><input type="file"><script type=module src="run.js"></script>',
  ],
  ['run.js', 'import * as api from "./test.js"; window.mediaTest=api;'],
  [
    'inject.js',
    `self.onmessage = async ({data}) => {
    try {
      const handle = await data.createSyncAccessHandle()
      try {
        const byte = new Uint8Array(1)
        if (handle.read(byte,{at:4096}) !== 1) throw new Error("Fixture read failed")
        byte[0] ^= 1
        if (handle.write(byte,{at:4096}) !== 1) throw new Error("Fixture write failed")
        handle.flush()
      } finally { handle.close() }
      postMessage("ok")
    } catch(error) { postMessage(String(error)) }
  }`,
  ],
])
for (const bundle of Array.isArray(buildOutput) ? buildOutput : [buildOutput]) {
  if (!('output' in bundle)) throw new Error('Missing media test build')
  for (const file of bundle.output) files.set(file.fileName, file.type === 'asset' ? file.source : file.code)
}
const shell = [...files.keys()].map((path) => './' + path)
files.set(
  'offline.js',
  [
    'self.addEventListener("install",e=>e.waitUntil(caches.open("media-test").then(c=>c.addAll(' +
      JSON.stringify(shell) +
      '))));',
    'self.addEventListener("fetch",e=>e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request))));',
  ].join(''),
)
const server = createServer((req, res) => {
  const match = req.url?.match(/^\/(native|blocked|quota|webcodecs)\/mixelry\/(.*)$/)
  if (!match) {
    res.writeHead(404).end()
    return
  }
  const [, mode, key] = match
  const data = files.get(key)
  if (!data) {
    res.writeHead(404).end()
    return
  }
  const prefix = !/worker-/.test(key)
    ? ''
    : mode === 'webcodecs'
      ? 'Object.defineProperty(navigator,"storage",{value:undefined}); Object.defineProperty(globalThis,"WebAssembly",{value:undefined});'
      : mode === 'blocked'
        ? 'Object.defineProperty(navigator,"storage",{value:undefined});'
        : mode === 'quota'
          ? 'Object.defineProperty(navigator.storage,"estimate",{value:async()=>({quota:64,usage:63})});'
          : ''
  res.setHeader('Content-Type', key ? 'text/javascript' : 'text/html')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval' blob:; img-src 'self' data:; connect-src 'self' blob: data:",
  )
  res.end(prefix ? prefix + (typeof data === 'string' ? data : Buffer.from(data).toString()) : data)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address !== 'object') throw new Error('No listen address')
const host = 'http://127.0.0.1:' + address.port
try {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chrome']) {
    const engine = { chrome: chromium, msedge: chromium, chromium, firefox, webkit }[name]
    assert.ok(engine)
    const browser = await engine.launch(
      engine === chromium
        ? {
            channel: name === 'chromium' ? undefined : name,
            args: ['--disable-gpu', '--mute-audio'],
          }
        : {},
    )
    const context = await browser.newContext()
    try {
      const errors: string[] = []
      const open = async (mode: string) => {
        const page = await context.newPage()
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text())
        })
        await page.goto(host + '/' + mode + '/mixelry/')
        await page.waitForFunction(() => !!window.mediaTest)
        return page
      }
      const read = async (page: Page, label: string) => {
        await page.locator('input').setInputFiles(fixture)
        const result = await page.evaluate(() => window.mediaTest.inspectMedia())
        console.log(name, label, JSON.stringify(result))
        assert.equal(result.frames, Math.round(seconds * 48000))
        assert.equal(result.rate, 48000)
        assert.equal(result.stream?.missingFrames, 0)
        assert.ok(result.stream && result.stream.evictions > 0 && result.stream.maxCacheBytes <= 1048576)
        assert.ok(result.peakBytes <= 16 * 1048576)
        assert.ok(result.correlations.every((r) => r > 0.99))
        return result
      }
      const first = await open('native')
      console.log(
        name,
        'reported quota',
        await first.evaluate(async () => (await navigator.storage?.estimate?.())?.quota),
      )
      const initial = await read(first, 'initial')
      if (engine !== webkit) assert.equal(initial.backing, 'opfs')
      const second = await open('native')
      if (initial.backing === 'opfs') {
        await second.evaluate(() => window.mediaTest.sentinel(true))
        const held = await second.evaluate(() => window.mediaTest.cleanupDecodedCache())
        assert.deepEqual(held, { files: 0, bytes: 0, kept: 1 })
      }
      const cached = await first.evaluate(async () => {
        if (!navigator.serviceWorker) return false
        await navigator.serviceWorker.register('./offline.js')
        await navigator.serviceWorker.ready
        return true
      })
      await first.reload()
      await first.waitForFunction(() => !!window.mediaTest)
      if (cached) {
        assert.ok(await first.evaluate(() => !!navigator.serviceWorker.controller))
        await context.setOffline(true)
        await first.reload()
      }
      const again = await read(first, cached ? 'offline' : 'reload')
      await context.setOffline(false)
      assert.equal(again.cacheDigest, initial.cacheDigest)
      assert.equal(again.outputDigest, initial.outputDigest)
      assert.equal(again.modified, initial.modified)
      await first.evaluate(() => window.mediaTest.releaseMedia())
      await first.close()
      if (initial.backing === 'opfs') {
        await second.evaluate((id) => window.mediaTest.alterDerivedCache(id), initial.id)
        const fallback = await read(second, 'corrupt cache')
        assert.equal(fallback.backing, 'blob')
        assert.equal(fallback.cacheDigest, initial.cacheDigest)
        const removed = await second.evaluate(() => window.mediaTest.cleanupDecodedCache())
        assert.equal(removed.files, 1)
        assert.equal(await second.evaluate(() => window.mediaTest.sentinel(false)), 'unrelated')
      }
      await second.close()
      if (seconds <= 3600) {
        for (const mode of ['blocked', 'quota']) {
          const page = await open(mode)
          const result = await read(page, mode)
          assert.equal(result.backing, 'blob')
          assert.equal(result.outputDigest, initial.outputDigest)
          assert.equal(result.cacheDigest, initial.cacheDigest)
          await page.close()
        }
      }
      if (process.env.MX_COMPARE_DECODERS === '1') {
        const local = await open('webcodecs')
        const fallback = await read(local, 'WebCodecs decoder')
        assert.equal(fallback.backing, 'blob')
        await local.close()
      }
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
      await browser.close()
    }
  }
} finally {
  server.close()
}
