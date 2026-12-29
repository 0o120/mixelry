import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Project } from '../../src/model'
import { FOUR_BYTES, FOUR_DELIVERY, FOUR_URLS } from '../../src/separation/model'
import { wave } from './signals'

test.use({ trace: 'off', video: 'off' })
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Separate source' })
const save = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const four = (page: Page) => btn(page, 'Four parts · experimental')
const preview = (page: Page) => btn(page, 'Download & preview')
const select = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: 'Insert ' + name, exact: true })
const insert = (page: Page) => btn(page, 'Insert selected parts')

async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Source calibration.wav',
    mimeType: 'audio/wav',
    buffer: wave(44100, 13.3, 43, 2),
  })
  await save(page)
  await page.locator('.clip').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Separate source', exact: true }).click()
  await expect(btn(page, 'Two parts')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(page, 'Download & separate')).toBeVisible()
  await four(page).click()
  await expect(four(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog(page)).toContainText('150 MiB')
  await expect(dialog(page)).toContainText('Best-Practice')
  await expect(preview(page)).toBeVisible()
  await expect(btn(page, 'Download & separate')).toHaveCount(0)
}
async function fits(page: Page) {
  const size = await dialog(page).evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const content = el.querySelector('.dialog-content')!
    return {
      overflow: content.scrollWidth - content.clientWidth,
      inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
    }
  })
  expect(size.overflow).toBeLessThanOrEqual(1)
  expect(size.inside).toBe(true)
}
test('four parts is opt-in, rejects an incomplete local set and cancels a pending download', async ({
  page,
}, info) => {
  const remote: string[] = []
  await page.route(/^https:/, (r) => {
    remote.push(r.request().url())
    return r.abort()
  })
  await page.addInitScript((url) => {
    const fetch = window.fetch.bind(window)
    window.fetch = (path, init) => {
      if (path !== url) return fetch(path, init)
      return new Promise<Response>((_, reject) => {
        document.documentElement.dataset.sourceRequest = 'active'
        init!.signal!.addEventListener(
          'abort',
          () => {
            document.documentElement.dataset.sourceRequest = 'cancelled'
            reject(init!.signal!.reason)
          },
          { once: true },
        )
      })
    }
  }, FOUR_URLS.vocals)
  await open(page)
  await expect(page.locator('html')).not.toHaveAttribute('data-source-request', /.+/)
  const chooser = page.waitForEvent('filechooser')
  await btn(page, 'Choose model files').click()
  await (
    await chooser
  ).setFiles({ name: 'bad.onnx', mimeType: 'application/octet-stream', buffer: Buffer.from([1]) })
  await expect(dialog(page).getByRole('alert')).toContainText('four original FP32 files')
  await btn(page, 'Two parts').click()
  await expect(btn(page, 'Download & separate')).toBeEnabled()
  await four(page).click()
  await page.setViewportSize({ width: 390, height: 740 })
  await fits(page)
  await page.screenshot({ path: info.outputPath('four-start-mobile.png') })
  await preview(page).click()
  await expect(page.getByRole('progressbar', { name: 'Model download' })).toHaveAttribute(
    'max',
    String(FOUR_BYTES),
  )
  await expect(btn(page, 'Two parts')).toBeDisabled()
  await btn(page, 'Cancel download').click()
  await expect(page.locator('html')).toHaveAttribute('data-source-request', 'cancelled')
  await expect(preview(page)).toBeEnabled()
  expect(remote).toEqual([])
  await page.keyboard.press('Escape')
  await expect(page.locator('.clip')).toHaveCount(1)
})

