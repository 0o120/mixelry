/** Opt-in local inference benchmark. Models come from a test-only directory
 * via a normal file input. The server exposes only the Vite module build. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'vite'
import { compareOracle } from './separationReference.mjs'

const folder = process.env.MX_SPLEETER_DIR
if (!folder) throw new Error('Set MX_SPLEETER_DIR to the verified ONNX model directory.')
const options = process.argv.slice(2)
const models = ['accompaniment.onnx', 'vocals.onnx'].map((name) => resolve(folder, name))
const preferGpu = options.includes('--gpu')
const base = options.includes('--root') ? '/' : '/mixelry/'
const compiled = await build({
  configFile: false,
  base: './',
  logLevel: 'error',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    write: false,
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: resolve('src/separation/index.ts'),
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'assets/api.js' },
    },
  },
})
const output = (Array.isArray(compiled) ? compiled[0] : compiled).output
const files = new Map(output.map((f) => [f.fileName, f.type === 'asset' ? f.source : f.code]))
console.log(
  'Assets',
  [...files].map(([name, bytes]) => [name, bytes.length]),
)
assert.ok([...files.keys()].some((key) => key.includes('separation-worker-')))
assert.equal([...files.keys()].filter((key) => key.endsWith('.wasm')).length, 1)
const requests = []
const server = createServer((req, res) => {
  requests.push(req.url)
  if (req.url === base) {
    res
      .writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob:",
      })
      .end('<!doctype html><input type="file" multiple>')
    return
  }
  const name = req.url.slice(base.length)
  if (!files.has(name)) {
    res.writeHead(404).end()
    return
  }
  const mime = name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'
  let body = files.get(name)
  if (name.includes('separation-worker-') && options.includes('--no-adapter'))
    body = 'Object.defineProperty(navigator,"gpu",{value:undefined});\n' + body
  if (name.includes('separation-worker-') && preferGpu && !options.includes('--no-adapter'))
    body = [
      'let queueSubmits=0;',
      'if (typeof GPUQueue!=="undefined"){const submit=GPUQueue.prototype.submit;GPUQueue.prototype.submit=function(...args){queueSubmits++;return submit.apply(this,args)}}',
      'const send=self.postMessage.bind(self);self.postMessage=function(data,...args){if(data.result)data.result.report.queueSubmits=queueSubmits;return send(data,...args)};',
      body,
    ].join('\n')
  if (name.includes('separation-worker-') && options.includes('--profile'))
    body = [
      'const memories=new Set(), measures=[];',
      'WebAssembly.Memory=new Proxy(WebAssembly.Memory,{construct(target,args,newTarget){const m=Reflect.construct(target,args,newTarget);memories.add(m);return m}});',
      'for(const key of ["instantiate","instantiateStreaming"]){const init=WebAssembly[key];if(!init)continue;',
      'WebAssembly[key]=async function(...args){const result=await init.apply(this,args);',
      'for(const group of [(result.instance??result).exports,...Object.values(args[1]??{})])for(const value of Object.values(group??{}))if(value instanceof WebAssembly.Memory)memories.add(value);return result}}',
      'const deliver=self.postMessage.bind(self);self.postMessage=function(data,...args){',
      'const bytes=[...memories].reduce((sum,memory)=>sum+memory.buffer.byteLength,0);',
      'if(bytes!==measures.at(-1))measures.push(bytes);',
      'if(data.result)data.result.report.wasmMemoryBytes=measures;return deliver(data,...args)};',
      body,
    ].join('\n')
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' }).end(body)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const targets = [chromium, firefox, webkit].filter((driver) => options.includes(driver.name()))
if (!targets.length) targets.push(chromium)

try {
  for (const target of targets) {
    requests.length = 0
    const browser = await target.launch({
      headless: true,
      channel: target === chromium ? process.env.MX_BROWSER_CHANNEL : undefined,
      args: target === chromium && !preferGpu ? ['--disable-gpu', '--disable-blink-features=WebGPU'] : [],
    })
    try {
      const page = await browser.newPage({ serviceWorkers: 'block' })
      const problems = []
      await page.route('**/*', (route) => {
        const url = route.request().url()
        if (
          (url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/')) &&
          route.request().method() === 'GET'
        )
          return route.continue()
        problems.push(url)
        return route.abort()
      })
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text().slice(0, 500))
      })
      page.on('pageerror', (error) => problems.push(error.message))
      await page.goto(origin + base)
      await page.locator('input').setInputFiles(models)
      await page.evaluate(async () => {
        window.api = await import('./assets/api.js')
      })
      const seen = () => requests.filter((req) => req.endsWith('.wasm')).length
      assert.equal(seen(), 0)
      const negative = await page.evaluate(async () => {
        const [a, b] = document.querySelector('input').files
        const damaged = new Blob([a.slice(0, 5), new Uint8Array([255]), a.slice(6)])
        const source = { rate: 44100, channels: [new Float32Array(256)] }
        try {
          await window.api.separateSource(source, [damaged, b])
          return false
        } catch (error) {
          return /checksum/.test(error.message)
        }
      })
      assert.equal(negative, true)
      assert.equal(seen(), 0)
      if (options.includes('--reference')) await compareOracle(page, preferGpu)
      const result = await page.evaluate(
        async ({ gpu, long, streamed }) => {
          const { separateSource } = window.api,
            weights = [...document.querySelector('input').files]
          const rate = 48000,
            frames = rate * (long ? 60 : 14) + 37
          const source = { rate, channels: [new Float32Array(frames), new Float32Array(frames)] }
          const target = new Float32Array(frames)
          let seed = 1701,
            phase = 0
          const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1
          // Deterministic glottal-pulse test source through three damped resonators,
          // two independent noise planes and asymmetric impulses. No music.
          const resonances = [650, 1260, 2630].map((f) => ({
            a: 2 * 0.995 * Math.cos((2 * Math.PI * f) / rate),
            y: 0,
            z: 0,
          }))
          for (let i = 0; i < frames; i++) {
            phase += (122 + 27 * Math.sin(i * 0.000176) + random() * 0.5) / rate
            const impulse = phase >= 1 ? 1 : 0
            if (impulse) phase -= 1
            let center = 0
            for (const band of resonances) {
              const sample = impulse + band.a * band.y - 0.995 ** 2 * band.z
              band.z = band.y
              band.y = sample
              center += sample
            }
            center *= 0.012 * Math.sin(i * 0.000041) ** 2
            target[i] = center
            for (let c = 0; c < 2; c++)
              source.channels[c][i] = center + random() * 0.014 + ((i + 137 * c) % 31079 === 0 ? 0.31 : 0)
          }
          if (streamed) {
            const data = new Float32Array(2 * frames)
            for (let i = 0; i < frames; i++) {
              data[2 * i] = source.channels[0][i]
              data[2 * i + 1] = source.channels[1][i]
            }
            source.stream = {
              id: 'coded-input',
              channels: 2,
              frames,
              blob: new Blob([data]),
              blockSize: 16384,
              previewStride: 256,
              layout: {
                codec: 'WAV float',
                offset: 0,
                rate,
                channels: 2,
                frames,
                stride: 8,
                bits: 32,
                float: true,
                little: true,
                unsigned: false,
                metadata: {},
              },
            }
          }
          const ctrl = new AbortController()
          let aborted = false
          try {
            await separateSource(
              source,
              weights,
              { gpu: false },
              {
                signal: ctrl.signal,
                progress: (f) => {
                  if (f >= 0.14) ctrl.abort()
                },
              },
            )
          } catch (e) {
            aborted = e.name === 'AbortError'
          }
          const progress = []
          const out = await separateSource(source, weights, { gpu }, { progress: (f) => progress.push(f) })
          const a = new DataView(await out.vocals.arrayBuffer()),
            b = new DataView(await out.accompaniment.arrayBuffer())
          if (
            a.byteLength !== frames * 8 + 56 ||
            a.byteLength !== b.byteLength ||
            a.getUint16(20, true) !== 3 ||
            a.getUint32(24, true) !== rate
          )
            throw Error('Bad output format')
          let residual = 0,
            voicePeak = 0,
            sideEnergy = 0,
            mixedError = 0,
            voiceError = 0
          for (let i = 0; i < frames; i++) {
            const pos = 56 + i * 8
            sideEnergy += (a.getFloat32(pos, true) - a.getFloat32(pos + 4, true)) ** 2
            for (let c = 0; c < 2; c++) {
              const sample = a.getFloat32(pos + c * 4, true),
                rest = b.getFloat32(pos + c * 4, true)
              voicePeak = Math.max(voicePeak, Math.abs(sample))
              residual = Math.max(residual, Math.abs(sample + rest - source.channels[c][i]))
              mixedError += (source.channels[c][i] - target[i]) ** 2
              voiceError += (sample - target[i]) ** 2
            }
          }
          return {
            aborted,
            progress,
            report: out.report,
            isolated: crossOriginIsolated,
            residual,
            voicePeak,
            sideEnergy,
            syntheticErrorReductionDb: 10 * Math.log10(mixedError / voiceError),
          }
        },
        { gpu: preferGpu, long: options.includes('--long'), streamed: options.includes('--stream') },
      )
      console.log(target.name(), browser.version(), JSON.stringify(result))
      assert.equal(result.isolated, false)
      assert.equal(result.aborted, true)
      assert.equal(result.progress.at(-1), 1)
      assert.ok(result.progress.every((value, i) => i === 0 || result.progress[i - 1] <= value))
      assert.ok(result.report.windows >= 2)
      assert.equal(result.report.channels, 2)
      assert.ok(
        result.voicePeak > 0.0001 &&
          result.report.voiceRms > 0.00001 &&
          result.report.accompanimentRms > 0.0001,
      )
      assert.ok(result.sideEnergy > 0)
      assert.ok(result.residual < 2e-7)
      assert.ok(result.syntheticErrorReductionDb > 0)
      if (options.includes('--profile')) assert.ok(Math.max(...result.report.wasmMemoryBytes) > 0)
      if (result.report.provider === 'webgpu') assert.ok(result.report.queueSubmits > 0)
      if (options.includes('--no-adapter')) {
        assert.equal(result.report.provider, 'wasm')
        assert.match(result.report.fallback, /unavailable/)
      }
      assert.deepEqual(problems, [])
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
