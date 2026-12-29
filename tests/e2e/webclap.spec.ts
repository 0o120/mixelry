import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { head, newProject, newTrack, midiClip, songTemplate } from '../../src/domain'
import { packProject, unpackProject } from '../../src/storage'
import { vocalModule } from '../../src/webclap/vocal-built'
import { watch } from './support'
import { decodeDownload, wave } from './signals'

const sampleDir = process.env.MX_WEBCLAP_SAMPLES
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (p: Page) => p.getByRole('dialog', { name: 'WebCLAP plug-ins' })
const action = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const input = (p: Page) => panel(p).getByLabel('WebCLAP file', { exact: true })
const field = (p: Page, name: string) => panel(p).getByRole('combobox', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function open(page: Page) {
  await button(page, 'Studio tools').click()
  const search = page.getByRole('searchbox', { name: 'Find a tool' })
  await search.fill('WebCLAP')
  await search.press('Enter')
  await expect(panel(page)).toBeVisible()
}
async function upload(page: Page, second = 3) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const data = wave(48000, second, 11, 1)
  for (let i = 0; i < 48000 * second; i++)
    data.writeInt16LE(Math.round(7200 * Math.sin((2 * Math.PI * 230 * i) / 48000)), 44 + 2 * i)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Reference.wav', mimeType: 'audio/wav', buffer: data })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
}
async function checkFit(page: Page) {
  for (const width of [1366, 930, 690, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 640 : 768 })
    const sizes = await panel(page).evaluate((e) =>
      [e, ...e.querySelectorAll('.wc-shell,.dialog-footer,.dialog-content,.wc-parameters')].map(
        (v) => v.scrollWidth - v.clientWidth,
      ),
    )
    expect(Math.max(...sizes)).toBeLessThan(2)
  }
  await page.setViewportSize({ width: 1366, height: 768 })
}
async function axe(page: Page) {
  const a = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  expect(
    a.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
  ).toEqual([])
}
test('Local WebCLAP preview, sample-accurate print, settings, bypass and manual reload keep executable files outside the session', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  await upload(page)
  const workers: string[] = []
  page.on('worker', (w) => workers.push(w.url()))
  await open(page)
  await page.screenshot({ path: info.outputPath('webclap-start.png') })
  await checkFit(page)
  await axe(page)
  const wait = page.waitForEvent('download')
  await action(page, 'Download Vocal tune').click()
  const file = await wait,
    bytes = readFileSync(await file.path())
  expect(file.suggestedFilename()).toBe('mixelry-vocal-tune.wclap')
  expect(bytes.equals(Buffer.from(vocalModule))).toBeTruthy()
  await input(page).setInputFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/octet-stream',
    buffer: bytes,
  })
  await expect(action(page, 'Load in worker')).toBeEnabled()
  expect(workers).toHaveLength(0)
  await action(page, 'Load in worker').click()
  await expect(field(page, 'WebCLAP device')).toHaveValue('io.github.0o120.mixelry.vocal-tune')
  await expect(field(page, 'Root note')).toHaveValue('0')
  const workerUrl = workers.at(-1)!
  expect(workerUrl).toBeTruthy()
  await field(page, 'Root note').selectOption('9')
  await field(page, 'Tuning scale').selectOption('1')
  await action(page, 'Ramp Correction').click()
  await panel(page).getByRole('slider', { name: 'Correction end', exact: true }).press('End')
  await panel(page).getByText('Settings and device state').click()
  const state = page.waitForEvent('download')
  await action(page, 'Save device state').click()
  const binary = await state
  expect(readFileSync(await binary.path())).toHaveLength(184)
  await action(page, 'Reset controls').click()
  await expect(field(page, 'Root note')).toHaveValue('0')
  await panel(page)
    .getByLabel('WebCLAP state file')
    .setInputFiles(await binary.path())
  await expect(field(page, 'Root note')).toHaveValue('9')
  await action(page, 'Ramp Correction').click()
  await panel(page).getByRole('slider', { name: 'Correction end', exact: true }).press('End')
  const preset = page.waitForEvent('download')
  await action(page, 'Save settings').click()
  const presetFile = await preset
  await action(page, 'Reset controls').click()
  await panel(page)
    .getByLabel('WebCLAP settings file')
    .setInputFiles(await presetFile.path())
  await expect(field(page, 'Tuning scale')).toHaveValue('1')
  await expect(panel(page).getByRole('slider', { name: 'Correction end', exact: true })).toHaveValue('100')
  await panel(page).getByText('Settings and device state').click()
  await action(page, 'Render preview').click()
  await expect(panel(page).locator('.wc-result')).toContainText('768 samples compensated')
  await page.screenshot({ path: info.outputPath('webclap-ready.png') })
  await checkFit(page)
  await axe(page)
  if (browserName !== 'webkit') {
    await action(page, 'A · Source').click()
    await expect(action(page, 'A · Source')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'B · Print').click()
    await action(page, 'Difference').click()
    await expect(action(page, 'Difference')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'Stop WebCLAP preview').click()
  }
  const wav = page.waitForEvent('download')
  await action(page, 'Save WAV').click()
  const mix = decodeDownload(await (await wav).path())
  expect(mix.frames).toBe(144000)
  let edges = 0
  for (let i = 48001; i < mix.frames; i++) if (mix.samples[2 * i - 2] <= 0 && mix.samples[2 * i] > 0) edges++
  expect(edges / 2).toBeGreaterThan(219)
  expect(edges / 2).toBeLessThan(222)
  await action(page, 'Add print track').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.keyboard.press('Control+y')
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await button(page, 'Save portable project').click()
  const projectSave = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const portable = readFileSync(await (await projectSave).path())
  expect(portable.includes(bytes)).toBe(false)
  const opened = await unpackProject(new Blob([new Uint8Array(portable)]))
  const clips = head(opened.project).song.tracks.flatMap((t) => t.clips)
  expect(clips[0].muted).toBe(true)
  expect(clips[1]).toMatchObject({
    webclap: { plugin: 'io.github.0o120.mixelry.vocal-tune', params: { 7: 9, 8: 1 }, ramp: { 1: 100 } },
  })
  workers.length = 0
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.locator('.clip').last().click()
  await open(page)
  await expect(panel(page)).toContainText('Load the matching device')
  expect(workers.includes(workerUrl)).toBe(false)
  await action(page, 'Load Vocal tune').click()
  await action(page, 'Use print settings').click()
  await expect(field(page, 'Root note')).toHaveValue('9')
  await expect(field(page, 'WebCLAP source')).toHaveValue(clips[0].id)
  await action(page, 'Unload plug-in').click()
  await expect(action(page, 'Load Vocal tune')).toBeVisible()
  expect(errors).toEqual([])
})
test('WebCLAP rejects native and incomplete modules, survives cancellation and retains the source', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const kind = (args[0] as { request?: { op?: string } })?.request?.op
      if (kind === 'scan' && sessionStorage.getItem('hold-wclap')) {
        sessionStorage.removeItem('hold-wclap')
        const el = document.documentElement
        el.dataset.hold = String(Number(el.dataset.hold ?? 0) + 1)
        const stop = this.terminate.bind(this)
        this.terminate = () => {
          el.dataset.stopped = String(Number(el.dataset.stopped ?? 0) + 1)
          stop()
        }
        return
      }
      Reflect.apply(post, this, args)
    }
  })
  await upload(page, 2)
  await open(page)
  const bad = Buffer.alloc(128, 2)
  await input(page).setInputFiles({ name: 'Native.vst3', mimeType: 'application/octet-stream', buffer: bad })
  await expect(panel(page).getByRole('alert')).toContainText('native host')
  await input(page).setInputFiles({ name: 'Bad.wclap', mimeType: 'application/octet-stream', buffer: bad })
  await action(page, 'Load in worker').click()
  await expect(panel(page).getByRole('alert')).toContainText('WebCLAP build')
  for (const n of [1, 2]) {
    await page.evaluate(() => sessionStorage.setItem('hold-wclap', '1'))
    await action(page, 'Load Vocal tune').click()
    await expect(page.locator('html')).toHaveAttribute('data-hold', String(n))
    if (n === 1) await page.keyboard.press('Escape')
    await expect(page.locator('html')).toHaveAttribute('data-stopped', String(n), { timeout: 14000 })
    await expect(panel(page)).toContainText(n === 1 ? 'Cancelled' : 'stopped responding')
  }
  await action(page, 'Load Vocal tune').click()
  await expect(action(page, 'Render preview')).toBeEnabled()
  await action(page, 'Close').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})
