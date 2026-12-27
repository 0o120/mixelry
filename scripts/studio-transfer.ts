/** Exercise real browser file, stream and recovery paths with a generated
 * stereo recording. Only the OS file picker is substituted. A fresh
 * persistent profile on each origin keeps every test away from user data. */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, open, rmdir, stat, statfs, unlink } from 'node:fs/promises'
import { cpus, release, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, expect, type BrowserContext, type Page } from '@playwright/test'
import { preview, type PreviewServer } from 'vite'
import { waveHeader } from '../src/media/pcm'
import { decodeDownload } from '../tests/e2e/signals'
import { watch } from '../tests/e2e/support'

const option = (key: string, fallback: string) =>
  process.argv.find((s) => s.startsWith('--' + key + '='))?.split('=')[1] ?? fallback
const channel = option('browser', 'chrome')
const large = process.argv.includes('--rf64')
const seconds = Number(option('seconds', '32'))
const port = Number(process.env.MX_PORT || 4654)
if (
  !['chrome', 'msedge', 'chromium'].includes(channel) ||
  !Number.isInteger(seconds) ||
  seconds < 2 ||
  seconds > 3600
)
  throw Error('Use Chrome, Edge (msedge) or Chromium and an integer duration from 2 to 3600 seconds.')
if (large && process.argv.some((v) => v.startsWith('--seconds=')))
  throw Error('RF64 sets its own length. Omit --seconds.')
const site = resolve(process.env.MX_DIST || 'dist')
const build = readFileSync(join(site, 'index.html'), 'utf8').match(/index-[\w-]+\.js/)?.[0]
assert.ok(build, 'Build the production studio first.')
const root = resolve('artifacts')
await mkdir(root, { recursive: true })
const label = option('label', 'transfer-' + channel + '-' + Date.now())
if (!/^[A-Za-z0-9_-]{1,80}$/.test(label))
  throw Error('Use a short label containing letters, digits, underscores or hyphens.')
const report = join(root, label + '.json')
const rate = 48000,
  frames = large ? 2 ** 29 + 16384 : seconds * rate
const reference = 2 ** 34 + 19
const header = waveHeader({
  rate,
  frames,
  channels: 2,
  bits: 32,
  timeReference: reference,
  title: 'Generated recording',
})
const size = header.byteLength + frames * 8
const boundary = large ? Math.floor((2 ** 32 - header.length) / 8) : frames - 16384
const begin = boundary - 4096,
  cut = boundary + 32
const tail = Buffer.alloc((frames - begin) * 8)
// Asymmetric, exactly representable codes distinguish channel swaps,
// truncated reads, silence, slips and an incorrect native stride.
for (let i = 0; i < tail.length / 4; i++)
  tail.writeFloatLE((((Math.imul(i, 13873) + 7103) & 32767) - 16384) / 32768, i * 4)
const disk = await statfs(root)
assert.ok(
  disk.bavail * disk.bsize > size * 9,
  'Insufficient headroom for two profiles, originals and downloads.',
)
const work = await mkdtemp(join(root, 'generated-transfer-'))
const file = join(work, 'boundary.wav')
const servers: PreviewServer[] = []
const contexts = new Set<BrowserContext>()
const errors: string[][] = []
const stages: Record<string, unknown>[] = []
let created = false
const started = performance.now()
function record(stage: string, details: Record<string, unknown> = {}) {
  const row = { stage, msFromStart: Math.round(performance.now() - started), ...details }
  stages.push(row)
  console.log(JSON.stringify(row))
  const value = {
    build,
    channel,
    rate,
    frames,
    size,
    reference,
    large,
    boundary,
    begin,
    cut,
    os: release(),
    cpu: cpus()[0].model,
    ram: totalmem(),
    node: process.version,
    date: new Date().toISOString(),
    stages,
    errors: errors.flat(),
  }
  writeFileSync(report, JSON.stringify(value, null, 2) + '\n')
}
async function fixture() {
  const handle = await open(file, 'wx+')
  created = true
  try {
    assert.equal((await handle.write(header, 0, header.length, 0)).bytesWritten, header.length)
    await handle.truncate(size)
    assert.equal(
      (await handle.write(tail, 0, tail.length, header.length + begin * 8)).bytesWritten,
      tail.length,
    )
    await handle.sync()
  } finally {
    await handle.close()
  }
  assert.equal((await stat(file)).size, size)
  const info = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=duration_ts,sample_rate,channels,codec_name:format_tags=time_reference',
        '-of',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    ),
  )
  assert.equal(Number(info.streams[0].duration_ts), frames)
  assert.equal(Number(info.format.tags.time_reference), reference)
  assert.equal(info.streams[0].codec_name, 'pcm_f32le')
  const digest = createHash('sha256')
  for await (const buffer of createReadStream(file, { highWaterMark: 4 * 1024 ** 2 })) digest.update(buffer)
  const id = digest.digest('hex')
  record('fixture', { id, headerBytes: header.length, size })
  return id
}

