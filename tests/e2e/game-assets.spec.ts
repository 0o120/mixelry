import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { watch } from './support'
import { wave, decodeDownload } from './signals'
import { songTemplate, newProject, newTrack, audioClip } from '../../src/domain'
import { hashBlob } from '../../src/storage/hash'
import { pack } from '../../src/storage/archive'
import type { GameAsset } from '../../src/media/batch/game'
type Asset = GameAsset & {
  file: string
  frames: number
  channels: number
  rate: number
  sha256: string
  sourceRevision: string
}
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function bank(page: Page) {
  const s = songTemplate('Foley'),
    t = newTrack('audio', 'One channel')
  const files = new Map<string, Blob>()
  const root = newProject(s)
  for (let i = 0; i < 2; i++) {
    const b = new Blob([Uint8Array.from(wave(48000, 1, 450 + i))])
    const a = {
      id: await hashBlob(b),
      name: 'Take ' + i + '.wav',
      frames: 48000,
      rate: 48000,
      channels: 2,
      size: b.size,
      codec: 'WAV',
    }
    root.assets[a.id] = a
    files.set(a.id, b)
    t.clips.push(audioClip(a, i * 48000))
    s.markers.push({ id: 'region-' + i, frame: i * 48000, name: 'Impact', end: (i + 1) * 48000 })
  }
  s.tracks = [t]
  const archive = await pack(root, files, true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Foley.mixelry',
    buffer: Buffer.from(await archive.arrayBuffer()),
    mimeType: 'application/octet-stream',
  })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.keyboard.press('f')
  await expect(page.locator('.clip')).toHaveCount(2)
}
async function open(p: Page) {
  await btn(p, 'Export').click()
  await btn(p, 'Batch export').click()
}
async function output(p: Page, path: string, changes = false) {
  const wait = p.waitForEvent('download')
  await btn(p, changes ? 'Render updates' : 'Render batch').click()
  await (await wait).saveAs(path)
  await expect(p.getByRole('dialog', { name: 'Batch report' })).toBeVisible()
  const reader = new ZipReader(new BlobReader(new Blob([Uint8Array.from(readFileSync(path))])), {
    useWebWorkers: false,
  })
  const data = new Map<string, Buffer>()
  try {
    for (const entry of await reader.getEntries()) {
      if (!entry.directory)
        data.set(
          entry.filename,
          Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })),
        )
    }
  } finally {
    await reader.close()
  }
  const result = JSON.parse(data.get('Game assets.json')!.toString('utf8')) as {
    assets: Asset[]
    revision: string
    deltaFrom?: string
  }
  for (const [i, a] of result.assets.entries()) {
    const bytes = data.get(a.file)!
    expect(bytes).toBeTruthy()
    const out = path + '-' + i + '.wav'
    writeFileSync(out, bytes)
    const decoded = decodeDownload(out, a.channels)
    expect(decoded.frames).toBe(a.frames)
    expect(a.sourceRevision).toBe(result.revision)
    const at = bytes.indexOf('smpl')
    expect(at).toBeGreaterThan(0)
    expect(bytes.readUInt32LE(at + 36)).toBe(1)
    expect(bytes.readUInt32LE(at + 52)).toBe(a.loop!.start)
    expect(bytes.readUInt32LE(at + 56) + 1).toBe(a.loop!.end)
    expect(a.loop!.end - a.loop!.start).toBe(a.rate)
  }
  return result
}
test('stable game assets, distinct variants and platform loops survive content changes and independent ingestion', async ({
  page,
}, info) => {
  const errors = watch(page)
  await bank(page)
  await open(page)
  await btn(page, 'Clear matrix').click()
  const rows = page.locator('.batch-grid tbody tr')
  for (const n of [2, 3]) await rows.nth(n).getByRole('checkbox').first().check()
  await page.getByLabel('Game asset package').check()
  await page.getByLabel('Loop the selected range').check()
  await page.getByText('Filenames, handles and tails').click()
  await page.getByLabel('Name pattern').fill('{range}')
  await page.screenshot({ path: info.outputPath('game-matrix.png') })
  const report = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  await btn(page, 'Save to queue').click()
  await btn(page, 'Duplicate Delivery 1').click()
  await expect(page.getByRole('spinbutton', { name: 'Variant' })).toHaveValue('2')
  await page.getByRole('combobox', { name: 'Platform' }).selectOption('mobile')
  await btn(page, 'Save to queue').click()
  const a = info.outputPath('original.zip'),
    b = info.outputPath('updates.zip')
  const first = await output(page, a)
  expect(first.assets.map((a) => [a.variant, a.rate, a.channels])).toEqual([
    [1, 48000, 2],
    [1, 48000, 2],
    [2, 44100, 1],
    [2, 44100, 1],
  ])
  expect(first.assets[0].id).toBe(first.assets[2].id)
  expect(new Set(first.assets.map((a) => a.id)).size).toBe(2)
  expect(new Set(first.assets.map((a) => a.file)).size).toBe(4)
  await btn(page, 'Close').click()
  await page.locator('.clip-title').nth(1).click()
  await page.keyboard.press('Shift+m')
  await open(page)
  await page.getByLabel('Previous batch files').setInputFiles(a)
  await expect(page.getByText(/2 unchanged · 2 to render/)).toBeVisible()
  await page.getByLabel(/Render updates only/).check()
  const changed = await output(page, b, true)
  expect(changed.deltaFrom).toBe(first.revision)
  expect(changed.assets).toHaveLength(2)
  expect(changed.assets.every((f) => f.id === first.assets[1].id)).toBe(true)
  const result = execFileSync(process.execPath, ['scripts/game-assets.mjs', a, b], { encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l))
  expect(result.map((r) => [r.updated, r.total])).toEqual([
    [4, 4],
    [2, 4],
  ])
  expect(errors).toEqual([])
})
