import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { decodeDownload, wave } from './signals'
import { unpackProject } from '../../src/storage'
import { head } from '../../src/domain'
import { effectDigest } from '../../src/vst3/kit'

const runtime = process.env.MX_VST3_KIT
const plugin = process.env.MX_VST3_OPEN_UTILITY
const panel = (page: Page) => page.getByRole('dialog', { name: 'Windows VST3 lab' })
const action = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true })
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
async function open(page: Page) {
  await btn(page, 'Studio tools').click()
  const search = page.getByRole('searchbox', { name: 'Find a tool' })
  await search.fill('Windows VST3 lab')
  await search.press('Enter')
  await expect(panel(page)).toBeVisible()
}
async function audit(page: Page) {
  const audit = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  expect(
    audit.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
  ).toEqual([])
  for (const [width, height] of [
    [1366, 768],
    [850, 640],
    [375, 620],
  ]) {
    await page.setViewportSize({ width, height })
    const overflow = await panel(page).evaluate((el) =>
      [el, ...el.querySelectorAll('.dialog-content,.dialog-footer,.lab-shell')].map(
        (e) => e.scrollWidth - e.clientWidth,
      ),
    )
    expect(Math.max(...overflow)).toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 1366, height: 768 })
}
async function choose(page: Page, kit: string, effect: string) {
  await panel(page).getByLabel('Choose runtime file').setInputFiles(kit)
  await panel(page).getByLabel('Choose effect file').setInputFiles(effect)
}
test('The VST3 lab stays dormant, checks both files, and refuses a mismatched device without executing the guest', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await open(page)
  await expect(action(page, 'Start local lab')).toBeDisabled()
  await page.screenshot({ path: info.outputPath('start.png') })
  await audit(page)
  const bad = (name: string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(200) })
  await panel(page).getByLabel('Choose runtime file').setInputFiles(bad('invalid.mxvm'))
  await panel(page).getByLabel('Choose effect file').setInputFiles(bad('unverified.vst3'))
  await action(page, 'Start local lab').click()
  await expect(panel(page).getByRole('alert')).toContainText('Choose Open Utility')
  await action(page, 'Close').click()
  expect(errors).toEqual([])
})
if (runtime && plugin)
  test('Windows x64 Open Utility in an ordinary static tab · explicit activation, cancellation, repeat prints, preview and recovery', async ({
    page,
  }, info) => {
    test.setTimeout(430000)
    const errors = watch(page)
    await page.goto('./')
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false)
    await expect(page.locator('.busy')).toHaveCount(0)
    const sample = wave(48000, 2)
    await page
      .getByLabel('Choose audio or project files', { exact: true })
      .setInputFiles({ name: 'Polarity.wav', mimeType: 'audio/wav', buffer: sample })
    await expect(page.locator('.clip')).toHaveCount(1)
    await saved(page)
    await open(page)
    const workers: string[] = []
    page.on('worker', (w) => workers.push(w.url()))
    await choose(page, runtime, plugin)
    expect(workers).toHaveLength(0)
    await action(page, 'Start local lab').click()
    await action(page, 'Cancel startup').click()
    await expect(panel(page)).toContainText('Guest released')
    await expect(page.locator('.clip')).toHaveCount(1)
    await action(page, 'Start local lab').click()
    await expect(panel(page)).toContainText(/Starting|Checking/)
    await page.screenshot({ path: info.outputPath('launch.png') })
    await expect(
      panel(page).getByText('Ready', { exact: true }).or(panel(page).getByRole('alert')),
    ).toBeVisible({ timeout: 340000 })
    const failure = await panel(page)
      .getByRole('alert')
      .textContent({ timeout: 150 })
      .catch(() => null)
    expect(failure).toBeNull()
    const worker = workers.at(-1)
    await expect(action(page, 'Invert Left')).toHaveAttribute('aria-pressed', 'false')
    await expect(panel(page).getByRole('spinbutton', { name: 'Gain value' })).toHaveValue('0')
    await expect(panel(page).getByRole('spinbutton', { name: 'Width value' })).toHaveValue('100')
    await action(page, 'Invert Left').click()
    await action(page, 'Render preview').click()
    const result = panel(page).locator('.wc-result')
    await expect(result).toContainText('Print ready', { timeout: 25000 })
    await page.screenshot({ path: info.outputPath('warm.png') })
    await audit(page)
    await action(page, 'A · Source').click()
    await action(page, 'B · Print').click()
    await action(page, 'Difference').click()
    await expect(action(page, 'Difference')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'Stop VST3 preview').click()
    const download = page.waitForEvent('download')
    await action(page, 'Save WAV').click()
    const audio = decodeDownload(await (await download).path())
    expect(audio.frames).toBe(96000)
    let peak = 0
    for (let i = 20000; i < 96000; i++) {
      const l = sample.readInt16LE(44 + 4 * i) / 32768,
        r = sample.readInt16LE(44 + 4 * i + 2) / 32768
      peak = Math.max(peak, Math.abs(audio.samples[2 * i] + l), Math.abs(audio.samples[2 * i + 1] - r))
    }
    expect(peak).toBeLessThan(0.00001)
    await panel(page).getByLabel('Keep lab open after printing').check()
    await action(page, 'Add print track').click()
    await expect(page.locator('.clip')).toHaveCount(2)
    await expect(panel(page)).toContainText('ready for another clip')
    await action(page, 'Reset controls').click()
    await action(page, 'Render preview').click()
    await expect(result).toContainText('Print ready', { timeout: 15000 })
    const clean = page.waitForEvent('download')
    await action(page, 'Save WAV').click()
    const control = decodeDownload(await (await clean).path())
    expect(control.frames).toBe(96000)
    let residue = 0
    for (let i = 0; i < control.samples.length; i++)
      residue = Math.max(residue, Math.abs(control.samples[i] - sample.readInt16LE(44 + i * 2) / 32768))
    expect(residue).toBeLessThan(0.00001)
    await action(page, 'Stop lab').click()
    await expect(panel(page)).toContainText('Guest released')
    await action(page, 'Close').click()
    await page.keyboard.press('Control+z')
    await expect(page.locator('.clip')).toHaveCount(1)
    await page.keyboard.press('Control+y')
    await expect(page.locator('.clip')).toHaveCount(2)
    await saved(page)
    await btn(page, 'Save portable project').click()
    const save = page.waitForEvent('download')
    await btn(page, 'Download full history').click()
    const zip = readFileSync(await (await save).path())
    expect(zip.length).toBeLessThan(2 * 1024 * 1024)
    const project = await unpackProject(new Blob([new Uint8Array(zip)]))
    const clips = head(project.project).song.tracks.flatMap((t) => t.clips)
    expect(clips[0].muted).toBe(true)
    expect(clips[1]).toMatchObject({
      vstPrint: { digest: effectDigest, params: { 870520734: 1 }, source: clips[0].id },
    })
    workers.length = 0
    await page.reload()
    await expect(page.locator('.clip')).toHaveCount(2)
    await saved(page)
    expect(workers).not.toContain(worker)
    expect(errors).toEqual([])
    console.log({ peak, residue, portable: zip.length })
  })
