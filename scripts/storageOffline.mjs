/** Lifecycle test against an in-memory snapshot of dist. The control module
 * is served by this test server only and never written to the deploy tree. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'vite'
import { createShell, shellEntry, isSeparationRuntime } from './storage-shell.mjs'

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}
const files = new Map()
async function collect(root, prefix = '') {
  for (const item of await readdir(root, { withFileTypes: true })) {
    const name = prefix + item.name
    if (item.name.startsWith('.') || name.endsWith('.map') || name === 'mixelry-sw.js') continue
    if (item.isDirectory()) {
      if (!['models', 'packs'].includes(name)) await collect(resolve(root, item.name), name + '/')
    } else if (item.isFile()) files.set(name, await readFile(resolve(root, item.name)))
  }
}
await collect(resolve(process.env.MX_DIST || 'dist'))
const fixture = await build({
  configFile: false,
  base: './',
  logLevel: 'error',
  build: {
    write: false,
    target: 'es2022',
    lib: { entry: resolve('src/storage/offline.ts'), formats: ['es'] },
  },
})
const chunk = (Array.isArray(fixture) ? fixture[0] : fixture).output.find((file) => file.type === 'chunk')
files.set('storage-control.js', Buffer.from(chunk.code))
const worklet = [...files.keys()].find((name) => /worklet-.*\.js$/.test(name))
assert.ok(worklet, 'Run a production build with the worklet before this test.')
const manifest = JSON.parse(files.get('manifest.webmanifest'))
const html = files.get('index.html').toString()
const routes = new Map()
function publish(scope, revision, failed = false) {
  const snapshot = new Map(files)
  snapshot.set('index.html', Buffer.from(html.replace('<html ', '<html data-deploy="' + revision + '" ')))
  const entries = Array.from(snapshot, ([path, data]) => shellEntry(path, data))
  const shell = createShell(entries, manifest)
  snapshot.set('mixelry-sw.js', Buffer.from(shell.code))
  if (failed) {
    const corrupted = Buffer.from(snapshot.get(worklet))
    corrupted[corrupted.length - 1] ^= 1
    snapshot.set(worklet, corrupted)
  }
  routes.set(scope, snapshot)
  return shell
}

let disconnected = false
const offlineNetwork = []
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1/').pathname)
  if (disconnected) {
    if (!path.endsWith('mixelry-sw.js')) offlineNetwork.push(path)
    res.writeHead(503).end('No network')
    return
  }
  if (path === '/observer.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>Observer')
    return
  }
  if (path.endsWith('/other-app.js')) {
    res
      .writeHead(200, { 'Content-Type': 'text/javascript' })
      .end("self.addEventListener('fetch', event => event.respondWith(fetch(event.request)))")
    return
  }
  const scope = path.startsWith('/mixelry/') ? '/mixelry/' : '/'
  const name = path.slice(scope.length) || 'index.html'
  const data = routes.get(scope)?.get(name)
  if (!data) {
    res.writeHead(404).end()
    return
  }
  res
    .writeHead(200, {
      'Content-Type': mime[extname(name)] ?? 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(data.byteLength),
    })
    .end(data)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port

async function action(page, op, enabled) {
  return page.evaluate(
    async ({ name, enabled }) => {
      const controls = await import('./storage-control.js')
      return controls[name](enabled)
    },
    { name: op, enabled },
  )
}

async function waitForWorker(page, scope, waiting = false) {
  await page.waitForFunction(
    async ({ scope, waiting }) => {
      const reg = await navigator.serviceWorker.getRegistration(scope)
      return reg?.active?.state === 'activated' && !reg.installing && !!reg.waiting === waiting
    },
    { scope: origin + scope, waiting },
    { timeout: 15_000 },
  )
}

async function openStudio(page, scope, revision) {
  const response = await page.goto(origin + scope)
  assert.equal(response.status(), 200)
  await page.locator('#root button').first().waitFor({ state: 'attached', timeout: 15_000 })
  assert.equal(await page.evaluate(() => document.documentElement.dataset.deploy), revision)
  return response.fromServiceWorker()
}

async function offline(page, context, scope, revision, optional = false) {
  disconnected = true
  offlineNetwork.length = 0
  await context.setOffline(true)
  try {
    assert.ok(await openStudio(page, scope, revision), 'The service worker should serve offline navigation.')
    assert.equal(await action(page, 'offlineReady'), true)
    assert.equal(await action(page, 'offlineSeparationReady'), optional)
    const result = await page.evaluate(
      async ({ worklet, paths }) => {
        for (const path of paths) {
          const r = await fetch('./' + path)
          if (r.status !== 200 || !(await r.arrayBuffer()).byteLength)
            throw new Error('Missing cached asset ' + path)
        }
        const audioAvailable = typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function'
        if (audioAvailable) {
          const audio = new AudioContext({ sampleRate: 48000 })
          try {
            await audio.audioWorklet.addModule('./' + worklet)
          } finally {
            await audio.close()
          }
        }
        return { controlled: !!navigator.serviceWorker.controller, audioAvailable }
      },
      { worklet, paths: [...files.keys()].filter((path) => optional || !isSeparationRuntime(path)) },
    )
    assert.ok(result.controlled)
    if (!result.audioAvailable) {
      assert.equal(context.browser().browserType().name(), 'webkit')
      console.log(
        'Playwright WebKit exposes no AudioContext or AudioWorkletNode. Worklet bytes fetched, execution unavailable.',
      )
    }
  } finally {
    await context.setOffline(false)
    disconnected = false
  }
  assert.deepEqual(offlineNetwork, [])
}

async function scenario(browser) {
  const root = publish('/', 'A')
  publish('/mixelry/', 'A')
  const context = await browser.newContext({ serviceWorkers: 'allow' })
  const foreign = [],
    pageErrors = []
  context.on('request', (req) => {
    if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== origin) foreign.push(req.url())
  })
  context.on('weberror', (event) => pageErrors.push(event.error().message))
  const observer = await context.newPage()
  await observer.goto(origin + '/observer.html')
  const supported = await observer.evaluate(() => !!navigator.serviceWorker && !!window.caches)
  if (!supported) {
    console.log(
      browser.browserType().name(),
      browser.version(),
      'Service workers unavailable in this profile',
    )
    await context.close()
    return
  }
  await observer.evaluate(async () => {
    await caches.open('another-app')
    localStorage.setItem('sentinel', 'retain')
  })
  const pages = new Map()
  for (const scope of ['/mixelry/', '/']) {
    const page = await context.newPage()
    pages.set(scope, page)
    if (process.env.STORAGE_DEBUG) {
      page.on('console', (msg) => console.log(msg.type(), msg.text()))
      page.on('pageerror', (error) => console.log('Error', error.message))
    }
    assert.equal(await openStudio(page, scope, 'A'), false)
    assert.equal(await action(page, 'offlineReady'), false)
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false)
    await action(page, 'enableOffline')
    await waitForWorker(observer, scope)
    assert.equal(await action(page, 'offlineReady'), true)
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false)
    if (browser.browserType().name() === 'chromium' && scope === '/mixelry/') {
      const cdp = await context.newCDPSession(page)
      const status = await cdp.send('Page.getInstallabilityErrors')
      console.log(
        'Installability checks',
        status.installabilityErrors.map((e) => e.errorId),
      )
      assert.deepEqual(status.installabilityErrors, [])
      await cdp.detach()
    }
    await offline(page, context, scope, 'A')
  }

  const scope = '/mixelry/'
  const old = pages.get(scope)
  const cacheNames = () => observer.evaluate(() => caches.keys())
  assert.equal((await cacheNames()).length, 3)
  if (root.optionalFiles) {
    await action(old, 'setOfflineSeparation', true)
    await offline(old, context, scope, 'A', true)
    assert.equal(await action(pages.get('/'), 'offlineSeparationReady'), false)
    await action(old, 'setOfflineSeparation', false)
    assert.equal(await action(old, 'offlineSeparationReady'), false)
    assert.equal(await action(old, 'offlineReady'), true)
    console.log('Verified optional runtime', root.optionalFiles, 'files', root.optionalBytes, 'bytes')
  }
  await old.evaluate(async (worklet) => {
    const prefix = 'mixelry:offline:v1:' + encodeURIComponent(location.pathname) + '@'
    const key = (await caches.keys()).find((name) => name.startsWith(prefix))
    const cache = await caches.open(key)
    if (!(await cache.delete('./' + worklet))) throw new Error('Expected worklet file in shell cache')
  }, worklet)
  assert.equal(await action(old, 'offlineReady'), false)
  await action(old, 'enableOffline')
  assert.equal(await action(old, 'offlineReady'), true)
  // A torn deployment with the right length and wrong contents must fail.
  publish(scope, 'B', true)
  await assert.rejects(action(old, 'enableOffline'))
  assert.equal(await action(old, 'offlineReady'), true)
  assert.equal((await cacheNames()).length, 3)
  await offline(old, context, scope, 'A')

  publish(scope, 'C')
  await old.evaluate(() => {
    window.openSession = 'still running'
  })
  await action(old, 'enableOffline')
  await waitForWorker(observer, scope, true)
  assert.equal((await cacheNames()).length, 4)
  assert.equal(await old.evaluate(() => window.openSession), 'still running')
  assert.equal(await old.evaluate(() => document.documentElement.dataset.deploy), 'A')
  await old.close()
  await waitForWorker(observer, scope)
  const updated = await context.newPage()
  await offline(updated, context, scope, 'C')
  assert.equal((await cacheNames()).length, 3)

  // Removing one shell cannot disturb either a sibling shell or project data.
  await action(updated, 'removeOffline')
  assert.equal(await action(updated, 'offlineReady'), false)
  assert.equal((await cacheNames()).length, 2)
  assert.equal(await action(pages.get('/'), 'offlineReady'), true)
  await action(pages.get('/'), 'removeOffline')
  assert.deepEqual(await cacheNames(), ['another-app'])
  assert.equal(await observer.evaluate(() => localStorage.getItem('sentinel')), 'retain')
  await updated.close()
  await pages.get('/').close()
  assert.deepEqual(foreign, [])
  assert.deepEqual(pageErrors, [])
  await context.close()
  const collision = await browser.newContext()
  const other = await collision.newPage()
  await openStudio(other, scope, 'C')
  await other.evaluate(async () => {
    await navigator.serviceWorker.register('./other-app.js', { scope: './' })
  })
  await other.waitForFunction(
    async () => {
      const rows = await navigator.serviceWorker.getRegistrations()
      return rows.some(
        (row) => row.active?.scriptURL.endsWith('/other-app.js') && row.active.state === 'activated',
      )
    },
    null,
    { timeout: 5000 },
  )
  if (process.env.STORAGE_DEBUG)
    console.log(
      'Foreign registration',
      await other.evaluate(async () => {
        const r = await navigator.serviceWorker.getRegistration(location.href)
        return {
          href: location.href,
          base: document.baseURI,
          scope: r?.scope,
          active: r?.active?.scriptURL,
          registrations: (await navigator.serviceWorker.getRegistrations()).map((row) => [
            row.scope,
            row.active?.scriptURL,
          ]),
          waiting: r?.waiting?.scriptURL,
          installing: r?.installing?.scriptURL,
        }
      }),
    )
  await assert.rejects(action(other, 'enableOffline'), /different app/)
  await assert.rejects(action(other, 'removeOffline'), /different app/)
  await collision.close()
  console.log(
    browser.browserType().name(),
    browser.version(),
    'offline lifecycle passed',
    root.files,
    'files',
    root.bytes,
    'bytes including test controls',
  )
}

try {
  const selected = process.argv.slice(2)
  for (const driver of [chromium, firefox, webkit]) {
    if (selected.length ? !selected.includes(driver.name()) : driver !== chromium) continue
    const browser = await driver.launch({
      headless: true,
      args: driver === chromium ? ['--disable-gpu'] : [],
    })
    try {
      await scenario(browser)
    } finally {
      disconnected = false
      await browser.close()
    }
  }
} finally {
  server.close()
}
