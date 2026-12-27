import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'

const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
}
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Probe the staged distribution with ordinary headers, both site roots and
 * a loopback-only ephemeral port. Every response is hashed independently. */
export async function verifySite(directory) {
  const manifest = await readFile(resolve(directory, 'sources/manifest.json'))
  const inventory = JSON.parse(manifest)
  assert.equal(inventory.format, 1)
  assert.equal(sha(JSON.stringify(inventory.files, null, 2) + '\n'), inventory.payloadSHA256)
  const items = [
    ...inventory.files,
    { path: 'sources/manifest.json', bytes: manifest.length, sha256: sha(manifest) },
  ]
  const server = spawn(process.execPath, ['scripts/serve.mjs'], {
    env: { ...process.env, MX_PORT: '0', MX_DIST: resolve(directory), MX_ONE_PORT: '1', MX_ISOLATED: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const stopped = once(server, 'exit')
  try {
    const line = await Promise.race([
      once(server.stdout, 'data').then(([v]) => String(v)),
      stopped.then(() => null),
    ])
    const port = line?.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1]
    assert(Number(port) > 0, 'Could not start release review server')
    const host = 'http://127.0.0.1:' + port
    for (const prefix of ['/', '/mixelry/']) {
      for (const item of items) {
        assert(!item.path.startsWith('/') && !item.path.includes('..') && !item.path.includes('\\'))
        const response = await fetch(host + prefix + (item.path === 'index.html' ? '' : item.path), {
          redirect: 'error',
        })
        assert.equal(response.status, 200, item.path)
        assert.equal(response.headers.get('content-type')?.split(';')[0], mime[extname(item.path)], item.path)
        assert.equal(response.headers.has('cross-origin-opener-policy'), false)
        assert.equal(response.headers.has('cross-origin-embedder-policy'), false)
        const bytes = new Uint8Array(await response.arrayBuffer())
        assert.equal(bytes.length, item.bytes, item.path)
        assert.equal(sha(bytes), item.sha256, item.path)
      }
      const catalog = await fetch(host + prefix + 'sources/')
      assert.equal(catalog.status, 200)
      const html = await catalog.text()
      for (const link of [
        'mixelry-application.zip',
        'mixelry-codecs.zip',
        'manifest.json',
        '../THIRD_PARTY.txt',
      ])
        assert.ok(html.includes('href="' + link + '"'), 'Missing source link ' + link)
      const missing = await fetch(host + prefix + 'not-a-real-app-route')
      assert.equal(missing.status, 404, 'The studio must work without fallback rewrites')
      console.log('Verified', items.length, 'HTTP file bodies, digests and MIME types under', prefix)
    }
  } finally {
    server.kill()
    await stopped
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert(process.argv[2], 'Pass the verified static site directory')
  await verifySite(process.argv[2])
}
