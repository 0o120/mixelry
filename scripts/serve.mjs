import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'

const mime = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.md': 'text/plain',
  '.txt': 'text/plain; charset=UTF-8',
  '.zip': 'application/zip',
}
const studio = process.argv.includes('--studio')
const root = resolve(process.env.MX_DIST || 'dist')
function start(port) {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const path = decodeURIComponent(url.pathname)
        .replace(/^\/mixelry\//, '/')
        .replace(/\/$/, '/index.html')
      const file = resolve(root, '.' + path)
      if (!file.startsWith(root + sep) || !statSync(file).isFile() || !['GET', 'HEAD'].includes(req.method))
        throw Error('not found')
      res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream')
      if (process.env.MX_ISOLATED === '1') {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
      }
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res)
    } catch {
      res.writeHead(404)
      res.end('missing')
    }
  })
  server.once('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? 'Local port ' + port + ' is busy. Choose another MX_PORT.'
        : error.message,
    )
    process.exit(1)
  })
  server.listen(port, '127.0.0.1', () =>
    console.log('Static build at http://127.0.0.1:' + server.address().port + (studio ? '/' : '/mixelry/')),
  )
}
const base = Number(process.env.MX_PORT || (studio ? 4178 : 4187))
start(base)
if (!studio && process.env.MX_ONE_PORT !== '1') start(base + 1)
