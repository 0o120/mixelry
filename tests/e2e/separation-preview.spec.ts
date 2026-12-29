import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { MODEL_URLS } from '../../src/separation/model'
import type { Project } from '../../src/model'
import { wave } from './signals'

// Optional model inputs stay out of Playwright's request and trace archives.
test.use({ trace: 'off', video: 'off' })
const weights = process.env.MX_SPLEETER_DIR
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Separate source' })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const clipCount = (page: Page, n: number) => expect(page.locator('.clip')).toHaveCount(n)
const review = (page: Page) => button(page, 'Preview & choose')
const insert = (page: Page) => button(page, 'Insert selected parts')
const input = wave(44100, 5.2, 51, 2)
async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Probe.wav', mimeType: 'audio/wav', buffer: input })
  await clipCount(page, 1)
  await saved(page)
  await button(page, 'Clip editor').click()
  for (const [name, value] of [
    ['Clip start', '3840'],
    ['Fade in', '71'],
    ['Clip gain', '-3.5'],
  ]) {
    const field = page.getByRole('spinbutton', { name, exact: true })
    await field.fill(value)
    await field.press('Enter')
  }
  await saved(page)
  await button(page, 'Separate source').click()
  await expect(review(page)).toBeEnabled()
}
async function download(page: Page) {
  await button(page, 'Save portable project').click()
  const transfer = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const bytes = readFileSync(await (await transfer).path())
  const manifest = bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))
  expect(manifest).not.toMatch(/\.onnx|huggingface\.co|xet-bridge/)
  const p = JSON.parse(manifest).project as Project
  return { song: p.revisions.find((r) => r.id === p.head)!.song, project: p }
}

test('preview never starts a download at open and an aborted request cannot insert tracks', async ({
  page,
}) => {
  let requests = 0
  await page.route(/^https:/, async (route) => {
    requests++
    await route.abort()
  })
  await page.addInitScript((url) => {
    const original = window.fetch
    window.fetch = (path, init) => {
      if (path !== url) return original(path, init)
      return new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener(
          'abort',
          () => {
            document.documentElement.dataset.cancelled = 'yes'
            reject(init!.signal!.reason)
          },
          { once: true },
        )
      })
    }
  }, MODEL_URLS.vocals)
  await open(page)
  await expect(dialog(page)).toContainText('75 MiB')
  await review(page).click()
  await expect(button(page, 'Cancel download')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('html')).toHaveAttribute('data-cancelled', 'yes')
  await expect(dialog(page)).toHaveCount(0)
  await clipCount(page, 1)
  expect(requests).toBe(0)
})