if (sampleDir) {
  for (const [name, device, kind] of [
    ['basics.wclap.tar.gz', '[Basics] Limiter', 'audio'],
    ['example-plugins.wclap.tar.gz', 'C++ Example Synth', 'notes'],
    ['example.wclap.wasm', 'Synth (AssemblyScript)', 'notes'],
  ]) {
    test('Independent WebCLAP device · ' + device, async ({ page }, info) => {
      const errors = watch(page)
      if (kind === 'audio') await upload(page)
      else {
        const song = songTemplate('Event check')
        const track = newTrack('instrument', 'Device input')
        const c = midiClip(song, 0, 'Calibration', 1)
        c.notes = [{ id: 'note', tick: 240, pitch: 69, velocity: 103, duration: 1440 }]
        track.clips = [c]
        song.tracks = [track]
        const blob = await packProject(newProject(song), new Map(), true)
        await page.goto('./')
        await expect(page.locator('.busy')).toHaveCount(0)
        await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
          name: 'Events.mixelry',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from(await blob.arrayBuffer()),
        })
        await expect(page.locator('.clip')).toHaveCount(1)
        await saved(page)
      }
      await open(page)
      await input(page).setInputFiles(join(sampleDir, name))
      await action(page, 'Load in worker').click()
      await field(page, 'WebCLAP device').selectOption({ label: device })
      await expect(action(page, 'Render preview')).toBeEnabled()
      await action(page, 'Render preview').click()
      await expect(panel(page).locator('.wc-result')).toContainText('Print ready')
      await page.screenshot({ path: info.outputPath('external.png') })
      const wav = page.waitForEvent('download')
      await action(page, 'Save WAV').click()
      const result = decodeDownload(await (await wav).path())
      if (kind === 'audio') {
        expect(result.frames).toBe(144000)
        await expect(panel(page)).toContainText('960 samples compensated')
        expect(result.samples[24578]).toBeCloseTo(
          Math.round(7200 * Math.sin((2 * Math.PI * 230 * 12289) / 48000)) / 32768,
          4,
        )
      } else {
        const first = result.samples.findIndex((x) => Math.abs(x) > 1e-4)
        expect(first / 2).toBeGreaterThanOrEqual(6000)
        expect(first / 2).toBeLessThan(6300)
        expect(result.frames).toBeGreaterThanOrEqual(96000)
      }
      await action(page, 'Add print track').click()
      await expect(page.locator('.clip')).toHaveCount(2)
      expect(errors).toEqual([])
    })
  }
}
