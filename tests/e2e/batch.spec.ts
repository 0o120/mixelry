import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { decodeDownload, wave } from './signals'
import { watch } from './support'
import type { Receipt } from '../../src/media/delivery'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const check = (p: Page, name: string) => p.getByRole('checkbox', { name, exact: true })
async function begin(page: Page, count = 2) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(
    Array.from({ length: count }, (_, i) => ({
      name: 'Pulse ' + (i + 1) + '.wav',
      mimeType: 'audio/wav',
      buffer: wave(48000, 1, 27 + i),
    })),
  )
  await expect(page.locator('.clip')).toHaveCount(count)
  await expect(page.locator('.busy')).toHaveCount(0)
  return errors
}
async function open(page: Page) {
  await button(page, 'Export').click()
  await button(page, 'Batch export').click()
  await expect(page.getByRole('dialog', { name: 'Batch export' })).toBeVisible()
}
async function print(page: Page, info: TestInfo, name: string, updates = false) {
  const waiting = page.waitForEvent('download', { timeout: 40000 })
  await button(page, updates ? 'Render updates' : 'Render batch').click()
  const zip = await waiting
  const path = info.outputPath(name + '.zip')
  await zip.saveAs(path)
  await expect(page.getByRole('dialog', { name: 'Batch report' })).toBeVisible()
  const archive = new ZipReader(new BlobReader(new Blob([Uint8Array.from(readFileSync(path))])), {
    useWebWorkers: false,
  })
  const members = new Map<string, Uint8Array>()
  try {
    for (const entry of await archive.getEntries()) {
      expect(!entry.directory && !members.has(entry.filename)).toBeTruthy()
      if (!entry.directory)
        members.set(entry.filename, await entry.getData(new Uint8ArrayWriter(), { checkSignature: true }))
    }
  } finally {
    await archive.close()
  }
  const report = JSON.parse(new TextDecoder().decode(members.get('Render report.json')!)) as Receipt
  expect(report.mode).toBe('matrix')
  expect(members.size).toBe(report.files.length + 1)
  const decoded = report.files.map((f, i) => {
    const bytes = members.get(f.name)!
    expect(bytes.length).toBe(f.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256)
    const out = info.outputPath(name + '-' + i + '.' + f.matrix!.settings.format)
    writeFileSync(out, bytes)
    const data = decodeDownload(out, f.report.channels)
    expect(data.frames).toBe(f.report.frames)
    return data
  })
  return { report, path, decoded, members }
}
const verify = (p: Page, path: string) => p.getByLabel('Previous batch files').setInputFiles(path)
test('ZIP verification, measured master inputs, changed-only output and damaged file retry', async ({
  page,
}, info) => {
  const errors = await begin(page)
  await open(page)
  await page.getByLabel('Matrix name').fill('Client A')
  await page.getByRole('button', { name: /^Entire project/ }).click()
  await page.screenshot({ path: info.outputPath('matrix.png') })
  await button(page, 'Save to queue').click()
  await expect(page.getByText('Saved queue')).toBeVisible()
  const first = await print(page, info, 'prior')
  expect(first.report.files).toHaveLength(3)
  expect(first.decoded[0].frames).toBe(48000)
  let residual = 0
  const [full, a, b] = first.decoded.map((f) => f.samples)
  for (let i = 0; i < full.length; i++) residual = Math.max(residual, Math.abs(full[i] - a[i] - b[i]))
  expect(residual).toBeLessThan(2e-7)
  await button(page, 'Back to queue').click()
  await verify(page, first.path)
  await expect(page.getByText(/3 unchanged · 0 to render/)).toBeVisible()
  const loose = Array.from(first.members, ([name, bytes]) => ({
    name,
    mimeType: name.endsWith('.json') ? 'application/json' : 'audio/wav',
    buffer: Buffer.from(bytes),
  }))
  loose[0].buffer[loose[0].buffer.length - 1] ^= 1
  loose[1].buffer = loose[1].buffer.subarray(0, -8)
  await page.getByLabel('Previous batch files').setInputFiles(loose)
  await expect(page.getByText(/Content mismatch/)).toBeVisible()
  await expect(page.getByText(/Size mismatch/)).toBeVisible()
  await expect(page.getByText(/1 unchanged · 2 to render/)).toBeVisible()
  await button(page, 'Close').click()
  await page
    .getByRole('button', { name: /^Mute Pulse 1/ })
    .first()
    .click()
  await open(page)
  await verify(page, first.path)
  await expect(page.getByText(/1 unchanged · 2 to render/)).toBeVisible()
  await page.getByRole('checkbox', { name: /^Render updates only/ }).check()
  await page.screenshot({ path: info.outputPath('comparison.png') })
  const changed = await print(page, info, 'updates', true)
  expect(changed.report.deltaFrom).toBe(first.report.revision)
  expect(changed.report.files).toHaveLength(2)
  expect(changed.decoded[1].samples.every((x) => x === 0)).toBe(true)
  expect(changed.decoded[0].samples).toEqual(b)
  console.log({ residual, verified: 3, rerendered: changed.report.files.length })
  expect(errors).toEqual([])
})
test('saved matrix selection survives a portable backup, rename, mixed lossless queue and reload', async ({
  page,
}, info) => {
  const errors = await begin(page)
  await open(page)
  await button(page, 'Clear matrix').click()
  await page.locator('.batch-grid tbody tr').first().getByRole('checkbox').nth(1).check()
  await button(page, 'Save to queue').click()
  await button(page, 'New matrix').click()
  await page.getByLabel('Format', { exact: true }).selectOption('flac')
  await page.getByLabel('Sample rate', { exact: true }).selectOption('44100')
  await button(page, 'Save to queue').click()
  await button(page, 'Close').click()
  const name = page.getByLabel('Track name 1', { exact: true })
  await name.fill('Changed title')
  await name.press('Enter')
  await button(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const project = await wait
  const path = info.outputPath('batch.mixelry')
  await project.saveAs(path)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await open(page)
  await expect(check(page, 'Include Delivery 2')).toBeChecked()
  await button(page, 'Close').click()
  const other = new URL(page.url())
  other.port = String(Number(other.port) + 1)
  await page.goto(other.href)
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(path)
  await expect(page.locator('.clip')).toHaveCount(2)
  await open(page)
  await button(page, 'Edit Delivery 1').click()
  await expect(page.locator('.batch-grid tbody tr').first().getByRole('checkbox').nth(1)).toBeChecked()
  await expect(page.locator('.batch-grid thead')).toContainText('Changed title')
  await button(page, 'Back to queue').click()
  await button(page, 'Move Delivery 2 up').click()
  const result = await print(page, info, 'mix')
  expect(result.decoded.map((f) => [f.frames, f.metadata.codec_name])).toEqual([
    [44100, 'flac'],
    [48000, 'pcm_f32le'],
  ])
  await button(page, 'Back to queue').click()
  await verify(page, result.path)
  await expect(page.getByText(/2 unchanged · 0 to render/)).toBeVisible()
  expect(errors).toEqual([])
})
test('17 requested files out of 12 sections and five inputs survive a retry', async ({ page }, info) => {
  test.setTimeout(180000)
  const errors = await begin(page, 5)
  await button(page, 'Markers').click()
  for (let i = 1; i < 12; i++) {
    await page.locator('.position').click()
    const frame = page.getByRole('spinbutton', { name: 'Playhead frame', exact: true })
    await frame.fill(String(i * 4000))
    await frame.press('Tab')
    await button(page, 'Close').click()
    await button(page, 'Add marker').click()
  }
  await open(page)
  await button(page, 'Clear matrix').click()
  const rows = page.locator('.batch-grid tbody tr')
  await expect(rows).toHaveCount(14)
  for (let i = 0; i < 12; i++) {
    const boxes = rows.nth(i + 2).getByRole('checkbox')
    await boxes.nth((i % 5) + 1).check()
    if (i < 5) await boxes.nth(((i + 1) % 5) + 1).check()
  }
  await page.getByText('Filenames, handles and tails').click()
  await page.getByLabel('Name pattern').fill('{range}')
  await expect(page.getByRole('alert')).toContainText('Duplicate file')
  await button(page, 'Reset naming pattern').click()
  await button(page, 'Save to queue').click()
  await button(page, 'Render batch').click()
  await expect(page.locator('.busy')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/Batch cancelled/)).toBeVisible()
  const result = await print(page, info, 'batch17')
  expect(result.decoded).toHaveLength(17)
  for (const [i, f] of result.report.files.entries()) {
    const channel = Number(f.matrix!.source.match(/\d+/)?.[0])
    const bytes = wave(48000, 1, 26 + channel)
    const values = result.decoded[i].samples
    expect(f.report.frames).toBe(4000)
    expect(
      values.every((n, j) => Math.abs(n - bytes.readInt16LE(44 + 4 * f.start + 2 * j) / 32768) < 1e-7),
    ).toBe(true)
  }
  await button(page, 'Back to queue').click()
  await verify(page, result.path)
  await expect(page.getByText(/17 unchanged · 0 to render/)).toBeVisible()
  expect(errors).toEqual([])
})