const timeout = large ? 900000 : 240000
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const input = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })
const clips = (p: Page) => p.locator('.clip')
async function openProfile(first: boolean) {
  const base = first ? '/mixelry/' : '/'
  const bind = first ? port : port + 1
  servers.push(
    await preview({
      base,
      build: { outDir: site },
      preview: { port: bind, host: '127.0.0.1', strictPort: true },
    }),
  )
  const context = await chromium.launchPersistentContext('', {
    channel,
    acceptDownloads: true,
    headless: true,
    viewport: { width: 1366, height: 768 },
    args: ['--mute-audio', '--disable-gpu', '--disable-blink-features=WebGPU'],
  })
  contexts.add(context)
  context.once('close', () => contexts.delete(context))
  const page = context.pages()[0] ?? (await context.newPage())
  errors.push(watch(page))
  page.setDefaultTimeout(60000)
  // An ordinary OPFS handle gives the application a native writable stream.
  // Keep this a plain script, independent of a TS runner's helper functions.
  await page.addInitScript({
    content:
      "Object.defineProperty(window,'showSaveFilePicker',{async value(){const dir=await navigator.storage.getDirectory();return dir.getFileHandle('check.mixelry',{create:true})}})",
  })
  await page.goto('http://127.0.0.1:' + bind + base)
  await expect(input(page)).toBeAttached()
  await expect(page.locator('.busy')).toHaveCount(0)
  const quota = await page.evaluate(async () => (await navigator.storage.estimate()).quota)
  assert.ok((quota ?? 0) > size * (first ? 2.1 : 1.1), 'Insufficient estimated profile space.')
  await expect(page.locator('script[type=module]').first()).toHaveAttribute('src', './assets/' + build)
  record('profile', {
    base,
    quota,
    version: context.browser()?.version(),
    isolated: await page.evaluate(() => crossOriginIsolated),
  })
  return page
}

async function saved(page: Page, stage: string, action: () => Promise<unknown>) {
  const before = performance.now()
  await action()
  // A fresh profile initially draws only the first few seconds. Fit before
  // checking distant clips. The editor deliberately virtualizes offscreen cuts.
  await page.waitForFunction(
    () =>
      document.querySelector('.toast.warning') ||
      (!document.querySelector('.busy') &&
        document.querySelector('.clip') &&
        document.querySelector('.save-status')?.textContent === 'Saved in this browser'),
    null,
    { timeout },
  )
  await expect(page.locator('.toast.warning')).toHaveCount(0)
  const elapsed = performance.now() - before
  await button(page, 'Fit song').click()
  const usage = await page.evaluate(async () => (await navigator.storage.estimate()).usage)
  record(stage, { durationMs: Math.round(elapsed), usage })
}
async function checkCut(page: Page) {
  await expect(clips(page)).toHaveCount(2)
  await expect(clips(page).first()).toHaveAttribute('aria-label', new RegExp(' 0 to ' + cut + ' frames$'))
  await expect(clips(page).last()).toHaveAttribute(
    'aria-label',
    new RegExp(' ' + cut + ' to ' + frames + ' frames$'),
  )
}

async function printTail(page: Page, stage: string) {
  const before = performance.now()
  await button(page, 'Export').click()
  const choose = (name: string, v: string) =>
    page.getByRole('combobox', { name, exact: true }).selectOption(v)
  await choose('Range', 'selection')
  await choose('Bit depth', '32')
  for (const [name, value] of [
    ['End frame', frames],
    ['Start frame', begin],
  ] as const) {
    const spin = page.getByRole('spinbutton', { name, exact: true })
    await spin.fill(String(value))
    await spin.press('Tab')
    await expect(spin).toHaveValue(String(value))
  }
  await expect(page.getByLabel('Include effect tails')).not.toBeChecked()
  const waiting = page.waitForEvent('download', { timeout })
  await button(page, 'Render mix').click()
  const { samples, frames: count, metadata } = decodeDownload(await (await waiting).path())
  assert.equal(count, frames - begin)
  assert.equal(metadata.sample_rate, '48000')
  assert.equal(metadata.channels, 2)
  const actual = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  assert.ok(actual.equals(tail), 'Decoded tail differs from the generated stereo data.')
  await button(page, 'Done').click()
  record(stage, {
    durationMs: Math.round(performance.now() - before),
    frames: count,
    bytesMatched: actual.byteLength,
  })
}

