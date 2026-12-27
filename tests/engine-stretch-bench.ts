import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Deck } from '../src/engine/deck'
import { PageCache, PagePlan, type SourceMap } from '../src/engine/pages'
import { testSong, testTrack, testClip, signal } from '../scripts/engine-fixtures'
import type { Sources } from '../src/model'

function pages(sources: Sources, blockSize: number) {
  const map: SourceMap = {}
  for (const [id, pcm] of Object.entries(sources))
    map[id] = {
      rate: pcm.rate,
      channels: [],
      stream: { id, frames: pcm.channels[0].length, channels: pcm.channels.length, blockSize },
    }
  return map
}
// Emulate completed decoder reads outside each timed render. Revisit
// resident blocks before loading a new batch, as a live cache would.
function feed(deck: Deck, sources: Sources, at: number, block: number, plan: PagePlan) {
  const song = deck.renderer.song
  deck.pages.refresh(plan.playback(at, 8192, song.loopEnabled ? song.loop : undefined))
  const requests = deck.renderer.need(at, 8192)
  for (const { id, index } of requests) {
    const start = index * block
    deck.renderer.feed(
      id,
      index,
      sources[id].channels.map((x) => x.slice(start, start + block)),
    )
  }
  assert.equal(deck.renderer.need(at, 8192, true).length, 0, 'Preload must include both sides of a wrap.')
}

