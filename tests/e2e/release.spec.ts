import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import AxeBuilder from '@axe-core/playwright'
import { wave, decodeDownload } from './signals'
import { watch } from './support'
import { head } from '../../src/domain'
import { unpack } from '../../src/storage/archive'

const b = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page, name: string) => page.getByLabel(name, { exact: true })
async function type(page: Page, name: string, text: string) {
  const field = input(page, name)
  await field.fill(text)
  await field.press('Tab')
}
async function open(page: Page) {
  await b(page, 'Project menu').click()
  await b(page, 'Album mastering').click()
}
async function save(page: Page) {
  await b(page, 'Save portable project').click()
  const got = page.waitForEvent('download')
  await b(page, 'Download full history').click()
  return unpack(new Blob([Uint8Array.from(readFileSync(await (await got).path()))]))
}

async function render(page: Page, info: TestInfo, key: string) {
  const wait = page.waitForEvent('download')
  await b(page, 'Download release').click()
  const data = readFileSync(await (await wait).path())
  const reader = new ZipReader(new BlobReader(new Blob([Uint8Array.from(data)])), { useWebWorkers: false })
  try {
    const files: { name: string; bytes: Uint8Array; path: string }[] = []
    for (const e of await reader.getEntries()) {
      if (e.directory) continue
      const bytes = await e.getData(new Uint8ArrayWriter(), { checkSignature: true })
      const path = info.outputPath(key + '-' + files.length + '.' + e.filename.split('.').at(-1))
      writeFileSync(path, bytes)
      files.push({ name: e.filename, bytes, path })
    }
    return files
  } finally {
    await reader.close()
  }
}
test('five approved prints, gap, crossfade and reordering produce a continuous CUE master equal to concatenated WAV files', async ({
  page,
  browserName,
}, info) => {
  test.setTimeout(120000)
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await open(page)
  await type(page, 'Album title', 'Test programme')
  await type(page, 'Album artist', 'Example')
  for (let i = 0; i < 5; i++) {
    await input(page, 'Album source file').setInputFiles({
      name: 'Piece ' + (i + 1) + '.wav',
      buffer: wave(i === 2 ? 44100 : 48000, 1, 41 + i),
      mimeType: 'audio/wav',
    })
    if (!i && browserName !== 'webkit') {
      await b(page, 'Play candidate').click()
      await b(page, 'Stop preview').click()
    }
    await b(page, 'Add to release').click()
    await expect(page.locator('.release-list button')).toHaveCount(i + 1)
    if (i === 1) await type(page, 'Gap or overlap (ms)', '50')
    if (i === 2) await type(page, 'Gap or overlap (ms)', '-100')
  }
  await b(page, 'Move song up').click()
  await expect(page.locator('.release-list button').nth(3)).toContainText('Piece 5')
  if (browserName !== 'webkit') {
    await b(page, 'Check transition').click()
    await b(page, 'Stop preview').click()
  }
  await page.screenshot({ path: info.outputPath('release.png') })
  await b(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await open(page)
  await expect(page.locator('.release-list button')).toHaveCount(5)
  await b(page, 'Review delivery').click()
  await input(page, 'Release depth').selectOption('32')
  await b(page, 'Measure release').click()
  await expect(page.locator('.release-stats')).toContainText('LUFS')
  await page.screenshot({ path: info.outputPath('master.png') })
  const master = await render(page, info, 'master')
  expect(master.filter((f) => f.name.endsWith('.wav'))).toHaveLength(1)
  const cue = new TextDecoder().decode(master.find((f) => f.name.endsWith('.cue'))!.bytes)
  expect(cue.match(/INDEX 01/g)).toHaveLength(5)
  expect(cue).toContain('TITLE "Piece 5"')
  const pcm = decodeDownload(master.find((f) => f.name.endsWith('.wav'))!.path)
  expect(pcm.frames).toBe(237600)
  expect(pcm.samples.subarray(96000, 100800).every((v) => v === 0)).toBe(true)
  await input(page, 'Release output').selectOption('split')
  const separate = (await render(page, info, 'tracks')).filter((f) => f.name.endsWith('.wav'))
  expect(separate).toHaveLength(5)
  let cursor = 0,
    error = 0
  for (const out of separate) {
    const data = decodeDownload(out.path)
    for (const x of data.samples) error = Math.max(error, Math.abs(pcm.samples[cursor++] - x))
  }
  expect(cursor).toBe(pcm.samples.length)
  expect(error).toBe(0)
  console.log({ frames: pcm.frames, error })
  expect(errors).toEqual([])
})
test('review a new source revision without replacing the approved master until confirmed', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Signal.wav', mimeType: 'audio/wav', buffer: wave(48000, 1, 872) })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.busy')).toHaveCount(0)
  await open(page)
  await b(page, 'Prepare master').click()
  await b(page, 'Add to release').click()
  await expect(page.getByText(/Mix unchanged/)).toBeVisible()
  await b(page, 'Close').click()
  const old = head((await save(page)).project).song.release!.items[0]
  const fader = page.locator('.track-head input[type="range"]').first()
  if (await fader.count()) {
    await fader.hover()
    await page.mouse.wheel(0, 100)
  } else
    await page
      .getByRole('button', { name: /^Mute Signal/ })
      .first()
      .click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await open(page)
  await expect(page.getByText(/New mix available/)).toBeVisible()
  await b(page, 'Review new mix').click()
  await b(page, 'Keep existing release').click()
  await b(page, 'Close').click()
  const unchanged = head((await save(page)).project).song.release!.items[0]
  expect(unchanged).toEqual(old)
  await open(page)
  await b(page, 'Review new mix').click()
  await b(page, 'Approve update').click()
  await expect(page.getByText(/Mix unchanged/)).toBeVisible()
  await page.setViewportSize({ width: 390, height: 736 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  const result = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  expect(
    await page.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await b(page, 'Close').click()
  const set = await save(page)
  const item = head(set.project).song.release!.items[0]
  expect(item.assetId).not.toBe(old.assetId)
  expect(item.id).toBe(old.id)
  expect(set.blobs.has(old.assetId)).toBe(true)
  await b(page, 'Undo').click()
  expect(head((await save(page)).project).song.release!.items[0]).toEqual(old)
  expect(errors).toEqual([])
})

test('a portable copy reviews its own mix even when the original project is still in the browser', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  const idle = async () => await expect(page.locator('.busy')).toHaveCount(0)
  const saved = async () => await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const source = input(page, 'Choose audio or project files')
  await idle()
  await source.setInputFiles({ name: 'Copy signal.wav', mimeType: 'audio/wav', buffer: wave(48000, 1, 395) })
  await saved()
  await idle()
  await open(page)
  await b(page, 'Prepare master').click()
  await b(page, 'Add to release').click()
  await expect(page.getByText(/Mix unchanged/)).toBeVisible()
  await b(page, 'Close').click()
  await saved()
  await b(page, 'Save portable project').click()
  const pending = page.waitForEvent('download')
  await b(page, 'Download full history').click()
  const path = await (await pending).path()
  const buffer = readFileSync(path)
  const original = (await unpack(new Blob([Uint8Array.from(buffer)]))).project
  const approved = head(original).song.release!.items[0]
  await source.setInputFiles({ name: 'Local copy.mixelry', mimeType: 'application/octet-stream', buffer })
  await expect(page.locator('.toast')).toContainText('Portable project opened')
  await idle()
  await saved()
  await page
    .getByRole('button', { name: /^Mute Copy signal/ })
    .first()
    .click()
  await saved()
  await page.reload()
  await idle()
  await open(page)
  await expect(page.getByText(/New mix available/)).toBeVisible()
  await b(page, 'Review new mix').click()
  await b(page, 'Approve update').click()
  await expect(page.getByText(/Mix unchanged/)).toBeVisible()
  await b(page, 'Close').click()
  const { project, blobs } = await save(page)
  const changed = head(project).song.release!.items[0]
  expect(project.id).not.toBe(original.id)
  expect(changed.link!.project).toBe(project.id)
  expect(changed.assetId).not.toBe(approved.assetId)
  expect(blobs.has(approved.assetId)).toBeTruthy()
  await b(page, 'Undo').click()
  expect(head((await save(page)).project).song.release!.items[0].assetId).toBe(approved.assetId)
  expect(errors).toEqual([])
})