if (weights) {
  test('audition three aligned views, choose a vocal, insert without doubling and undo as one edit', async ({
    page,
  }, info) => {
    test.setTimeout(120000)
    const errors: string[] = []
    const calls: string[] = []
    let pickers = 0
    page.on('filechooser', () => pickers++)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
    await page.route(/^https:/, async (route) => {
      const r = route.request()
      const role =
        r.url() === MODEL_URLS.vocals
          ? 'vocals'
          : r.url() === MODEL_URLS.accompaniment
            ? 'accompaniment'
            : undefined
      if (
        !role ||
        r.method() !== 'GET' ||
        r.postDataBuffer() ||
        r.headers().referer ||
        r.headers().authorization ||
        r.headers().cookie
      ) {
        errors.push('Unexpected remote request')
        return route.abort()
      }
      calls.push(role)
      await route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' },
        path: resolve(weights, role + '.onnx'),
      })
    })
    await open(page)
    expect(calls).toEqual([])
    await review(page).click()
    await expect(page.getByLabel('Group name', { exact: true })).toBeVisible({ timeout: 65000 })
    expect(calls).toEqual(['vocals', 'accompaniment'])
    expect(pickers).toBe(0)
    await clipCount(page, 1)
    const voice = page.getByLabel('Insert vocals', { exact: true })
    const rest = page.getByLabel('Insert accompaniment', { exact: true })
    await expect(voice).toBeChecked()
    await expect(rest).not.toBeChecked()
    await voice.uncheck()
    await expect(insert(page)).toBeDisabled()
    await voice.check()
    const folder = page.getByLabel('Group name', { exact: true })
    await folder.fill('wrong/group')
    await expect(insert(page)).toBeDisabled()
    await folder.fill('Selected sound')
    await page.getByLabel('Mute original clip and play selected parts').check()
    await page.screenshot({ path: info.outputPath('ready.png') })
    if (info.project.name !== 'webkit') {
      const clock = page.getByRole('slider', { name: 'Preview position' })
      const position = async () => Number(await clock.inputValue())
      await expect(clock).toHaveAttribute('min', '3840')
      await clock.fill('16800')
      await button(page, 'Listen to vocals').click()
      await expect.poll(position).toBeGreaterThan(33000)
      for (const role of ['original', 'accompaniment', 'vocals']) {
        const prior = await position()
        await button(page, 'Listen to ' + role).click()
        await expect(button(page, 'Listen to ' + role)).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(position).toBeGreaterThan(prior + 1200)
        expect(await position()).toBeLessThan(prior + 43000)
      }
      await button(page, 'Pause preview').click()
      await expect(button(page, 'Play preview')).toBeEnabled()
      const prior = await position()
      await button(page, 'Play preview').click()
      await expect.poll(position).toBeGreaterThan(prior + 1200)
    }
    await insert(page).click()
    await expect(dialog(page)).toHaveCount(0)
    await clipCount(page, 2)
    await saved(page)
    await expect(button(page, 'Mute Vocals · Probe')).toHaveAttribute('aria-pressed', 'false')
    await button(page, 'Undo').click()
    await clipCount(page, 1)
    await button(page, 'Redo').click()
    await clipCount(page, 2)
    await saved(page)
    const { song, project } = await download(page)
    expect(Object.keys(project.assets)).toHaveLength(2)
    expect(project.revisions.filter((r) => r.label === 'Separate source')).toHaveLength(1)
    const [before, after] = song.tracks
    expect(after.folder).toBe('Selected sound')
    expect(after.muted).toBe(false)
    const old = before.clips[0],
      added = after.clips[0]
    expect(old.muted).toBe(true)
    expect(added.muted).toBe(false)
    if (old.kind !== 'audio' || added.kind !== 'audio') throw Error('Expected aligned audio.')
    for (const key of ['start', 'length', 'offset', 'speed', 'fadeIn', 'fadeOut', 'gainDb'] as const)
      expect(old[key]).toBe(added[key])
    expect(project.assets[added.assetId].metadata?.estimatedSource).toBe('Vocals')
    expect(project.assets[added.assetId].metadata?.sourceDigest).toBe(old.assetId)
    expect(project.assets[added.assetId].frames).toBe(input.readUInt32LE(40) / 4)
    expect(errors).toEqual([])
    expect(pickers).toBe(0)
    expect(calls).toEqual(['vocals', 'accompaniment'])
  })

  test('manual preview can be cancelled, retried, discarded and closed while listening without saving staged files', async ({
    page,
  }, info) => {
    test.setTimeout(140000)
    await page.route(/^https:/, (r) => r.abort())
    await open(page)
    const picker = page.waitForEvent('filechooser')
    await button(page, 'Choose model files').click()
    await (await picker).setFiles(['vocals', 'accompaniment'].map((role) => resolve(weights, role + '.onnx')))
    await expect(button(page, 'Choose model files')).toHaveText('Choose model files')
    await expect(button(page, 'Forget model files')).toHaveText('Forget model files')
    await review(page).click()
    await button(page, 'Cancel separation').click()
    await expect(review(page)).toBeEnabled()
    await clipCount(page, 1)
    await review(page).click()
    await expect(insert(page)).toBeVisible({ timeout: 65000 })
    await button(page, 'Discard preview').click()
    await expect(review(page)).toBeEnabled()
    await clipCount(page, 1)
    await review(page).click()
    await expect(insert(page)).toBeVisible({ timeout: 65000 })
    if (info.project.name !== 'webkit') {
      await button(page, 'Listen to accompaniment').click()
      await expect(button(page, 'Pause preview')).toBeEnabled()
    }
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await clipCount(page, 1)
    const { song, project } = await download(page)
    expect(song.tracks).toHaveLength(1)
    expect(Object.keys(project.assets)).toHaveLength(1)
    expect(project.revisions.some((r) => r.label === 'Separate source')).toBe(false)
  })
}
