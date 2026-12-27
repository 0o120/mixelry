/** Test only. No files are served from the workspace or written to dist. */
import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { build } from 'vite'
import { chromium, firefox, webkit } from '@playwright/test'
import type { ExportOptions } from '../src/media'
import { bitrates, rates } from '../src/media/delivery'
import { auditAliases, relinkAliases } from './media-relink'
import { codecFingerprint } from './media-provenance'

declare global {
  interface Window {
    runMedia: typeof import('./media-entry').run
    writeMedia: typeof import('./media-entry').direct
    mediaFormats: typeof import('./media-entry').codecCapabilities
  }
}

const aliases = process.argv.includes('--relinked') ? relinkAliases() : undefined
const audit = aliases ? auditAliases(aliases) : undefined
const output = await build({
  configFile: false,
  base: './',
  logLevel: 'error',
  publicDir: false,
  resolve: { alias: aliases },
  worker: { format: 'es', plugins: audit?.plugins },
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: 'scripts/media-entry.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'entry.js' },
    },
  },
})
audit?.check()
const files = new Map<string, string | Uint8Array>([
  [
    '',
    '<!doctype html><meta charset=utf-8><link rel="icon" href="data:,"><a>Download</a><script type=module src="./run.js"></script>',
  ],
  [
    'run.js',
    'import {run,direct,codecCapabilities} from "./entry.js"; window.runMedia=run; window.writeMedia=direct; window.mediaFormats=codecCapabilities;',
  ],
])
for (const bundle of Array.isArray(output) ? output : [output]) {
  if (!('output' in bundle)) throw new Error('Missing media test build.')
  for (const part of bundle.output) files.set(part.fileName, part.type === 'asset' ? part.source : part.code)
}
// Optional, in-memory test build only. Observe the exact bytes handed to
// the browser's Wasm engine, including the encoders' own nested workers.
const expectedWasm = process.argv.includes('--wasm-audit') ? await codecFingerprint() : []
if (expectedWasm.length) {
  const observe = `(function(){
    async function identify(data) {
      const hash = await crypto.subtle.digest("SHA-256",data)
      console.info("mixelry-test-wasm " + Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join(""))
    }
    for (const method of ["compile","instantiate","compileStreaming","instantiateStreaming"]) {
      const original = WebAssembly[method]
      if (!original) continue
      WebAssembly[method] = async function(first, ...rest) {
        if (method.endsWith("Streaming")) {
          const response = await first
          await identify(await response.clone().arrayBuffer())
          return original.call(this,response,...rest)
        }
        if (!(first instanceof WebAssembly.Module)) await identify(first)
        return original.call(this,first,...rest)
      }
    }
  })();`
  const nested =
    '(function(){const create=URL.createObjectURL.bind(URL);URL.createObjectURL=b=>create(b.type==="text/javascript"?new Blob([' +
    JSON.stringify(observe) +
    ',b],{type:b.type}):b)})();'
  for (const [path, data] of files) {
    if (/\/worker-[\w-]+\.js$/.test(path))
      files.set(path, observe + nested + (typeof data === 'string' ? data : Buffer.from(data).toString()))
  }
}
const server = createServer((req, res) => {
  const key = req.url!.replace(/^\/(?:mixelry\/)?/, '')
  const data = files.get(key)
  if (!data) {
    res.writeHead(404).end()
    return
  }
  res.setHeader('Content-Type', key ? 'text/javascript' : 'text/html')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval' blob:; img-src 'self' data:; connect-src 'self' blob: data:",
  )
  res.end(data)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address !== 'object') throw new Error('Cannot bind static test server')
const host = 'http://127.0.0.1:' + address.port
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const extended = process.argv.includes('--extended')
const options: (Omit<ExportOptions, 'artwork'> & { testCover?: boolean })[] = [
  { format: 'wav', bits: 32, bwf: true },
  { format: 'aiff', bits: 24 },
  { format: 'flac', bits: 16 },
  { format: 'flac', bits: 24 },
  { format: 'mp3', bitrate: 192 },
]
if (extended)
  options.push(
    { format: 'flac', rate: 44100, channels: 1 },
    { format: 'mp3', rate: 44100, channels: 1, bitrate: 128 },
    { format: 'ogg' },
    { format: 'webm' },
    { format: 'm4a' },
    { format: 'vorbis' },
  )
