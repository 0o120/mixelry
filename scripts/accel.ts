/** Bench-only worker. Vite writes no files and this server only exposes the
 * worker bundle and a blank page on a random loopback port. */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { availableParallelism, cpus, release, totalmem, version } from 'node:os'
import { resolve } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'vite'
import { planGeometry } from '../src/analysis/gpu/kernel'
import type { Difference, Fixture, Options, TimingRow } from './accel-fixtures'

const flags = process.argv.slice(2)
const option = (name: string, fallback: string) =>
  flags.find((flag) => flag.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
const selected = option('browser', 'chrome')
const numbers = (name: string, fallback: number[], max: number) => {
  const list = option(name, fallback.join(',')).split(',').map(Number)
  if (!list.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= max))
    throw new Error('Invalid option ' + name)
  return [...new Set(list)].sort((a, b) => a - b)
}
const quick = !flags.includes('--full')
const disabled = flags.includes('--no-gpu')
const machine = flags.includes('--json')
const options: Options = {
  sizes: numbers('sizes', quick ? [1024, 2048, 8192] : [256, 512, 1024, 2048, 4096, 8192, 16384], 32768),
  widths: numbers('columns', quick ? [16, 96] : [1, 8, 32, 96, 256, 512, 1024, 1536], 1536),
  rows: numbers('rows', [quick ? 128 : 256], 640)[0],
  rounds: numbers('rounds', [quick ? 3 : 5], 15)[0],
  memory: numbers('memory', [16], 32)[0] * 1024,
  channel: option('channel', 'power') as Options['channel'],
  timestamp: !flags.includes('--no-timestamp'),
  check: !flags.includes('--no-check'),
  includeSlow: flags.includes('--spacing'),
  aligned: flags.includes('--aligned'),
  stride: Number(option('stride', '0')),
  quick,
}
for (const size of options.sizes) planGeometry(size, options.memory)
if (!['power', 'left', 'right', 'mid', 'side'].includes(options.channel)) throw new Error('Invalid channel.')
if (!Number.isFinite(options.stride) || options.stride < 0) throw new Error('Invalid frame spacing.')
if (!['chrome', 'msedge', 'chromium', 'firefox', 'webkit'].includes(selected))
  throw new Error('Unknown browser.')

type Check = { spec: Fixture; diff: Difference }
type Hardware = {
  adapterMs: number
  deviceMs: number
  vendor?: string
  architecture?: string
  software?: boolean
  sharedBytes: number
  threads: number
  isolated: boolean
  timestamps: boolean
}
type Message = {
  hardware?: Hardware
  row?: TimingRow
  fft?: number
  compilationMs?: number
  checks?: Check[]
  spacing?: TimingRow
  recovery?: { cancel: string; retryError: Difference; lossAt: number; restored: string; reason: string }
  fallback?: string
  cpuExact?: boolean
  error?: string
  done?: boolean
}

const out = await build({
  configFile: false,
  logLevel: 'error',
  base: './',
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: resolve('scripts/accel-worker.ts'),
      output: { entryFileNames: 'assets/accel.js' },
    },
  },
})
const registered = new Map<string, string | Uint8Array>()
for (const entry of Array.isArray(out) ? out : [out]) {
  if (!('output' in entry)) throw new Error('The worker build produced no files.')
  for (const file of entry.output)
    registered.set('/mixelry/' + file.fileName, file.type === 'asset' ? file.source : file.code)
}

const port = createServer((req, res) => {
  if (req.url === '/mixelry/') {
    res
      .writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "default-src 'self'; worker-src 'self'",
      })
      .end('<!doctype html><title>mixelry test</title>')
  } else if (req.url === '/favicon.ico') res.writeHead(204).end()
  else if (registered.has(req.url ?? '')) {
    res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(registered.get(req.url!))
  } else res.writeHead(404).end()
})
port.listen(0, '127.0.0.1')
await once(port, 'listening')
const url = 'http://127.0.0.1:' + (port.address() as { port: number }).port + '/mixelry/'
const driver = selected === 'firefox' ? firefox : selected === 'webkit' ? webkit : chromium
const channel = selected === 'chrome' || selected === 'msedge' ? selected : undefined
const browser = await driver
  .launch({
    headless: true,
    channel,
    args: driver === chromium && disabled ? ['--disable-gpu', '--disable-blink-features=WebGPU'] : [],
    firefoxUserPrefs: driver === firefox && disabled ? { 'dom.webgpu.enabled': false } : undefined,
  })
  .catch((error) => {
    port.close()
    throw error
  })