async function transfer(page: Page, id: string) {
  await button(page, 'Save portable project').click()
  const start = performance.now()
  await button(page, 'Save full history as').click()
  await page.waitForFunction(
    () =>
      document.querySelector('.toast')?.textContent?.includes('Portable copy saved') ||
      document.querySelector('.toast.warning') ||
      document.querySelector('.toast')?.textContent === 'Cancelled',
    null,
    { timeout },
  )
  await expect(page.locator('.toast')).toContainText('Portable copy saved')
  const written = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory()
    const f = await (await dir.getFileHandle('check.mixelry')).getFile()
    const h = new Uint8Array(await f.slice(0, 48).arrayBuffer())
    const n = new DataView(h.buffer).getUint32(12, true)
    if (n < 2 || n > 67108864) throw Error('Unexpected project header.')
    const data = JSON.parse(await f.slice(48, 48 + n).text())
    return {
      magic: new TextDecoder().decode(h.slice(0, 7)),
      n,
      length: f.size,
      ids: Object.keys(data.project.assets),
      revisions: data.project.revisions.length,
    }
  })
  assert.equal(written.magic, 'MIXELRY')
  assert.deepEqual(written.ids, [id])
  assert.equal(written.length, size + 48 + written.n)
  assert.equal(written.revisions, 3)
  record('portable', { durationMs: Math.round(performance.now() - start), ...written })
  // A browser-managed temporary download transfers the file without passing
  // a multi-gigabyte Buffer through the automation protocol.
  const pending = page.waitForEvent('download', { timeout })
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const data = await (await root.getFileHandle('check.mixelry')).getFile()
    const link = document.createElement('a')
    link.download = 'check.mixelry'
    link.href = URL.createObjectURL(data)
    document.body.appendChild(link)
    link.click()
    link.remove()
  })
  const path = await (await pending).path()
  assert.equal((await stat(path)).size, written.length)
  return path
}

try {
  const id = await fixture()
  const page = await openProfile(true)
  await saved(page, 'import', () => input(page).setInputFiles(file))
  await expect(clips(page)).toHaveAttribute('aria-label', new RegExp(' 0 to ' + frames + ' frames$'))
  await page.locator('.position').click()
  const field = page.getByLabel('Playhead frame', { exact: true })
  await field.fill(String(cut))
  await field.press('Enter')
  await button(page, 'Close').click()
  await saved(page, 'split', async () => {
    await page.keyboard.press('s')
    await expect(clips(page)).toHaveCount(2)
  })
  await saved(page, 'reopen', () => page.reload())
  await checkCut(page)
  await printTail(page, 'initial tail')
  const path = await transfer(page, id)
  const fresh = await openProfile(false)
  await saved(fresh, 'restore', () => input(fresh).setInputFiles(path))
  await checkCut(fresh)
  await page.context().close()
  await unlink(file)
  created = false
  await saved(fresh, 'reopen restored', () => fresh.reload())
  await checkCut(fresh)
  await printTail(fresh, 'restored tail')
  await saved(fresh, 'undo', async () => {
    await fresh.keyboard.press('Control+z')
    await expect(clips(fresh)).toHaveCount(1)
  })
  await expect(clips(fresh)).toHaveAttribute('aria-label', new RegExp(' 0 to ' + frames + ' frames$'))
  await printTail(fresh, 'unsplit tail')
  await fresh.context().close()
  assert.deepEqual(errors.flat(), [])
  record('passed')
  console.log('Report', report)
} catch (error) {
  record('failed', { error: String(error) })
  throw error
} finally {
  try {
    await Promise.all([...contexts].map((ctx) => ctx.close()))
  } finally {
    await Promise.all(servers.map((server) => server.close()))
    if (created) await unlink(file)
    await rmdir(work)
  }
}
