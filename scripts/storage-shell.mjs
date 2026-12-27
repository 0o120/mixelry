import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const filename = 'mixelry-sw.js'
const allowed = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.wasm',
  '.svg',
  '.ico',
  '.png',
  '.webp',
  '.woff2',
  '.woff',
  '.ttf',
  '.webmanifest',
  '.json',
  '.md',
  '.txt',
])

/** This entire function becomes a standalone classic worker. Keep its
 * dependencies local. Generated static paths never include project data. */
function installStudio(version, entries) {
  const scope = new URL(self.registration.scope)
  const prefix = 'mixelry:offline:v1:' + encodeURIComponent(scope.pathname) + '@'
  const cacheName = prefix + version
  const known = new Map(
    entries.map(([path, size, digest, extra]) => [new URL(path, scope).href, { size, digest, extra }]),
  )
  const group = (extra) => [...known.keys()].filter((url) => !!known.get(url).extra === extra)
  const start = new URL('index.html', scope).href
  const offlineFailure = () =>
    new Response('The offline studio is incomplete. Reconnect and reopen mixelry to finish updating.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })

  async function verified(url) {
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error' })
    if (response.status !== 200 || response.type !== 'basic') throw new Error('Offline file unavailable.')
    const expected = known.get(url)
    const bytes = await response.clone().arrayBuffer()
    if (bytes.byteLength !== expected.size) throw new Error('Offline file size changed during installation.')
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== expected.digest) {
      throw new Error('Offline file changed during installation.')
    }
    return response
  }

  async function ready(extra = false) {
    if (!(await caches.has(cacheName))) return false
    const cache = await caches.open(cacheName)
    const saved = new Set((await cache.keys()).map((request) => request.url))
    const paths = group(extra)
    return paths.length > 0 && paths.every((url) => saved.has(url))
  }

  async function removeExtra() {
    if (!(await caches.has(cacheName))) return
    const cache = await caches.open(cacheName)
    await Promise.all(group(true).map((url) => cache.delete(url)))
  }

  async function collect(repair = false, extra = false) {
    const cache = await caches.open(cacheName)
    const list = group(extra)
    let cursor = 0
    async function copy() {
      while (cursor < list.length) {
        const url = list[cursor++]
        if (repair && (await cache.match(url))) continue
        await cache.put(url, await verified(url))
      }
    }
    const outcomes = await Promise.allSettled([copy(), copy(), copy(), copy()])
    if (outcomes.some((item) => item.status === 'rejected') || !(await ready(extra))) {
      // Updates use a distinct content key. A partial update must not evict
      // the working shell of any running studio or other same-origin site.
      if (extra) await removeExtra()
      else if (!repair) await caches.delete(cacheName)
      throw new Error('Could not install a complete offline studio.')
    }
  }

  self.addEventListener('install', (event) => event.waitUntil(collect()))
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((name) => name.startsWith(prefix) && name !== cacheName)
              .map((name) => caches.delete(name)),
          ),
        ),
    )
  })

  self.addEventListener('message', (event) => {
    const request = event.data
    const port = event.ports[0]
    if (!port || request?.app !== 'mixelry' || request.version !== 1) return
    if (
      !['status', 'repair', 'separation-status', 'separation-enable', 'separation-remove'].includes(
        request.action,
      )
    )
      return
    event.waitUntil(
      (async () => {
        try {
          if (request.action === 'repair') await collect(true)
          if (request.action === 'separation-enable') await collect(true, true)
          if (request.action === 'separation-remove') await removeExtra()
          const extra = request.action.startsWith('separation-')
          port.postMessage({
            app: 'mixelry',
            ready: request.action === 'separation-remove' || (await ready(extra)),
          })
        } catch {
          port.postMessage({ app: 'mixelry', ready: false })
        }
      })(),
    )
  })

  self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'GET' || request.headers.has('Range')) return
    const url = new URL(request.url)
    if (url.origin !== scope.origin) return
    const navigation =
      request.mode === 'navigate' &&
      (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html')
    const target = navigation ? start : url.href
    if (!known.has(target)) return
    event.respondWith(
      (async () => {
        const cached = await caches.match(target, { cacheName })
        if (cached) return cached
        // A tab controlled before explicit removal remains alive until closed.
        // Do not recreate a removed cache or fetch unrelated application URLs.
        if (!(await caches.has(cacheName))) return fetch(request)
        try {
          return await verified(target)
        } catch {
          return offlineFailure()
        }
      })(),
    )
  })
}

export function shellEntry(path, bytes) {
  const url = path.split('/').map(encodeURIComponent).join('/')
  const base = [url, bytes.byteLength, createHash('sha256').update(bytes).digest('base64')]
  return isSeparationRuntime(path) ? [...base, 1] : base
}

export function isSeparationRuntime(path) {
  return /^assets\/(?:separation-worker-|ort-wasm-|ort\.webgpu-)/.test(path)
}

async function inventory(directory, base = '') {
  const entries = []
  for (const file of await readdir(directory, { withFileTypes: true })) {
    const path = base + file.name
    if (file.name.startsWith('.') || file.name.endsWith('.map') || path === filename) continue
    if (file.isSymbolicLink()) throw new Error('Unexpected link in static build.')
    if (file.isDirectory()) {
      if (['models', 'packs'].includes(path)) continue
      entries.push(...(await inventory(join(directory, file.name), path + '/')))
    } else {
      if (!file.isFile() || !allowed.has(extname(path).toLowerCase()))
        throw new Error('Review unrecognized shell file ' + path)
      const bytes = await readFile(join(directory, file.name))
      entries.push(shellEntry(path, bytes))
    }
  }
  return entries
}

export function createShell(items, manifest) {
  const entries = items.slice().sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const paths = new Set(entries.map(([name]) => name))
  for (const file of ['index.html', 'manifest.webmanifest']) {
    if (!paths.has(file)) throw new Error('The offline build requires ' + file)
  }
  if (manifest.scope !== './' || manifest.start_url !== './')
    throw new Error('Offline scope must be relative.')
  for (const icon of manifest.icons ?? []) {
    if (!paths.has(icon.src.replace(/^\.\//, ''))) throw new Error('Missing install icon ' + icon.src)
  }
  const body = installStudio.toString().replaceAll('\r\n', '\n')
  const spec = JSON.stringify(entries)
  const version = createHash('sha256').update(body).update(spec).digest('hex').slice(0, 32)
  const code =
    '// Generated by scripts/storage-shell.mjs. Rebuild after changing any runtime file.\n(' +
    body +
    ')(' +
    JSON.stringify(version) +
    ', ' +
    spec +
    ')\n'
  const core = entries.filter((entry) => !entry[3])
  const extras = entries.filter((entry) => entry[3])
  return {
    code,
    version,
    files: core.length,
    bytes: core.reduce((sum, [, size]) => sum + size, 0),
    optionalFiles: extras.length,
    optionalBytes: extras.reduce((sum, [, size]) => sum + size, 0),
  }
}

export async function buildShell(root) {
  const manifest = JSON.parse(await readFile(join(root, 'manifest.webmanifest'), 'utf8'))
  const { code, ...report } = createShell(await inventory(root), manifest)
  await writeFile(join(root, filename), code, 'utf8')
  return report
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await buildShell(resolve('dist'))
  console.log(
    'Offline studio · ' + report.files + ' files · ' + (report.bytes / 1024 ** 2).toFixed(2) + ' MiB',
  )
}
