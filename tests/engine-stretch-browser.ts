import { chromium, firefox } from '@playwright/test'
import { build } from 'vite'
import { createServer } from 'node:http'
import { once } from 'node:events'

const files = new Map<string, string | Uint8Array>()
const out = await build({
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  base: './',
  worker: { format: 'es' },
  build: {
    write: false,
    assetsInlineLimit: 0,
    target: 'es2022',
    rollupOptions: {
      input: 'tests/engine-stretch-probe.ts',
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'probe.js' },
    },
  },
})
for (const bundle of Array.isArray(out) ? out : [out]) {
  if (!('output' in bundle)) throw new Error('Expected a static in-memory build')
  for (const file of bundle.output) files.set(file.fileName, file.type === 'asset' ? file.source : file.code)
}
const long = process.env.MIXELRY_LONG_STRETCH === '1'
files.set(
  '',
  '<!doctype html><meta charset=utf-8><button>Test</button><script type="module" src="./run.js"></script>',
)
files.set(
  'run.js',
  'import {probe} from "./probe.js";document.querySelector("button").onclick=()=>window.result=probe(' +
    long +
    ')',
)
// The production output is disconnected before Play. This test-only
// consumer inspects incoming stereo audio and emits only digital silence.
files.set(
  'stretch-sink.js',
  `
class Sink extends AudioWorkletProcessor {
  phase=0
  n=0
  gap=0
  maxGap=0
  pending=0
  signal=new Float32Array(9600)
  process(inputs){
    const [l,r]=inputs[0]
    if(!l||!r)return true
    for(let i=0;i<l.length;i++){
      if(this.phase&&this.phase<6){
        this.gap=!l[i]&&!r[i]?this.gap+1:0
        this.maxGap=Math.max(this.maxGap,this.gap)
      }
      if(!this.phase&&r[i]<-0.124){this.phase=1;this.port.postMessage('playing')}
      if(this.phase===1&&r[i]>-0.124){this.phase=2;this.port.postMessage({changed:true,pending:this.pending})}
      if(this.phase===1)this.pending++
      if(this.phase===2&&r[i]>0.124)this.phase=3
      if(this.phase===3){
        this.signal[this.n++]=l[i]
        if(this.n===this.signal.length){this.phase=4;this.port.postMessage({signal:this.signal})}
      }
      if(this.phase===4&&r[i]<0.124){this.phase=5;this.port.postMessage('restore')}
      if(this.phase===5&&r[i]<-0.124){this.phase=6;this.port.postMessage({done:true,gap:this.maxGap})}
    }
    return true
  }
}
registerProcessor('stretch-sink',Sink)`,
)
const server = createServer((req, res) => {
  const path = req.url!.replace(/^\/mixelry\//, '')
  const file = files.get(path)
  res.setHeader(
    'Content-Type',
    path === '' ? 'text/html' : path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
  )
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'",
  )
  if (file === undefined) res.statusCode = 404
  res.end(file)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Missing browser proof address')
try {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
    const engine = { chromium, chrome: chromium, msedge: chromium, firefox }[name]
    if (!engine) throw new Error('Unsupported browser ' + name)
    const browser = await engine.launch(
      engine === chromium
        ? {
            channel: name === 'chromium' ? undefined : name,
            args: ['--disable-gpu', '--mute-audio'],
          }
        : {},
    )
    try {
      const page = await browser.newPage()
      const errors: string[] = []
      let workers = 0
      page.on('worker', (worker) => {
        if (worker.url().includes('stretch-worker')) workers++
      })
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('requestfailed', (r) => errors.push(r.url()))
      await page.goto('http://127.0.0.1:' + address.port + '/mixelry/')
      await page.getByRole('button').click()
      const result = await page.evaluate('window.result')
      if (!result || errors.length) throw new Error('Stretch worker failed ' + errors.join(', '))
      if (workers !== 3)
        throw new Error(
          'Expected exactly 3 workers across warm edits and two cancellations. Observed ' + workers,
        )
      console.log(JSON.stringify({ browser: name, version: browser.version(), workers, result }))
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
