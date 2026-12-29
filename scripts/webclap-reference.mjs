// Independent optional smoke test. Developer-supplied unmodified browser-test-host
// files stay in ignored artifacts. This server is local, read-only and temporary.
import { chromium, firefox } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const dir = resolve(process.env.MX_WEBCLAP_HOST ?? 'artifacts/vocal/reference/host')
const plugin = await readFile('artifacts/vocal/plugins/mixelry-vocal-tune.wclap')
const server = createServer(async (req, res) => {
  const url = req.url ?? ''
  if (req.method !== 'GET') return res.writeHead(405).end()
  if (url === '/')
    return res
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<title>mixelry WCLAP compatibility</title><link rel="icon" href="data:,">')
  if (url === '/processor.wclap.wasm')
    return res.writeHead(200, { 'content-type': 'application/wasm' }).end(plugin)
  if (/^\/host\/[a-zA-Z0-9/_-]+\.(?:wasm|mjs)$/.test(url)) {
    try {
      const data = await readFile(join(dir, url.slice(6)))
      return res
        .writeHead(200, { 'content-type': url.endsWith('wasm') ? 'application/wasm' : 'text/javascript' })
        .end(data)
    } catch {
      console.error('Missing local host resource', url)
    }
  }
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const base = 'http://127.0.0.1:' + server.address().port
  for (const channel of process.argv.slice(2).length ? process.argv.slice(2) : ['chrome']) {
    const browser =
      channel === 'firefox'
        ? await firefox.launch({ firefoxUserPrefs: { 'media.volume_scale': '0.0' } })
        : await chromium.launch({ channel, args: ['--mute-audio', '--disable-gpu'] })
    try {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (e) => {
        errors.push(e.message)
        console.error(String(e))
      })
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning' || m.text().startsWith('test/'))
          console.log(m.text().slice(0, 250))
      })
      await page.goto(base)
      for (const rate of [44100, 48000, 96000]) {
        const result = await page.evaluate(async (rate) => {
          async function run() {
            const Node = (await import('/host/clap-audionode.mjs')).default
            const module = new Node('/processor.wclap.wasm')
            const list = await module.plugins()
            console.log('test/descriptor', JSON.stringify(list).slice(0, 195))
            const ctx = new AudioContext({ sampleRate: rate })
            await ctx.resume()
            try {
              const node = await module.createNode(ctx, list[0].id, {
                numberOfInputs: 1,
                numberOfOutputs: 1,
                channelCount: 2,
                channelCountMode: 'explicit',
                outputChannelCount: [2],
              })
              const params = await node.getParams()
              console.log('test/params', JSON.stringify(params).slice(0, 145))
              for (const [id, val] of [
                [1, 100],
                [2, 0],
                [3, 0],
                [7, 9],
                [8, 1],
              ])
                await node.setParam(id, val)
              const state = await node.saveState()
              const source = ctx.createOscillator(),
                meter = ctx.createAnalyser(),
                zero = ctx.createGain()
              source.frequency.value = 230
              meter.fftSize = 8192
              zero.gain.value = 0
              source.connect(node)
              node.connect(meter)
              meter.connect(zero)
              zero.connect(ctx.destination)
              source.start()
              async function read() {
                const before = ctx.currentTime
                while (ctx.currentTime - before < 0.36 + meter.fftSize / rate)
                  await new Promise((ok) => setTimeout(ok, 25))
                const pcm = new Float32Array(meter.fftSize),
                  edges = []
                meter.getFloatTimeDomainData(pcm)
                for (let i = 1; i < pcm.length; i++)
                  if (pcm[i - 1] <= 0 && pcm[i] > 0) edges.push(i - pcm[i] / (pcm[i] - pcm[i - 1]))
                return (rate * (edges.length - 1)) / (edges.at(-1) - edges[0])
              }
              const corrected = await read()
              await node.setParam(10, 1)
              const dry = await read()
              await node.loadState(state)
              const restored = await read()
              source.stop()
              return {
                rate,
                id: list[0].id,
                parameters: params.length,
                size: state.byteLength,
                corrected,
                dry,
                restored,
              }
            } finally {
              await ctx.close()
            }
          }
          return Promise.race([
            run(),
            new Promise((_, fail) => setTimeout(() => fail(Error('Reference host timeout')), 12000)),
          ])
        }, rate)
        console.log(channel, result)
        assert.equal(result.id, 'io.github.0o120.mixelry.vocal-tune')
        assert.equal(result.parameters, 22)
        assert.equal(result.size, 184)
        assert.ok(
          Math.abs(result.corrected - 220) < 0.1 &&
            Math.abs(result.dry - 230) < 0.1 &&
            Math.abs(result.restored - 220) < 0.1,
        )
      }
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
