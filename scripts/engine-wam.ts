import { chromium, firefox } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { build } from 'vite'

/** Dev-only WAM 2 evaluation. No URLs, projects, media or user plugins are accepted. */
const result = await build({
  configFile: false,
  base: './',
  logLevel: 'error',
  publicDir: false,
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    write: false,
    rollupOptions: {
      input: 'scripts/engine-wam-entry.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'probe.js' },
    },
  },
})
const staticFiles = new Map<string, string | Uint8Array>()
for (const bundle of Array.isArray(result) ? result : [result]) {
  if (!('output' in bundle)) throw new Error('Expected in-memory build.')
  for (const output of bundle.output)
    staticFiles.set('/mixelry/' + output.fileName, output.type === 'asset' ? output.source : output.code)
}
const server = createServer((req, res) => {
  const url = req.url ?? ''
  const data = url === '/mixelry/' ? '<!doctype html><button>Verify</button>' : staticFiles.get(url)
  if (!data) res.statusCode = 404
  res.setHeader('Content-Type', url.endsWith('/') ? 'text/html' : 'text/javascript')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'",
  )
  res.end(data)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Missing address')
try {
  for (const kind of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
    const browser =
      kind === 'firefox'
        ? await firefox.launch()
        : await chromium.launch({
            channel: kind === 'chrome' || kind === 'msedge' ? kind : undefined,
            args: ['--mute-audio', '--disable-gpu'],
          })
    try {
      const page = await browser.newPage()
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (line) => {
        if (line.type() === 'error' && !line.text().includes('404')) errors.push(line.text())
      })
      await page.goto('http://127.0.0.1:' + address.port + '/mixelry/')
      await page.getByRole('button').click()
      const proof = await page.evaluate(
        'Promise.race([import("./probe.js").then(m=>m.probe()),new Promise((_,reject)=>setTimeout(()=>reject(new Error("WAM timeout")),8000))])',
      )
      if (errors.length) throw new Error(errors.join(' / '))
      console.log(JSON.stringify({ browser: kind, version: browser.version(), proof }))
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