// Generated, uncorrelated stereo probes share the same clip boundaries.
// Keep the audible seams aligned, including hard seeks into a grain.
function measure(native: number, count: number) {
  const song = testSong(),
    sources: Sources = {},
    ids = new Set<string>()
  // 1800 x 128 is longer than the clip. Exercise a loop so that the
  // last 300 quanta continue processing the same active sources.
  song.loopEnabled = true
  song.loop.end = 192000
  for (let i = 0; i < count; i++) {
    const id = 'stretch' + i
    ids.add(id)
    const clip = testClip(id, 192000)
    clip.speed = 0.75
    const track = testTrack(id)
    track.gainDb = -18
    track.clips.push(clip)
    song.tracks.push(track)
    sources[id] = { rate: native, channels: [signal(native * 3, 14 + i), signal(native * 3, 123 + i)] }
  }
  const streamed = process.argv.includes('--streams'),
    block = 16384
  const map = streamed ? pages(sources, block) : sources
  const deck = new Deck(song, map, 48000, ids)
  const plan = new PagePlan(song, map, 48000, ids)
  deck.play(0)
  const left = new Float32Array(128),
    right = left.slice()
  const times: number[] = []
  let peak = 0
  for (let i = 0; i < 1800; i++) {
    if (streamed && i % 32 === 0) feed(deck, sources, deck.frame, block, plan)
    const t = performance.now()
    deck.render(left, right)
    if (i > 150) times.push(performance.now() - t)
    peak = Math.max(peak, Math.abs(left[45]), Math.abs(right[45]))
  }
  if (!(peak > 0 && Number.isFinite(peak)) || !deck.playing) throw new Error('Invalid preview output.')
  assert.equal(deck.renderer.stats.missingFrames, 0, 'Unexpected active playback gap')
  times.sort((a, b) => a - b)
  const ms = (q: number) => Number(times[Math.floor((times.length - 1) * q)].toFixed(3))
  const total = times.reduce((a, b) => a + b, 0)
  const loadPercent = Number(((total * 48000) / (10 * 128 * times.length)).toFixed(2))
  const seeks: number[] = []
  for (let i = 0; i < 36; i++) {
    const position = (i * 12853) % 180000
    if (streamed) feed(deck, sources, position, block, plan)
    const t = performance.now()
    deck.seek(position)
    deck.render(left, right)
    seeks.push(performance.now() - t)
    assert.ok(deck.playing && left.some((v) => v !== 0))
    assert.equal(deck.renderer.stats.missingFrames, 0, 'Unexpected seek gap at ' + position)
  }
  assert.equal(deck.renderer.stats.missingFrames, 0)
  seeks.sort((a, b) => a - b)
  return {
    native,
    count,
    streamed,
    loadPercent,
    p50ms: ms(0.5),
    p95ms: ms(0.95),
    p99ms: ms(0.99),
    maxMs: ms(1),
    overBudget: times.filter((x) => x > 128000 / 48000).length,
    seekP95ms: Number(seeks[Math.floor(0.95 * seeks.length)].toFixed(3)),
    seekMaxMs: Number(seeks.at(-1)!.toFixed(3)),
  }
}
function verify() {
  // Reproduce a jump into the final page immediately before wrapping
  // back into a cached first page. The first page was the oldest entry.
  for (const keep of [false, true]) {
    const cache = new PageCache()
    cache.limit(3 * 16 * 4)
    for (let i = 0; i < 3; i++) cache.feed('clip', i, [new Float32Array(16)])
    if (keep) assert.ok(cache.refresh([{ id: 'clip', index: 0 }]))
    cache.feed('clip', 3, [new Float32Array(16)])
    assert.equal(cache.contains('clip', 0), keep)
    assert.equal(
      cache.refresh([
        { id: 'clip', index: 0 },
        { id: 'clip', index: 3 },
      ]),
      keep,
    )
    assert.equal(cache.stats.evictions, 1)
  }
  const sum = createHash('sha256')
  let samples = 0
  for (const [native, rate] of [
    [48000, 48000],
    [44100, 48000],
    [96000, 48000],
    [48000, 44100],
  ]) {
    const song = testSong(),
      sources: Sources = {},
      ids = new Set<string>()
    for (let j = 0; j < 9; j++) {
      const id = 'v' + j
      ids.add(id)
      const track = testTrack(id),
        clip = testClip(id, 127013, 0, 17)
      track.gainDb = -18
      track.clips.push(clip)
      song.tracks.push(track)
      const n = native * 3,
        a = signal(n, 100 + j),
        b = signal(n, 208 + j)
      clip.speed = 0.75
      if (j % 2) clip.reverse = true
      if (j === 2)
        clip.warp = [
          { frame: 0, source: 11 },
          { frame: 42311, source: native * 1.4 },
          { frame: 127013, source: n - 103 },
        ]
      if (j === 3) clip.channel = 1
      if (j === 4) {
        a.fill(0)
        b.fill(0)
        for (let i = 731; i < n; i += 4009) {
          a[i] = 0.625
          b[i] = -0.3125
        }
      }
      if (j === 5)
        for (let i = 0; i < n; i++) {
          a[i] = Math.sin((i * 997 * 2 * Math.PI) / native) * 0.5
          b[i] = -a[i]
        }
      if (j === 6) clip.speed = 1
      sources[id] = { rate: native, channels: [a, b] }
    }
    const deck = new Deck(song, sources, rate, ids)
    const order = new Set([...ids].reverse()),
      block = 1024
    const mapped = pages(sources, block),
      stream = new Deck(song, mapped, rate, order)
    const plan = new PagePlan(song, mapped, rate, order)
    deck.play(0)
    stream.play(0)
    for (const start of [0, 50003, 217, 91873]) {
      if (start) {
        deck.seek(start)
        stream.seek(start)
      }
      for (let j = 0; j < 117; j++) {
        if (j % 12 === 0) feed(stream, sources, stream.frame, block, plan)
        if (j === 64) {
          deck.update(song, sources, undefined, ids)
          feed(stream, sources, stream.frame, block, plan)
          stream.update(song, mapped, undefined, order)
        }
        const size = [128, 17, 384, 113, 226][j % 5]
        const l = new Float32Array(size),
          r = l.slice()
        const x = l.slice(),
          y = r.slice()
        deck.render(l, r)
        stream.render(x, y)
        assert.deepEqual(x, l)
        assert.deepEqual(y, r)
        sum.update(l)
        sum.update(r)
        samples += size * 2
      }
    }
    assert.equal(stream.renderer.stats.missingFrames, 0)
  }
  const digest = sum.digest('hex')
  console.log(JSON.stringify({ samples, digest }))
  // Float32 bytes from the original synchronous search, Node 24.15 x64.
  assert.equal(digest, '67a2e4046ccc381cd3aeb65bb39fc7c225239a13dd017e2fa6d60a21887bdc0a')
}
// The probe's only output is digital silence. Its input is the actual
// worklet signal after all 16 channels have been summed on the master.
const sinkSource = `
class Sink extends AudioWorkletProcessor {
  constructor(){
    super()
    this.port.onmessage=()=>{
      this.armed=true
      this.samples=0
      this.error=0
      this.port.postMessage('ready')
    }
  }
  process(inputs){
    const [l,r]=inputs[0]
    if(!this.armed||!l||!r)return true
    for(let i=0;i<l.length;i++){
      if(!this.samples&&!l[i]&&!r[i])continue
      if(!this.samples)this.port.postMessage('first')
      this.error=Math.max(this.error,Math.abs(l[i]-.125),Math.abs(r[i]+.125))
      if(++this.samples===9600){
        this.armed=false
        this.port.postMessage({samples:this.samples,error:this.error})
        break
      }
    }
    return true
  }
}
registerProcessor('cache-probe',Sink)`