test('a restored library links the album to its restored source even in a fresh profile', async ({
  page,
  browser,
}) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page, 'Project name').fill('Mix source A')
  await input(page, 'Project name').press('Enter')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await input(page, 'Choose audio or project files').setInputFiles({
    name: 'Take.wav',
    mimeType: 'audio/wav',
    buffer: wave(48000, 1, 325),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await b(page, 'Project menu').click()
  await b(page, 'Save as copy').click()
  await expect(input(page, 'Project name')).toHaveValue('Mix source A copy')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await open(page)
  await input(page, 'Mix source').selectOption({ label: 'Project · Mix source A' })
  await b(page, 'Prepare master').click()
  await b(page, 'Add to release').click()
  await expect(page.getByText(/Check source ·/)).toBeVisible()
  await b(page, 'Close').click()
  const earlier = (await save(page)).project
  const approved = head(earlier).song.release!.items[0]
  expect(approved.link?.project).not.toBe(earlier.id)
  await b(page, 'Project menu').click()
  await b(page, 'Backups').click()
  const pending = page.waitForEvent('download')
  await b(page, 'Back up all projects').click()
  const buffer = readFileSync(await (await pending).path())
  const fresh = await browser.newContext()
  try {
    const copy = await fresh.newPage()
    const issues = watch(copy)
    await copy.goto(page.url())
    await expect(copy.locator('.busy')).toHaveCount(0)
    await input(copy, 'Choose audio or project files').setInputFiles({
      name: 'Set.mixelry-backup',
      mimeType: 'application/octet-stream',
      buffer,
    })
    await b(copy, 'Open Mix source A copy').click()
    await expect(input(copy, 'Project name')).toHaveValue('Mix source A copy')
    await expect(copy.locator('.busy')).toHaveCount(0)
    await open(copy)
    await b(copy, 'Check source mixes').click()
    await expect(copy.locator('.release-list')).toContainText('Current')
    await b(copy, 'Close').click()
    const album = (await save(copy)).project
    const link = head(album).song.release!.items[0]
    expect(album.id).not.toBe(earlier.id)
    expect(link.id).toBe(approved.id)
    expect(link.assetId).toBe(approved.assetId)
    expect(link.link!.revision).toBe(approved.link!.revision)
    expect(link.link!.project).not.toBe(approved.link!.project)
    await b(copy, 'Project menu').click()
    await b(copy, 'Open Mix source A').click()
    await expect(input(copy, 'Project name')).toHaveValue('Mix source A')
    await expect(copy.locator('.busy')).toHaveCount(0)
    const restored = (await save(copy)).project
    expect(link.link!.project).toBe(restored.id)
    expect(restored.head).toBe(link.link!.revision)
    expect(issues).toEqual([])
  } finally {
    await fresh.close()
  }
  expect(errors).toEqual([])
})