// External model requests require an explicit developer opt-in. No project
// input, name or credentials are permitted in a model request.
if (process.env.MX_LIVE_FOUR === '1') {
  test('verified live four-model download, uninterrupted audition, selective insertion and tab reuse', async ({
    page,
  }, info) => {
    test.setTimeout(230000)
    const endpoints = Object.values(FOUR_URLS)
    const calls: string[] = [],
      errors: string[] = []
    let pickers = 0,
      downloads = 0
    page.on('filechooser', () => pickers++)
    page.on('download', () => downloads++)
    page.on('pageerror', (e) => errors.push(e.name))
    page.on('request', (r) => {
      if (!r.url().startsWith('https://')) return
      const graph = endpoints.indexOf(r.url())
      if (
        r.method() !== 'GET' ||
        r.postDataBuffer() ||
        r.headers().referer ||
        r.headers().authorization ||
        r.headers().cookie ||
        (graph < 0 && !r.url().startsWith(FOUR_DELIVERY))
      )
        errors.push('Unexpected model request')
      calls.push(graph >= 0 ? 'graph:' + graph : 'CDN')
    })
    await open(page)
    expect(calls).toEqual([])
    await preview(page).click()
    await expect(insert(page)).toBeVisible({ timeout: 135000 })
    expect(calls.filter((c) => c.startsWith('graph:'))).toEqual(['graph:0', 'graph:1', 'graph:2', 'graph:3'])
    const count = calls.length
    expect([pickers, downloads]).toEqual([0, 0])
    await expect(page.locator('.clip')).toHaveCount(1)
    await expect(select(page, 'vocals')).toBeChecked()
    for (const name of ['drums', 'bass', 'other instruments'])
      await expect(select(page, name)).not.toBeChecked()
    const slider = page.getByRole('slider', { name: 'Preview position' })
    const cursor = async () => Number(await slider.inputValue())
    await slider.fill('16800')
    await btn(page, 'Listen to vocals').click()
    await expect.poll(cursor).toBeGreaterThan(34000)
    const positions = [await cursor()]
    for (const name of ['drums', 'bass', 'other instruments', 'original', 'vocals', 'drums']) {
      const previous = await cursor()
      await btn(page, 'Listen to ' + name).click()
      await expect(btn(page, 'Listen to ' + name)).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(cursor).toBeGreaterThan(previous + 1700)
      positions.push(await cursor())
      expect(positions.at(-1)!).toBeLessThan(previous + 43000)
    }
    await btn(page, 'Pause preview').click()
    await select(page, 'vocals').uncheck()
    await select(page, 'drums').check()
    await select(page, 'bass').check()
    await page.getByLabel('Group name', { exact: true }).fill('Rhythm detail')
    for (const [width, height] of [
      [1366, 768],
      [935, 720],
      [390, 740],
    ]) {
      await page.setViewportSize({ width, height })
      await fits(page)
      await expect(insert(page)).toBeInViewport()
      await page.screenshot({ path: info.outputPath('four-review-' + width + '.png') })
    }
    await page.setViewportSize({ width: 1366, height: 768 })
    await insert(page).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator('.clip')).toHaveCount(3)
    await save(page)
    await btn(page, 'Undo').click()
    await expect(page.locator('.clip')).toHaveCount(1)
    await btn(page, 'Redo').click()
    await expect(page.locator('.clip')).toHaveCount(3)
    await save(page)
    await btn(page, 'Save portable project').click()
    const transfer = page.waitForEvent('download')
    await btn(page, 'Download full history').click()
    const data = readFileSync(await (await transfer).path())
    expect(data.length).toBeLessThan(FOUR_BYTES / 4)
    const manifest = data.toString('utf8', 48, 48 + data.readUInt32LE(12))
    expect(manifest).not.toMatch(/\.onnx|huggingface\.co|xet-bridge/)
    const project = JSON.parse(manifest).project as Project
    expect(Object.keys(project.assets)).toHaveLength(3)
    const current = project.revisions.find((r) => r.id === project.head)!
    expect(current.song.tracks.slice(1).map((t) => t.folder)).toEqual(['Rhythm detail', 'Rhythm detail'])
    expect(current.song.tracks.slice(1).every((t) => t.muted)).toBe(true)
    expect(current.song.tracks[0].clips[0].muted).toBeFalsy()
    const outputs = current.song.tracks.slice(1).map((track) => {
      const clip = track.clips[0]
      if (clip.kind !== 'audio') throw Error('Expected audio output')
      expect(clip.start).toBe(current.song.tracks[0].clips[0].start)
      expect(clip.length).toBe(current.song.tracks[0].clips[0].length)
      return project.assets[clip.assetId]
    })
    expect(outputs.map((a) => a.metadata?.estimatedSource)).toEqual(['Drums', 'Bass'])
    await page.keyboard.press('Escape')
    await page.locator('.clip').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Separate source', exact: true }).click()
    await expect(dialog(page)).toContainText('Ready in this tab')
    await btn(page, 'Preview & choose').click()
    await expect(btn(page, 'Cancel separation')).toBeVisible()
    await btn(page, 'Cancel separation').click()
    await expect(btn(page, 'Forget models')).toBeEnabled()
    await btn(page, 'Preview & choose').click()
    await expect(insert(page)).toBeVisible({ timeout: 90000 })
    for (const name of ['vocals', 'drums', 'bass', 'other instruments']) await select(page, name).check()
    await page.getByLabel('Group name', { exact: true }).fill('Complete sources')
    await insert(page).click()
    await expect(page.locator('.clip')).toHaveCount(7)
    await save(page)
    await btn(page, 'Save portable project').click()
    const second = page.waitForEvent('download')
    await btn(page, 'Download full history').click()
    const bytes = readFileSync(await (await second).path())
    const headerEnd = 48 + bytes.readUInt32LE(12)
    const full = JSON.parse(bytes.toString('utf8', 48, headerEnd)).project as Project
    const records = new Map<string, Buffer>()
    let at = headerEnd
    for (const key of Object.keys(full.assets).sort()) {
      const size = full.assets[key].size
      records.set(key, bytes.subarray(at, at + size))
      at += size
    }
    expect(at).toBe(bytes.length)
    const active = full.revisions.find((r) => r.id === full.head)!.song
    const parts = active.tracks
      .filter((t) => t.folder === 'Complete sources')
      .map((t) => {
        const clip = t.clips[0]
        if (clip.kind !== 'audio') throw Error('Expected an audio clip')
        return records.get(clip.assetId)!
      })
    expect(parts).toHaveLength(4)
    const source = wave(44100, 13.3, 43, 2)
    let recombinationPeak = 0
    for (let i = 44; i < source.length; i += 2) {
      let value = source.readInt16LE(i) / 32768
      for (const part of parts) value -= part.readFloatLE(56 + (i - 44) * 2)
      recombinationPeak = Math.max(recombinationPeak, Math.abs(value))
    }
    expect(recombinationPeak).toBeLessThan(2e-7)
    await page.keyboard.press('Escape')
    await btn(page, 'Undo').click()
    await expect(page.locator('.clip')).toHaveCount(3)
    await save(page)
    await page.locator('.clip').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Separate source', exact: true }).click()
    await btn(page, 'Forget models').click()
    await expect(preview(page)).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(page.locator('.clip')).toHaveCount(3)
    await page.reload()
    await expect(page.locator('.clip')).toHaveCount(3)
    expect(calls).toHaveLength(count)
    expect(pickers).toBe(0)
    expect(await page.evaluate(() => caches.keys())).toEqual([])
    expect(errors).toEqual([])
    console.log(
      'Four-way check',
      JSON.stringify({
        calls,
        positions,
        selected: outputs.map((x) => x.metadata?.estimatedSource),
        archiveBytes: data.length,
        recombinationPeak,
      }),
    )
  })
}
