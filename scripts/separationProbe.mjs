/** Test the pinned graph pair against an independent CPU reference using
 * three isolated, nonmusical tensor impulses. No model enters the build. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'vite'

const folder = process.env.MX_SPLEETER_DIR
if (!folder) throw new Error('Set MX_SPLEETER_DIR to the local, verified graph pair first.')
const options = process.argv.slice(2)
const preferGpu = options.includes('--gpu')
const models = ['vocals.onnx', 'accompaniment.onnx'].map((name) => resolve(folder, name))

const entry = 'virtual:separation-probe'
const compiled = await build({
  configFile: false,
  logLevel: 'warn',
  base: './',
  plugins: [
    {
      name: 'separation-test-vector',
      resolveId(id) {
        if (id === entry) return '\0' + id
      },
      load(id) {
        if (id !== '\0' + entry) return
        return [
          'import { Estimator } from ' +
            JSON.stringify(resolve('src/separation/runtime.ts').replaceAll('\\', '/')),
          'self.onmessage = async ({data}) => {',
          'try {',
          'if(data.lose && typeof GPUAdapter !== "undefined"){',
          'const request=GPUAdapter.prototype.requestDevice;',
          'GPUAdapter.prototype.requestDevice=async function(...args){const d=await request.apply(this,args);self.probeDevice=d;return d}',
          '}',
          'const t = performance.now(); const estimator = await Estimator.create(data.models,data.gpu);',
          'const setupMs = performance.now()-t;',
          'if(data.lose&&estimator.provider==="webgpu"){self.probeDevice.destroy();await self.probeDevice.lost;}',
          'const x = new Float32Array(2*512*1024), positions = [0, (512+24)*1024+100, (512+500)*1024+299];',
          'x[0]=1; x[positions[1]]=20; x[positions[2]]=7.5;',
          'const y = await estimator.predict(x);',
          'const values = [y.vocals,y.accompaniment].flatMap(tensor => positions.map(i => tensor[i]));',
          'const inferenceMs=performance.now()-t-setupMs;',
          'await estimator.dispose();',
          'self.postMessage({values,setupMs,inferenceMs,provider:estimator.provider,fallback:estimator.fallback});',
          '}catch(error){ self.postMessage({error:error.message}) }',
          '};',
        ].join('\n')
      },
    },
  ],
  build: {
    write: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: { input: entry, output: { entryFileNames: 'assets/probe.js' } },
  },
})
const outputs = (Array.isArray(compiled) ? compiled[0] : compiled).output
const files = new Map(
  outputs.map((entry) => [entry.fileName, entry.type === 'asset' ? entry.source : entry.code]),
)
const html = '<!doctype html><meta charset="utf-8"><input type="file" multiple>'
console.log(
  'Probe files',
  [...files].map(([path, bytes]) => [path, bytes.length]),
)
const server = createServer((req, res) => {
  const path = req.url.replace(/^\/(?:mixelry\/)?/, '')
  if (!path) {
    res
      .writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:",
      })
      .end(html)
    return
  }
  if (!files.has(path)) {
    res.writeHead(404).end()
    return
  }
  res
    .writeHead(200, {
      'Content-Type': path.endsWith('.wasm')
        ? options.includes('--mime-fallback')
          ? 'application/octet-stream'
          : 'application/wasm'
        : 'text/javascript',
    })
    .end(files.get(path))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const targets = [chromium, firefox, webkit].filter((driver) => options.includes(driver.name()))
if (!targets.length) targets.push(chromium)

try {
  for (const target of targets) {
    const browser = await target.launch({
      headless: true,
      channel: target === chromium ? process.env.MX_BROWSER_CHANNEL : undefined,
      args: target === chromium && !preferGpu ? ['--disable-gpu', '--disable-blink-features=WebGPU'] : [],
    })
    try {
      const page = await browser.newPage({ serviceWorkers: 'block' })
      const external = []
      await page.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/')) return route.continue()
        external.push(url)
        return route.abort()
      })
      page.on('console', (message) => {
        if (message.type() !== 'debug') console.log(message.type(), message.text().slice(0, 300))
      })
      page.on('pageerror', (error) => console.error(error.message))
      await page.goto(origin + (options.includes('--root') ? '/' : '/mixelry/'))
      if (preferGpu)
        console.log(
          'Adapter',
          await page.evaluate(async () => {
            const adapter = await navigator.gpu?.requestAdapter()
            return (
              adapter && {
                vendor: adapter.info?.vendor,
                architecture: adapter.info?.architecture,
                fallback: adapter.info?.isFallbackAdapter,
              }
            )
          }),
        )
      await page.locator('input').setInputFiles(models)
      const report = await page.evaluate(
        ({ gpu, lose }) =>
          new Promise((resolve, reject) => {
            const worker = new Worker('./assets/probe.js', { type: 'module' })
            const timer = setTimeout(() => {
              worker.terminate()
              reject(new Error('Probe timed out'))
            }, 120000)
            worker.onmessage = ({ data }) => {
              clearTimeout(timer)
              worker.terminate()
              resolve({ ...data, isolated: crossOriginIsolated })
            }
            worker.onerror = (error) => {
              clearTimeout(timer)
              reject(new Error(error.message || 'Unable to initialize ONNX worker'))
            }
            worker.postMessage({ models: [...document.querySelector('input').files], gpu, lose })
          }),
        { gpu: preferGpu, lose: options.includes('--lose') },
      )
      console.log(target.name(), browser.version(), report)
      assert.deepEqual(external, [])
      assert.equal(report.isolated, false)
      if (report.error) throw new Error(report.error)
      if (options.includes('--lose')) {
        assert.equal(report.provider, 'wasm')
        assert.equal(report.fallback, 'Graphics processing interrupted')
      }
      const reference = [0.63596153, 0.07102668, 0.27685338, 0.91912425, 19.994116, 7.497793]
      const differences = reference.map((value, index) => Math.abs(report.values[index] - value))
      console.log('Peak probe error', Math.max(...differences))
      assert.ok(differences.every((error) => error < (report.provider === 'webgpu' ? 0.003 : 0.0001)))
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
