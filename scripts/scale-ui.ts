import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { audioClip, newTrack, songTemplate, newProject } from '../src/domain'
import { RATE, type Project } from '../src/model'
import { envelope } from '../src/storage/archive'
import { waveHeader } from '../src/media/pcm'
import { decodeDownload } from '../tests/e2e/signals'
import { watch } from '../tests/e2e/support'

const option = (key: string, fallback: string) =>
  process.argv
    .slice(2)
    .find((a) => a.startsWith('--' + key + '='))
    ?.split('=')[1] ?? fallback
const seconds = Number(option('seconds', '90')),
  clipCount = Number(option('clips', '3600'))
const points = Number(option('points', '18001')),
  cycles = Number(option('cycles', '2'))
const label = option('label', 'dense-' + seconds),
  channel = option('browser', 'chrome')
const root = option('path', '/mixelry/')
const moving = option('automation', 'unity') === 'moving'
const actions = Number(option('actions', '14'))
assert(Number.isSafeInteger(actions) && actions > 0 && actions <= 500)
assert(['chrome', 'chromium', 'msedge'].includes(channel) && ['/', '/mixelry/'].includes(root))
assert(Number.isInteger(seconds) && seconds >= 2 && seconds <= 3600)
assert(Number.isInteger(clipCount) && clipCount >= 1 && clipCount <= Math.min(RATE * seconds, 30000))
assert(Number.isInteger(points) && points >= 2 && points <= 500000)
assert(Number.isInteger(cycles) && cycles >= 1 && cycles <= 20 && /^[a-z\d-]+$/.test(label))
const port = Number(process.env.MX_PORT ?? 4665)
const prefix = 'http://127.0.0.1:' + port
const path = resolve('.test-data', 'scale-ui-' + seconds + (moving ? '-motion' : '') + '.mixelry')
mkdirSync('artifacts', { recursive: true })
mkdirSync('.test-data', { recursive: true })
const frames = seconds * RATE
assert(points <= frames + 1)
const lane = Array.from({ length: points }, (_, i) => ({
  frame: Math.round((frames * i) / (points - 1)),
  value: moving ? Math.round((-6 + 6 * Math.sin(i * 0.083) + 1.5 * Math.cos(i * 0.337)) * 100) / 100 : 0,
  curve: moving ? [0, 0.5, -0.4, 1, -1][i % 5] : 0,
}))
// Include the absolute second in the samples. A wrong, whole-second seek
// must be visible to the independent verifier, even in the unity case.
function encodeLocation(second: number) {
  block.writeInt16LE(second + 1, 0)
  block.writeInt16LE(-second - 1, 2)
  block.writeInt16LE(second + 1, 96000)
  block.writeInt16LE(-second - 1, 96002)
}
const block = Buffer.alloc(RATE * 4)
for (let i = 0; i < RATE; i++) {
  const amplitude = 0.15 + 0.52 * Math.exp(-(i % 12000) / 2000)
  block.writeInt16LE(Math.round(32767 * amplitude * Math.sin((2 * Math.PI * i * 997) / RATE)), i * 4)
  block.writeInt16LE(Math.round(32767 * amplitude * Math.sin((2 * Math.PI * i * 1319) / RATE)), i * 4 + 2)
}
function fixture() {
  const wave = waveHeader({ rate: RATE, frames, channels: 2, bits: 16 })
  const hash = createHash('sha256').update(wave)
  for (let i = 0; i < seconds; i++) {
    encodeLocation(i)
    hash.update(block)
  }
  const asset = {
    id: hash.digest('hex'),
    size: wave.length + frames * 4,
    codec: 'PCM WAV',
    rate: RATE,
    bits: 16,
    frames,
    channels: 2,
    name: 'Control source.wav',
  }
  const s = songTemplate('Large arrangement'),
    t = newTrack('audio', 'Control')
  for (let i = 0; i < clipCount; i++) {
    const start = Math.round((frames * i) / clipCount)
    t.clips.push({
      ...audioClip(asset, start),
      name: 'Part ' + (i + 1),
      offset: start,
      length: Math.round((frames * (i + 1)) / clipCount) - start,
    })
  }
  t.automation = [
    {
      param: 'gainDb',
      points: lane,
    },
  ]
  s.tracks = [t]
  const project: Project = { ...newProject(s), assets: { [asset.id]: asset } }
  const manifest = envelope(project, true)
  const file = openSync(path, 'w')
  function all(data: Uint8Array) {
    let done = 0
    while (done < data.length) {
      const n = writeSync(file, data, done, data.length - done)
      if (!n) throw Error('Short fixture write')
      done += n
    }
  }
  try {
    for (const section of manifest) all(section)
    all(wave)
    for (let i = 0; i < seconds; i++) {
      encodeLocation(i)
      all(block)
    }
  } finally {
    closeSync(file)
  }
  return statSync(path).size
}
const size = fixture()
const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  env: { ...process.env, MX_PORT: String(port), MX_ONE_PORT: '1' },
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const round = (n: number) => Math.round(n * 10) / 10
async function painted(p: Page) {
  await p.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
}
async function measured(p: Page, fn: () => Promise<unknown>) {
  const t = performance.now()
  await fn()
  await painted(p)
  return round(performance.now() - t)
}
async function run() {
  const ok = await Promise.race([
    once(server.stdout, 'data').then(() => true),
    once(server, 'exit').then(() => false),
  ])
  assert(ok)
  const browser = await chromium.launch({
    channel,
    args: [
      '--disable-gpu',
      '--disable-blink-features=WebGPU',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
    ],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true })
    page.setDefaultTimeout(180000)
    const errors = watch(page)
    const cdp = await page.context().newCDPSession(page)
    const btn = (name: string) => page.getByRole('button', { name, exact: true })
    const numeric = async (name: string, f: number) => {
      const box = page.getByRole('spinbutton', { name, exact: true })
      await box.fill(String(f))
      await box.press('Enter')
    }
    async function snapshot(stage: string) {
      await page.requestGC()
      const memory = await cdp.send('Runtime.getHeapUsage')
      const usage = await page.evaluate(() => ({
        dom: document.querySelectorAll('*').length,
        canvases: document.querySelectorAll('canvas').length,
        buttons: document.querySelectorAll('button').length,
      }))
      const result = { stage, ...usage, usedHeap: memory.usedSize, backingBytes: memory.backingStorageSize }
      console.log(JSON.stringify(result))
      return result
    }
    await page.goto(prefix + root)
    await page.locator('.app').waitFor()
    await page.locator('.busy').waitFor({ state: 'hidden' })
    const samples = [await snapshot('empty')]
    const initial = await measured(page, async () => {
      await page.locator('input[aria-label="Choose audio or project files"]').setInputFiles(path)
      await page.getByLabel('Project name', { exact: true }).waitFor()
      await page.locator('.clip, .dense-clips').first().waitFor()
      await page.getByText('Saved in this browser', { exact: true }).waitFor()
      await page.locator('.busy').waitFor({ state: 'hidden' })
    })
    samples.push(await snapshot('inserted'))
    const reloads: number[] = []
    for (let i = 0; i < cycles; i++) {
      const duration = await measured(page, async () => {
        await page.reload()
        await page.locator('.clip, .dense-clips').first().waitFor()
        await page.getByText('Saved in this browser', { exact: true }).waitFor()
      })
      reloads.push(duration)
      samples.push(await snapshot('reload ' + (i + 1)))
    }
    const fit = await measured(page, () => btn('Fit song').click())
    samples.push(await snapshot('fit all'))
    await page.screenshot({ path: 'artifacts/' + label + '-fit.png' })
    const openLane = await measured(page, async () => {
      await btn('Automation · Control').click()
      await page.locator('.automation-graph').waitFor()
    })
    samples.push(await snapshot('lane'))
    await page.screenshot({ path: 'artifacts/' + label + '-lane.png' })
    const wheel: number[] = []
    // Keep Playwright dispatch / two-frame latency separately from the
    // browser's event timestamp, updated scale label and first rAF callback.
    // The callback is a response proxy. It cannot time physical scanout.
    const timing = await page.evaluateHandle(() => {
      const samples: {
        dispatch: number
        scale: number
        nextFrame: number
        secondFrame: number
        changed: boolean
      }[] = []
      const scale = document.querySelector('.timeline-foot span')!
      const controller = new AbortController()
      window.addEventListener(
        'wheel',
        (event: WheelEvent) => {
          if (!event.ctrlKey) return
          const at = event.timeStamp,
            previous = scale.textContent
          const result = {
            dispatch: performance.now() - at,
            scale: -1,
            nextFrame: -1,
            secondFrame: -1,
            changed: false,
          }
          samples.push(result)
          const observer = new MutationObserver(() => {
            if (scale.textContent !== previous && result.scale < 0) result.scale = performance.now() - at
          })
          observer.observe(scale, { characterData: true, childList: true, subtree: true })
          requestAnimationFrame(() => {
            result.nextFrame = performance.now() - at
            result.changed = scale.textContent !== previous
            requestAnimationFrame(() => {
              result.secondFrame = performance.now() - at
              observer.disconnect()
            })
          })
        },
        { passive: true, capture: true, signal: controller.signal },
      )
      return { samples, controller }
    })
    const area = (await page.locator('.ruler').boundingBox())!
    await page.mouse.move(area.x + area.width * 0.72, area.y + 23)
    await page.keyboard.down('Control')
    for (let i = 0; i < actions; i++)
      wheel.push(await measured(page, () => page.mouse.wheel(0, i % 2 ? -65 : 65)))
    await page.keyboard.up('Control')
    await painted(page)
    const responses = await timing.evaluate((data) => {
      data.controller.abort()
      return data.samples
    })
    await timing.dispose()
    assert.equal(responses.length, wheel.length, 'every trusted wheel event arrived')
    assert(
      responses.every((s) => s.scale >= 0 && s.secondFrame >= s.nextFrame),
      'each zoom published the new scale',
    )
    const pct = (values: number[], p: number) =>
      round([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1])
    const p95 = {
      dispatch: pct(
        responses.map((s) => s.dispatch),
        0.95,
      ),
      scale: pct(
        responses.map((s) => s.scale),
        0.95,
      ),
      nextFrame: pct(
        responses.map((s) => s.nextFrame),
        0.95,
      ),
      secondFrame: pct(
        responses.map((s) => s.secondFrame),
        0.95,
      ),
      dispatchToScale: pct(
        responses.map((s) => s.scale - s.dispatch),
        0.95,
      ),
      dispatchToFrame: pct(
        responses.map((s) => s.nextFrame - s.dispatch),
        0.95,
      ),
      changedAtFirstFrame: responses.filter((s) => s.changed).length,
    }
    await btn('Collapse lower panel').click()
    const start = frames - 39841,
      end = frames - 17
    await page.locator('.position').click()
    await numeric('Selection end', end)
    await numeric('Selection start', start)
    await numeric('Playhead frame', start)
    await btn('Close').click()
    const seek = await measured(page, () => btn('Play').click())
    await page.waitForFunction(
      () =>
        Number(document.querySelector<HTMLElement>('.master-meter .meter')?.style.getPropertyValue('--a')) >
        0.02,
    )
    await btn('Stop').click()
    await btn('Export').click()
    await page.getByRole('combobox', { name: 'Range', exact: true }).selectOption('selection')
    await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
    const getting = page.waitForEvent('download')
    const print = performance.now()
    await btn('Render mix').click()
    const wav = resolve('artifacts', label + '-end.wav')
    await (await getting).saveAs(wav)
    const exportMs = round(performance.now() - print)
    const { samples: audio, frames: reported } = decodeDownload(wav)
    assert.equal(reported, end - start)
    let peakError = 0,
      index = 0
    for (let i = 0; i < reported; i++) {
      const frame = start + i
      while (index + 1 < lane.length - 1 && frame >= lane[index + 1].frame) index++
      const a = lane[index],
        b = lane[index + 1]
      const x = (frame - a.frame) / (b.frame - a.frame)
      const y = a.curve < 0 ? 1 - (1 - x) ** (1 - 3 * a.curve) : x ** (1 + 3 * a.curve)
      const level = 10 ** ((a.value + (b.value - a.value) * y) / 20)
      for (let channel = 0; channel < 2; channel++) {
        const at = frame % RATE
        const native =
          at === 0 || at === RATE / 2
            ? (Math.floor(frame / RATE) + 1) * (channel === 0 ? 1 : -1)
            : block.readInt16LE(at * 4 + channel * 2)
        const ideal = Math.fround((native / 32768) * level)
        peakError = Math.max(peakError, Math.abs(audio[2 * i + channel] - ideal))
      }
    }
    assert(peakError <= (moving ? 1e-7 : 0), 'Residual ' + peakError)
    samples.push(await snapshot('rendered late selection'))
    const stats = {
      time: new Date().toISOString(),
      node: process.version,
      channel,
      version: browser.version(),
      build: readFileSync(resolve(process.env.MX_DIST ?? 'dist', 'index.html'), 'utf8').match(
        /index-[\w-]+.js/,
      )?.[0],
      path: root,
      seconds,
      clipCount,
      points,
      size,
      cycles,
      initial,
      reloads,
      fit,
      openLane,
      wheel,
      p95,
      responses,
      seek,
      exportMs,
      moving,
      peakError,
      matchingFrames: reported,
      samples,
      errors,
    }
    writeFileSync('artifacts/' + label + '.json', JSON.stringify(stats, null, 2))
    console.log(
      JSON.stringify({
        initial,
        reloads,
        fit,
        openLane,
        wheel,
        p95,
        seek,
        exportMs,
        moving,
        peakError,
        matchingFrames: reported,
        errors,
      }),
    )
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
try {
  await run()
} finally {
  server.kill()
}
