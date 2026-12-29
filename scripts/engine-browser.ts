import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'vite'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { startWorkletTrace } from './engine-trace'

const scenario = process.env.MIXELRY_ENGINE_RUN
const failureMarker = 'mixelry deliberate lifecycle processor exception'
// A test-only sink reads raw browser worklet PCM from the production transport.
// It emits silence. The static production entry has no reference to this code.
const sink = `
class Probe extends AudioWorkletProcessor {
  constructor() {
    super()
    this.port.onmessage = event => {
      this.length=event.data; this.n=0
      this.l=new Float32Array(this.length); this.r=new Float32Array(this.length)
      this.port.postMessage('ready')
    }
  }
  process(inputs) {
    const [a,b]=inputs[0]
    if(!a||!b||!this.length) return true
    for(let i=0;i<a.length;i++){
      if(!this.n && !a[i] && !b[i]) continue
      if(!this.n) { this.at=currentFrame+i; this.port.postMessage('first') }
      this.l[this.n]=a[i];this.r[this.n]=b[i]
      if(++this.n===this.length) {
        this.port.postMessage({l:this.l,r:this.r,at:this.at})
        this.length=0; break
      }
    }
    return true
  }
}
registerProcessor('probe',Probe)`

const out = await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  base: './',
  worker: {
    format: 'es',
    plugins: () =>
      scenario !== 'lifecycle'
        ? []
        : [
            {
              name: 'mixelry-lifecycle-test-only',
              enforce: 'pre',
              transform(code, id) {
                if (!id.replaceAll('\\', '/').includes('/src/engine/worklet.ts')) return
                // A real render-thread exception, inserted solely into this in-memory
                // test bundle. The normal application has no test command or hook.
                const registered = /registerProcessor\(PROCESSOR,\s*Engine\)/
                if (!registered.test(code)) throw new Error('Missing test worklet entry')
                return code.replace(
                  registered,
                  `registerProcessor(PROCESSOR, class extends Engine {
          constructor() {
            super()
            this.port.addEventListener('message', event => {
              if (event.data.op === 'lifecycleFault') this.failNextRender = true
            })
          }
          process(inputs, outputs) {
            if (this.failNextRender) throw new Error(${JSON.stringify(failureMarker)})
            return super.process(inputs, outputs)
          }
        })`,
                )
              },
            },
          ],
  },
  build: {
    write: false,
    assetsInlineLimit: 0,
    target: 'es2022',
    rollupOptions: {
      input: 'scripts/engine-entry.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'test.js' },
    },
  },
})
const files = new Map<string, string | Uint8Array>([['probe.js', sink]])
for (const bundle of Array.isArray(out) ? out : [out]) {
  if (!('output' in bundle)) throw new Error('Expected static memory build')
  for (const file of bundle.output) files.set(file.fileName, file.type === 'asset' ? file.source : file.code)
}
const html =
  '<!doctype html><meta charset=utf-8><button>Start signal test</button><script type="module" src="./launch.js"></script>'
if (
  scenario &&
  ![
    'tracking',
    'vocal16',
    'mix32',
    'mix64',
    'mix128',
    'src32',
    'scale',
    'lifecycle',
    'conversion',
    'scrub',
    'analysis',
    'rates',
    'streams',
    'voices',
    'inputs',
    'continuity',
    'writes',
  ].includes(scenario)
)
  throw new Error('Invalid endurance scenario')
const seconds = Number(process.env.MIXELRY_ENGINE_SECONDS ?? (scenario === 'tracking' ? 600 : 300))
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new Error('Invalid duration')
const noWasm = process.env.MIXELRY_ENGINE_WASM === 'off'
const fixed = new Map([
  ['analysis', 'channelProof()'],
  ['scrub', 'scrubProof()'],
  ['conversion', 'conversion(' + noWasm + ')'],
  ['lifecycle', 'lifecycleProof()'],
  ['scale', 'scaleProof()'],
  ['rates', 'ratesProof()'],
  ['streams', 'streamProof()'],
  ['voices', 'voicesProof()'],
  ['inputs', 'inputsProof()'],
  ['continuity', 'continuityProof()'],
  ['writes', 'writeProof()'],
])
const method = scenario
  ? (fixed.get(scenario) ?? 'endurance(' + JSON.stringify(scenario) + ',' + seconds + ')')
  : 'proof(location.hash==="#native")'
files.set(
  'launch.js',
  'import {proof,endurance,scaleProof,lifecycleProof,conversion,scrubProof,channelProof,ratesProof,streamProof,voicesProof,inputsProof,continuityProof,writeProof} from "./test.js"; document.querySelector("button").onclick=()=>window.proof=' +
    method +
    ';',
)
const server = createServer((req, res) => {
  const path = req.url!.replace(/^\/(?:mixelry\/)?/, '')
  const data = path === '' ? html : files.get(path)
  res.setHeader(
    'Content-Type',
    path === '' ? 'text/html' : path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
  )
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'" + (noWasm ? '' : " 'wasm-unsafe-eval'") + "; worker-src 'self'",
  )
  if (process.env.MIXELRY_ISOLATED === '1') {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  }
  if (!data) res.statusCode = 404
  res.end(data)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address !== 'object') throw new Error('No listen address')
try {
  for (const arg of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
    const engine = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }[arg]
    if (!engine) throw new Error('Unknown browser ' + arg)
    const browser = await engine.launch({
      ...(engine === chromium && {
        args: ['--disable-gpu', '--disable-features=WebGPU', '--mute-audio'],
        channel: arg === 'chromium' ? undefined : arg,
      }),
    })
    try {
      for (const prefix of scenario ? ['mixelry/'] : ['', 'mixelry/', 'mixelry/#native']) {
        const page = await browser.newPage()
        const errors: string[] = []
        page.on('pageerror', (e) => {
          if (scenario === 'lifecycle' && e.message.includes(failureMarker))
            console.log('Observed injected exception:', e.message)
          else errors.push(e.message)
        })
        page.on('console', (line) => {
          if (line.text().startsWith('engine ')) console.log(line.text())
        })
        page.on('requestfailed', (r) => errors.push(r.url()))
        await page.goto('http://127.0.0.1:' + address.port + '/' + prefix)
        const trace =
          process.env.MIXELRY_ENGINE_TRACE === '1' && scenario && !fixed.has(scenario) && engine === chromium
            ? await startWorkletTrace(browser)
            : undefined
        await page.getByRole('button').click()
        const result = await page.evaluate('window.proof')
        if (errors.length || !result) throw new Error(errors.join(', ') || 'Missing proof')
        const metrics = (result as { diagnostics?: { quantum: number; rate: number } }).diagnostics
        const callback = trace && metrics ? await trace(metrics.quantum, metrics.rate, seconds) : undefined
        console.log(
          JSON.stringify({ browser: arg, version: browser.version(), path: '/' + prefix, result, callback }),
        )
        if (scenario && (result as { errors: string[] }).errors.length)
          throw new Error('Endurance check failed')
        await page.close()
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