if (process.argv.includes('--codec-settings')) {
  options.length = 0
  for (const format of ['mp3', 'ogg', 'webm', 'm4a'] as const) {
    for (const bitrate of bitrates(format)) options.push({ format, bitrate })
  }
  for (const quality of [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) options.push({ format: 'vorbis', quality })
  for (const format of ['mp3', 'flac', 'm4a'] as const) options.push({ format, testCover: true })
} else if (process.argv.includes('--matrix')) {
  options.length = 0
  for (const format of ['wav', 'flac', 'aiff', 'mp3', 'ogg', 'webm', 'm4a', 'vorbis'] as const) {
    const depths =
      format === 'wav'
        ? ([16, 24, 32] as const)
        : format === 'flac' || format === 'aiff'
          ? ([16, 24] as const)
          : [undefined]
    for (const rate of rates(format)) {
      for (const channels of [1, 2] as const) {
        for (const bits of depths) options.push({ format, rate, channels, bits, bwf: format === 'wav' })
      }
    }
  }
}
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
let failures = 0
try {
  for (const arg of args.length ? args : ['chrome']) {
    const family = { chrome: chromium, msedge: chromium, chromium, webkit, firefox }[arg]
    if (!family) throw new Error('Unknown browser')
    const browser = await family.launch(
      family === chromium
        ? {
            channel: arg === 'chromium' ? undefined : arg,
            args: ['--disable-gpu', '--disable-features=WebGPU', '--mute-audio'],
          }
        : {},
    )
    try {
      for (const root of process.argv.includes('--subpath') ? ['/mixelry/'] : ['/', '/mixelry/']) {
        const page = await browser.newPage()
        const errors: string[] = []
        const binaries = new Set<string>()
        page.on('pageerror', (error) => errors.push(error.message))
        page.on('requestfailed', (request) => errors.push('failed ' + request.url()))
        page.on('console', (message) => {
          if (message.type() === 'error') errors.push(message.text())
          if (message.text().startsWith('mixelry-test-wasm ')) binaries.add(message.text().split(' ')[1])
        })
        page.on('request', (request) => {
          if (request.url().startsWith('http') && !request.url().startsWith(host + '/'))
            errors.push('nonlocal request')
        })
        await page.goto(host + root)
        await page.waitForFunction(() => typeof window.runMedia === 'function')
        const capabilities = await page.evaluate(() => window.mediaFormats())
        console.log(arg, root, 'Capabilities', JSON.stringify(capabilities))
        for (const option of options) {
          const key = [
            arg,
            browser.version(),
            root,
            option.format,
            option.bits || option.bitrate,
            option.rate,
            option.channels,
            option.quality !== undefined && 'q=' + option.quality,
            option.testCover && 'cover',
          ]
            .filter(Boolean)
            .join(' ')
          try {
            const result = await page.evaluate((o) => window.runMedia(o), option)
            const download = page.waitForEvent('download')
            await page.getByText('Download').click()
            const file = await download
            if (process.argv.includes('--fixtures'))
              await file.saveAs('artifacts/media-' + arg + '-' + option.format + '.' + option.format)
            const path = await file.path()
            if (option.testCover && ffmpeg) {
              const probe = spawnSync('ffprobe', [
                '-v',
                'error',
                '-show_streams',
                '-show_format',
                '-of',
                'json',
                path,
              ])
              assert.equal(probe.status, 0, probe.stderr.toString())
              const tags = JSON.parse(probe.stdout.toString())
              assert.equal(tags.streams[1].disposition.attached_pic, 1)
              assert.equal(tags.streams[1].codec_name, 'png')
              assert.equal(tags.format.tags.album ?? tags.format.tags.ALBUM, 'Validation')
              assert.equal(tags.format.tags.track, '7')
            }
            const independent = ffmpeg
              ? spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'f32le', 'pipe:1'], {
                  maxBuffer: 8 * 1024 * 1024,
                })
              : undefined
            await file.delete()
            if (independent) assert.equal(independent.status, 0, independent.stderr.toString())
            const externalFrames = independent && independent.stdout.length / (4 * (option.channels || 2))
            const externalMatches: number[] = []
            if (independent) {
              const pairs = new Float32Array(Uint8Array.from(independent.stdout).buffer)
              const channels = option.channels || 2
              for (let c = 0; c < channels; c++) {
                let cross = 0,
                  aa = 0,
                  bb = 0
                for (let i = 0; i < Math.min(result.rendered, pairs.length / channels); i++) {
                  const t = (i * 48000) / result.rate
                  const l = 0.34 * Math.sin(t * (0.03 + t * 0.0000007))
                  const r = 0.19 * Math.cos(t * (0.183 + t * 0.000001))
                  const a = channels === 1 ? (l + r) / 2 : c ? r : l
                  const b = pairs[channels * i + c]
                  cross += a * b
                  aa += a * a
                  bb += b * b
                }
                externalMatches.push(cross / Math.sqrt(aa * bb))
              }
            }
            console.log(key, JSON.stringify({ ...result, externalFrames, externalMatches }))
            assert.equal(result.isolation, false)
            assert.equal(result.gpu, false)
            assert.equal(result.rendered, Math.round((96373 * (option.rate || 48000)) / 48000))
            assert.ok(result.bytes > 100)
            assert.ok(!('decodeError' in result), 'Cannot reopen export')
            assert.equal(result.decodedRate, result.rate)
            assert.equal(result.channels, option.channels ?? 2)
            assert.equal(result.decoded, result.rendered)
            if (externalFrames != null) assert.equal(externalFrames, result.rendered)
            if (result.matches.length) assert.ok(result.matches.every((x) => x > 0.99))
            if (externalMatches.length) assert.ok(externalMatches.every((x) => x > 0.99))
            assert.ok(
              capabilities.some((item) => item.format === option.format && item.ok),
              'Round-trip availability check failed',
            )
          } catch (error) {
            failures++
            console.error(key, String(error))
          }
        }
        if (process.argv.includes('--file')) {
          console.log(arg, root, 'OPFS direct', await page.evaluate(() => window.writeMedia()))
        }
        if (expectedWasm.length) {
          console.log(arg, root, 'Observed Wasm', [...binaries].sort())
          assert.deepEqual([...binaries].sort(), expectedWasm.map((item) => item.sha256).sort())
        }
        if (errors.length) {
          console.error('Browser errors', errors)
          failures++
        }
        await page.close()
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
assert.equal(failures, 0, 'Media browser checks failed')