const cacheProbe = `
import { Transport } from './live.js'
import { testSong, testTrack, testClip } from './fixtures.js'
import { inspectPcm, waveHeader } from './pcm.js'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function run(preview){
  if(crossOriginIsolated||typeof SharedArrayBuffer!=='undefined')throw Error('Expected a normal nonisolated host')
  const started=performance.now()
  const block=16384, count=16, rate=48000, frames=40*block
  const wave=new Float32Array(block*2)
  for(let i=0;i<block;i++){wave[2*i]=.0625;wave[2*i+1]=-.0625}
  const part=new Blob([wave])
  const file=new Blob([waveHeader({rate,channels:2,frames,bits:32}),...Array(40).fill(part)])
  const layout=await inspectPcm(file)
  const song=testSong(),sources={},ids=[]
  song.master.gainDb=-20*Math.log10(count)
  song.loopEnabled=true
  song.loop.end=frames
  for(let i=0;i<count;i++){
    const id='lane'+i,track=testTrack(id)
    ids.push(id)
    track.clips.push(testClip(id,frames))
    song.tracks.push(track)
    sources[id]={rate,channels:[Float32Array.of(NaN),Float32Array.of(NaN)],
      stream:{id,frames,channels:2,blockSize:block,blob:file,layout,previewStride:256}}
  }
  // The independent pilot timestamps playback even if all page-0
  // samples in an unprotected control are absent before the seam.
  const pilot=testTrack('pilot')
  pilot.clips.push(testClip('pilot',4*block))
  song.tracks.push(pilot)
  sources.pilot={rate,channels:[new Float32Array(4*block).fill(1),new Float32Array(4*block).fill(-1)]}
  const t=new Transport({sampleRate:rate})
  const errors=[]
  t.onerror=message=>errors.push(message)
  const d=t.diagnostics
  async function until(test,what){
    const limit=performance.now()+8000
    while(!test()){
      if(errors.length||performance.now()>limit)throw Error(what+' '+JSON.stringify({errors,d}))
      await pause(5)
    }
  }
  t.update(song,sources)
  let sink
  try{
    await t.resume()
    const ctx=t.context
    t.output.disconnect()
    await ctx.audioWorklet.addModule('./sink.js')
    sink=new AudioWorkletNode(ctx,'cache-probe',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]})
    t.output.connect(sink)
    sink.connect(ctx.destination)
    const setupMs=performance.now()-started
    const filling=performance.now()
    // Leave page 3 absent. The first low-window pass loads page 0
    // for each lane, so these are the 16 oldest pages. Every
    // high-window request fills three pages. The last adds two.
    await until(()=>d.blocks>=3*count,'Initial prefill')
    for(let i=4;i<=28;i+=3){
      t.seek(i*block)
      await until(()=>d.blocks>=(i+2)*count,'Prefill '+i)
    }
    t.seek(30*block)
    await until(()=>d.blocks===512,'Full cache')
    if(d.bytes!==64*1024*1024||d.evictions)throw Error('Invalid initial LRU state '+JSON.stringify(d))
    const fillMs=performance.now()-filling
    const gen=d.generation
    t.seek(10*block)
    await until(()=>d.generation>gen,'Park inside held media')
    // The edit joins old page 0 to new page 3. Preloading the latter
    // must keep all the former pages intact until the playhead passes.
    const next=structuredClone(song)
    const speed=preview ? .75 : 1, join=Math.round(block/speed)
    const end=join+Math.round((frames-3*block)/speed)
    next.loop.end=end
    for(const track of next.tracks){
      if(track.id==='pilot')continue
      const head=track.clips[0]
      head.speed=speed;head.length=join
      const tail={...head,id:head.id+'-tail',start:join,offset:3*block,length:end-join}
      ids.push(tail.id)
      track.clips.push(tail)
    }
    t.update(next,sources,preview?{stretchPreview:ids}:undefined)
    await until(()=>d.plans>=2,'Reposition the seam')
    let ready=false,first=0,captured
    sink.port.onmessage=({data})=>{
      if(data==='ready')ready=true
      else if(data==='first')first=performance.now()
      else captured=data
    }
    sink.port.postMessage('arm')
    await until(()=>ready,'Silent probe')
    // Only this interval is response time. Setup and the complete
    // 64 MiB cache fill above are deliberately outside it.
    const setupSkips=d.skippedDeviceFrames
    const playAt=performance.now()
    await t.play(join-2048)
    await until(()=>captured,'First page seam')
    const firstMs=first-playAt
    if(document.querySelector('[data-control]')){
      if(!d.missingFrames||!(captured.error>1e-6))throw Error('The unprotected control did not reproduce the dropped page '+JSON.stringify({preview,captured,d}))
      return {preview,unprotected:true,setupMs,fillMs,firstMs,...captured,bytes:d.bytes,evictions:d.evictions,missing:d.missingFrames,underruns:d.underruns}
    }
    if(captured.error>1e-6||d.missingFrames||!d.evictions)throw Error('Full cache seam '+JSON.stringify({preview,captured,d}))
    const positions=[.55,.19,.72,.03,.84,.25,.47,.91]
    for(const fraction of positions){
      const at=Math.round(end*fraction),before=d.generation
      t.seek(at)
      await until(()=>d.generation>before&&t.renderFrame()>at+1024,'Seek '+at)
    }
    const before=d.generation
    t.seek(end-7200)
    await until(()=>d.generation>before&&t.loopPass>0&&t.renderFrame()>4096,'Hot loop')
    if(d.missingFrames||d.underruns||d.faults||d.processorFailures||errors.length||d.bytes!==d.limit)
      throw Error('Seek after wrap '+JSON.stringify({preview,errors,d}))
    return {preview,setupMs,fillMs,firstMs,...captured,bytes:d.bytes,evictions:d.evictions,missing:d.missingFrames,underruns:d.underruns,
      processorFailures:d.processorFailures,setupSkips,playbackSkips:d.skippedDeviceFrames-setupSkips,rate:d.rate,quantum:d.quantum}
  }finally{
    t.stop()
    sink?.disconnect()
    await t.close()
  }
}
document.querySelector('button').onclick=()=>window.out=(async()=>[await run(false),await run(true)])()
`
async function browserProof() {
  const control = process.argv[2] === '--control'
  const delayed = control || process.argv[2] === '--delayed'
  let removed = 0
  const { chromium, firefox } = await import('@playwright/test')
  const { build } = await import('vite')
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const files = new Map<string, string | Uint8Array>()
  const result = await build({
    configFile: false,
    logLevel: 'error',
    publicDir: false,
    base: './',
    worker: {
      format: 'es',
      plugins: () =>
        delayed
          ? [
              {
                name: 'delayed-read-ahead-in-memory-only',
                enforce: 'pre',
                transform(code, id) {
                  if (!id.replaceAll('\\', '/').includes('/src/engine/feeder.ts')) return
                  const marker = 'output.postMessage(message, transfer)'
                  const ready =
                    "if (horizon === low && job.token) send({ op: 'ready', token: job.token, revision: plan.revision })"
                  if (!code.includes(marker) || !code.includes(ready))
                    throw Error('Unexpected feeder implementation')
                  removed++
                  // Model a 70 ms delayed secondary read after announcing the
                  // first 150 ms of coverage. Only the control suppresses refresh.
                  const instrumented = code.replace(
                    ready,
                    ready +
                      '\nif (horizon===low && job.token && job.frame<24000) await new Promise(done=>setTimeout(done,70))',
                  )
                  return control
                    ? instrumented.replace(marker, 'if(message.op!=="retain") ' + marker)
                    : instrumented
                },
              },
            ]
          : [],
    },
    build: {
      write: false,
      assetsInlineLimit: 0,
      target: 'es2022',
      rollupOptions: {
        input: {
          live: 'src/engine/live.ts',
          fixtures: 'scripts/engine-fixtures.ts',
          pcm: 'src/media/pcm.ts',
        },
        preserveEntrySignatures: 'strict',
        output: { entryFileNames: '[name].js' },
      },
    },
  })
  if (delayed && !removed) throw Error('The control did not instrument the in-memory feeder.')
  for (const item of Array.isArray(result) ? result : [result]) {
    if (!('output' in item)) throw Error('Expected static assets')
    for (const file of item.output) files.set(file.fileName, file.type === 'asset' ? file.source : file.code)
  }
  files.set(
    '',
    '<!doctype html><button' +
      (control ? ' data-control' : '') +
      '>Test</button><script type="module" src="./cache-test.js"></script>',
  )
  files.set('cache-test.js', cacheProbe)
  files.set('sink.js', sinkSource)
  const server = createServer((req, res) => {
    const name = req.url!.replace(/^\/mixelry\//, '')
    res.setHeader(
      'Content-Type',
      name === '' ? 'text/html' : name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
    )
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'",
    )
    if (!files.has(name)) res.statusCode = 404
    res.end(files.get(name))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing test address')
  try {
    for (const arg of process.argv.length > 3 ? process.argv.slice(3) : ['chrome', 'firefox']) {
      const engine = { chromium, chrome: chromium, msedge: chromium, firefox }[arg]
      if (!engine) throw Error('Unknown browser ' + arg)
      const browser = await engine.launch(
        engine === chromium
          ? { channel: arg === 'chromium' ? undefined : arg, args: ['--disable-gpu', '--mute-audio'] }
          : {},
      )
      try {
        const page = await browser.newPage()
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('requestfailed', (r) => errors.push(r.url()))
        await page.goto('http://127.0.0.1:' + address.port + '/mixelry/')
        await page.getByRole('button').click()
        const output = await page.evaluate('window.out')
        if (!output || errors.length) throw Error('Cache proof ' + errors.join(', '))
        console.log(JSON.stringify({ browser: arg, version: browser.version(), control, delayed, output }))
      } finally {
        await browser.close()
      }
    }
  } finally {
    server.close()
  }
}
if (['--browser', '--control', '--delayed'].includes(process.argv[2])) await browserProof()
else if (process.argv.includes('--verify')) verify()
else
  for (const native of [48000, 96000])
    for (const count of [1, 4, 8, 16, 24, 32]) console.log(JSON.stringify(measure(native, count)))