try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const problems: string[] = []
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:') || request.method() !== 'GET')
      problems.push('Unexpected network request')
  })
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text().slice(0, 500))
    else if (!machine && message.type() === 'log') console.log(message.text())
  })
  await page.goto(url)
  const messages = await page.evaluate(
    ({ options, machine }) =>
      new Promise<Message[]>((resolve, reject) => {
        const worker = new Worker('./assets/accel.js', { type: 'module', name: 'mixelry spectral benchmark' })
        const records: Message[] = []
        const timer = setTimeout(() => {
          worker.terminate()
          reject(new Error('Spectral benchmark timed out.'))
        }, 480000)
        worker.onerror = (event) => {
          clearTimeout(timer)
          worker.terminate()
          reject(new Error(event.message || 'Benchmark worker failed.'))
        }
        worker.onmessage = (message: MessageEvent<Message>) => {
          const item = message.data
          if (item.error || item.done) {
            clearTimeout(timer)
            worker.terminate()
            if (item.error) reject(new Error(item.error))
            else resolve(records)
          } else {
            records.push(item)
            if (!machine) {
              if (item.hardware) console.log(JSON.stringify(item.hardware))
              if (item.compilationMs !== undefined)
                console.log('FFT ' + item.fft + ' compile ' + item.compilationMs.toFixed(2) + ' ms')
              const row = item.row ?? item.spacing
              if (row)
                console.log(
                  row.fft +
                    ' / ' +
                    row.columns +
                    '×' +
                    row.rows +
                    ' / stride ' +
                    row.stride.toFixed(2) +
                    ' | CPU ' +
                    row.cpuMs.toFixed(3) +
                    ' ms | matched ' +
                    row.matchedMs.toFixed(3) +
                    ' ms | GPU ' +
                    row.gpuMs.toFixed(3) +
                    ' ms | ' +
                    row.ratio.toFixed(2) +
                    '×' +
                    ' | Δ90 ' +
                    row.comparison.display90.toFixed(5) +
                    ' dB',
                )
            }
          }
        }
        worker.postMessage(options)
      }),
    { options, machine },
  )
  if (problems.length) throw new Error(problems.join(' | '))
  const hardware = messages.find((item) => item.hardware)?.hardware
  const fallback = messages.find((item) => item.fallback)
  const rows = messages.flatMap((item) => (item.row ? [item.row] : []))
  const spacing = messages.flatMap((item) => (item.spacing ? [item.spacing] : []))
  const checks = messages.flatMap((item) => item.checks ?? [])
  const compiled = messages.filter((item) => item.compilationMs !== undefined)
  const recovery = messages.find((item) => item.recovery)?.recovery
  if (disabled && !fallback) throw new Error('Expected a CPU fallback when GPU was disabled.')
  if (!hardware && !fallback?.cpuExact) throw new Error('No usable measurement or fallback.')
  if (hardware && options.check && !recovery) throw new Error('Missing device-loss evidence.')
  if (hardware && rows.length !== options.sizes.length * options.widths.length)
    throw new Error('Missing timing cells.')
  const diffs = [...rows, ...spacing].map((row) => row.comparison).concat(checks.map((check) => check.diff))
  const errorMax = diffs.length
    ? Object.fromEntries(
        (Object.keys(diffs[0]) as (keyof Difference)[]).map((key) => [
          key,
          Math.max(...diffs.map((diff) => diff[key])),
        ]),
      )
    : {}
  const crossovers = options.sizes.map((fft) => {
    const trials = rows.filter((row) => row.fft === fft)
    const stable = trials.find((_, i) =>
      trials
        .slice(i)
        .every(
          (row) =>
            Math.min(row.ratio, row.matchedRatio) >= 1.5 &&
            row.warmedRatio > 1 &&
            row.comparison.display90 <= 0.05,
        ),
    )
    return { fft, columns: stable?.columns ?? null }
  })
  const host = {
    os: version(),
    release: release(),
    cpu: cpus()[0]?.model.trim(),
    logical: availableParallelism(),
    ramBytes: totalmem(),
    node: process.version,
  }
  const result = {
    host,
    browser: selected,
    version: browser.version(),
    options,
    hardware,
    fallback,
    compiled,
    rows,
    spacing,
    checks,
    recovery,
    errorMax,
    crossovers,
  }
  if (machine) console.log(JSON.stringify(result))
  else {
    if (fallback) console.log(fallback)
    console.log('Browser', selected, browser.version())
    console.log(host)
    if (hardware)
      console.log('Maximum errors', errorMax, '\nStable warm candidates', crossovers, '\nRecovery', recovery)
  }
} finally {
  await browser.close()
  port.close()
}
