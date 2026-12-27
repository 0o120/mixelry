import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { wave, decodeDownload } from './signals'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Local audio library' })
const report = (page: Page) => panel(page).getByRole('status')
const wav = (name: string, buffer: Buffer) => ({ name, mimeType: 'audio/wav', buffer })
const indexInput = (page: Page) => page.locator('input[aria-label="Index audio files"]')
async function edit(page: Page, name: string, value: string) {
  const input = field(page, name)
  await input.fill(value)
  await input.press('Enter')
  await expect(input).toHaveValue(value)
}
async function start(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Folder index').click()
}
async function inspect(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('mixelry.library.index.v1')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const req = db.transaction('sounds', 'readonly').objectStore('sounds').getAll()
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      let peakBytes = 0,
        metadata = 0,
        invalid = 0,
        absolute = 0
      for (const record of rows) {
        const row = record as Record<string, unknown>
        const peaks = row.peaks
        if (!(peaks instanceof Int16Array) || peaks.length !== 768 || !peaks.some((x) => x !== 0)) invalid++
        else peakBytes += peaks.byteLength
        if (Object.keys(row).sort().join() !== 'asset,entry,peaks') invalid++
        const serialized = JSON.stringify({ entry: row.entry, asset: row.asset })
        if (serialized.includes('UnstoredFolder') || serialized.includes('\\') || serialized.includes('/'))
          absolute++
        if (!/^[a-f0-9]{64}$/.test((row.asset as { id: string }).id)) invalid++
        metadata += new TextEncoder().encode(serialized).length
      }
      return { count: rows.length, peakBytes, metadata, invalid, absolute }
    } finally {
      db.close()
    }
  })
}

test('permission-scoped folder index, disconnect, duplicate relink, local labels, tempo and key print, then index-only cleanup', async ({
  page,
}, info) => {
  const errors = watch(page)
  await start(page)
  const sampleRate = 44100
  const file = wave(sampleRate, 4)
  for (let i = 0; i < 4 * sampleRate; i++) {
    const v = Math.round(6000 * Math.sin((i * 2 * Math.PI * 493.8833) / sampleRate))
    file.writeInt16LE(v, 44 + i * 4)
    file.writeInt16LE(-v, 46 + i * 4)
  }
  const folder = info.outputPath('UnstoredFolder')
  mkdirSync(folder, { recursive: true })
  const original = join(folder, 'Calibración.wav')
  writeFileSync(original, file)
  writeFileSync(join(folder, 'Text.txt'), 'Unsupported format')
  await field(page, 'New collection').fill('Test signals')
  const folderSupported = await button(page, 'Index folder').count()
  if (folderSupported) {
    const chosen = page.waitForEvent('filechooser')
    await button(page, 'Index folder').click()
    await (await chosen).setFiles(folder)
  } else {
    await indexInput(page).setInputFiles([
      wav('Calibración.wav', file),
      { name: 'Text.txt', mimeType: 'text/plain', buffer: Buffer.from('Skipped') },
    ])
  }
  await expect(report(page)).toContainText('Indexed 1')
  await expect(report(page)).toContainText('1 skipped')
  await expect(page.locator('.asset')).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(0)
  await expect(field(page, 'Audio collection')).toHaveValue('Test signals')
  await expect(page.getByRole('img', { name: /Indexed waveform/ })).toBeVisible()
  await button(page, 'Favorite audio').click()
  await expect(button(page, 'Favorite audio')).toHaveAttribute('aria-pressed', 'true')
  await field(page, 'Audio rating').selectOption('5')
  await button(page, 'Tag Reference').click()
  await expect(field(page, 'Audio tags')).toHaveValue('Reference')
  await button(page, 'Tag Reference').click()
  await expect(field(page, 'Audio tags')).toHaveValue('')
  await edit(page, 'Audio tags', 'alignment, calibration')
  await edit(page, 'License or rights', 'Synthetic local measurement')
  await edit(page, 'Source BPM', '90')
  await field(page, 'Root key').selectOption('11')
  await expect(field(page, 'Root key')).toHaveValue('11')
  const proof = await inspect(page)
  expect(proof.count).toBe(1)
  expect(proof.invalid).toBe(0)
  expect(proof.absolute).toBe(0)
  await button(page, 'Disconnect files').click()
  await expect(button(page, 'Insert original')).toBeDisabled()
  await expect(panel(page)).toContainText('Reconnect to use')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Folder index').click()
  await expect(button(page, 'Insert original')).toBeDisabled()
  await expect(field(page, 'Audio tags')).toHaveValue('alignment, calibration')
  await expect(field(page, 'Audio rating')).toHaveValue('5')
  await expect(field(page, 'License or rights')).toHaveValue('Synthetic local measurement')
  await useInput(page, 'Renamed.wav', file)
  await expect(report(page)).toContainText('Indexed 0 · 1 connected · 1 duplicate')
  await expect(field(page, 'Audio tags')).toHaveValue('alignment, calibration')
  await field(page, 'Search audio and tags').fill('calibracion alignment')
  await expect(page.locator('.sound-list .between')).toHaveCount(1)
  await field(page, 'Match BPM').check()
  await field(page, 'Match key').check()
  await expect(panel(page)).toContainText('+1 st')
  await expect(panel(page)).toContainText('00:03.000')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-library-index.png' })
  await accessibleMedia(page, info)
  await button(page, 'Insert matched').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 144000 frames/)
  await expect(page.locator('.asset')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const result = await print(page, info)
  expect(result.frames).toBe(144000)
  const crossings: number[] = []
  for (let i = 12000; i < 132000; i++) {
    const curr = result.samples[2 * i],
      prior = result.samples[2 * i - 2]
    if (curr !== -result.samples[2 * i + 1]) throw new Error('Stereo null lost in matched result.')
    if (prior < 0 && curr >= 0) crossings.push(i - curr / (curr - prior))
  }
  const observed = (48000 * (crossings.length - 1)) / (crossings.at(-1)! - crossings[0])
  expect(Math.abs(observed - 523.251)).toBeLessThan(0.6)
  await button(page, 'Open local audio library').click()
  await expect(field(page, 'Source BPM')).toHaveValue('120')
  await expect(field(page, 'Root key')).toHaveValue('0')
  await expect(field(page, 'License or rights')).toHaveValue('Synthetic local measurement')
  await expect(field(page, 'Audio tags')).toHaveValue('alignment, calibration')
  await button(page, 'Folder index').click()
  await button(page, 'Clear folder index').click()
  await button(page, 'Keep index').click()
  await expect(page.locator('.sound-list .between')).toHaveCount(1)
  await button(page, 'Clear folder index').click()
  await button(page, 'Confirm clear index').click()
  await expect(report(page)).toContainText('Folder index cleared')
  expect((await inspect(page)).count).toBe(0)
  expect(readFileSync(original).equals(file)).toBe(true)
  await button(page, 'Close').click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.asset')).toHaveCount(1)
  expect(errors).toEqual([])
})

async function print(page: Page, info: TestInfo) {
  await button(page, 'Export').click()
  await field(page, 'Bit depth').selectOption('32')
  const down = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const path = info.outputPath('matched.wav')
  await (await down).saveAs(path)
  await button(page, 'Done').click()
  return decodeDownload(path)
}
async function useInput(page: Page, name: string, data: Buffer) {
  await indexInput(page).setInputFiles(wav(name, data))
}

test('bulk indexing is cancellable, deduplicated, bounded on screen, searchable and independent of project storage', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  let workers = 0
  page.on('worker', (worker) => {
    if (worker.url().includes('scan.worker')) workers++
  })
  await start(page)
  const count = info.project.name === 'chrome' ? Number(process.env.MX_LIBRARY_FILES || 1024) : 160
  const client = browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined
  const memory = async () => {
    if (!client) return
    await client.send('HeapProfiler.collectGarbage')
    const info = await client.send('Runtime.getHeapUsage')
    return { heap: info.usedSize, buffers: info.backingStorageSize }
  }
  const baseline = await memory()
  const files = Array.from({ length: count }, (_, i) =>
    wav('Probe ' + i + '.wav', wave(48000, 0.04, 347211 + i, 1)),
  )
  // Tiny 160-file scans can finish before a pointer click settles. Use
  // a separate realistic batch for the cancellation and rollback proof.
  const interrupted = Array.from({ length: 1024 }, (_, i) => {
    const buffer = Buffer.from(files[0].buffer)
    buffer.writeInt16LE(i, 120)
    return wav('Cancel ' + i + '.wav', buffer)
  })
  await indexInput(page).setInputFiles(interrupted, { timeout: 30000 })
  await button(page, 'Cancel collection').click()
  await expect(report(page)).toContainText('Cancelled')
  expect((await inspect(page)).count).toBe(0)
  const accepted = files.concat(files.slice(0, 9).map(({ buffer }, i) => wav('Copy ' + i + '.wav', buffer)))
  const at = performance.now()
  await indexInput(page).setInputFiles(accepted, { timeout: 30000 })
  await expect(report(page)).toContainText('Indexed ' + count + ' · ' + count + ' connected · 9 duplicates', {
    timeout: 45000,
  })
  const elapsed = performance.now() - at
  const resident = await memory()
  const persisted = await inspect(page)
  expect(persisted.count).toBe(count)
  expect(persisted.peakBytes).toBe(count * 2 * 768)
  expect(persisted.invalid).toBe(0)
  expect(persisted.absolute).toBe(0)
  await expect(page.locator('.sound-list .between')).toHaveCount(48)
  await expect(page.locator('.asset')).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(0)
  const summary = await report(page).textContent()
  await button(page, 'Disconnect files').click()
  await expect(button(page, 'Insert original')).toBeDisabled()
  await indexInput(page).setInputFiles(accepted, { timeout: 30000 })
  await expect(report(page)).toContainText(
    'Indexed 0 · ' + count + ' connected · ' + accepted.length + ' duplicates',
    { timeout: 45000 },
  )
  const reconnect = await report(page).textContent()
  await button(page, 'Next files').click()
  await expect(page.locator('.sound-list .between').first()).toContainText('Probe 48.wav')
  await button(page, 'Previous files').click()
  await page.locator('[data-result="0"]').press('PageDown')
  await expect(page.locator('[data-result="48"]')).toBeFocused()
  await page.locator('[data-result="48"]').press('Home')
  await expect(page.locator('[data-result="0"]')).toBeFocused()
  const before = performance.now()
  await field(page, 'Search audio and tags').fill('probe ' + (count - 1) + '.wav')
  await expect(page.locator('.sound-list .between')).toHaveCount(1)
  const searchMs = Math.round(performance.now() - before)
  await expect(page.locator('.library-details')).toContainText('Probe ' + (count - 1) + '.wav')
  await button(page, 'Favorite audio').click()
  await expect(button(page, 'Favorite audio')).toHaveAttribute('aria-pressed', 'true')
  await field(page, 'Search audio and tags').fill('')
  await button(page, 'Favorites only').click()
  await expect(page.locator('.sound-list .between')).toHaveCount(1)
  await button(page, 'Insert original').click()
  await expect(page.locator('.asset')).toHaveCount(1)
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(0)
  const metrics = {
    browser: info.project.name,
    baseline,
    resident,
    reconnect,
    files: count,
    bytes: files.reduce((s, f) => s + f.buffer.byteLength, 0),
    elapsedMs: Math.round(elapsed),
    searchMs,
    workers,
    persisted,
    summary,
  }
  await client?.detach()
  writeFileSync('artifacts/media-library-' + info.project.name + '.json', JSON.stringify(metrics, null, 2))
  console.log(JSON.stringify(metrics))
  expect(errors).toEqual([])
})

test('denied index persistence stays usable for the current tab and never imports without a command', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, version) {
      if (name === 'mixelry.library.index.v1') throw new DOMException('Blocked in test', 'NotAllowedError')
      return version === undefined ? open.call(this, name) : open.call(this, name, version)
    }
  })
  await start(page)
  await expect(panel(page)).toContainText('lasts only until this tab reloads')
  const file = wave(48000, 6, 3, 1)
  file.fill(0, 44)
  for (let i = 0; i < 12; i++) file.writeInt16LE(i % 4 ? 12000 : 20500, 44 + 2 * (320 + 24000 * i))
  await useInput(page, 'Timing.wav', file)
  await expect(report(page)).toContainText('Indexed 1')
  await button(page, 'Detect metadata').click()
  await expect(field(page, 'Source BPM')).toHaveValue('120')
  await button(page, 'Close').click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await expect(page.locator('.asset')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Folder index').click()
  await expect(field(page, 'Source BPM')).toHaveValue('120')
  await button(page, 'Close').click()
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Folder index').click()
  await expect(button(page, 'Insert original')).toHaveCount(0)
  await expect(page.locator('.asset')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a generated kit can leave the collection while placed hits and history files remain recoverable', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Open local audio library').click()
  await button(page, 'Generate local kit').click()
  await expect(report(page)).toContainText('Added 16', { timeout: 45000 })
  await expect(panel(page).locator('.sound-list>.between')).toHaveCount(16)
  await expect(field(page, 'License or rights')).toHaveValue(/Original mixelry percussion/)
  await button(page, 'Insert original').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Open local audio library').click()
  await button(page, 'Remove kit from collection').click()
  await expect(panel(page).locator('.sound-list>.between')).toHaveCount(1)
  await expect(field(page, 'License or rights')).toHaveValue(/Original mixelry percussion/)
  await button(page, 'Show history files').click()
  await expect(panel(page).locator('.sound-list>.between')).toHaveCount(16)
  await button(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Open local audio library').click()
  await expect(panel(page).locator('.sound-list>.between')).toHaveCount(1)
  await button(page, 'Close').click()
  await button(page, 'Undo').click()
  await button(page, 'Open local audio library').click()
  await expect(panel(page).locator('.sound-list>.between')).toHaveCount(16)
  expect(errors).toEqual([])
})

if (process.env.MX_LIBRARY_LONG === '1')
  test('folder throughput with mixed-rate four-second stereo sources', async ({
    page,
    browserName,
  }, info) => {
    test.skip(
      browserName !== 'chromium',
      'Heap and backing-store measurements require the Chromium protocol.',
    )
    test.setTimeout(180000)
    const errors = watch(page)
    const { mkdtempSync, unlinkSync, rmdirSync } = await import('node:fs')
    const folder = mkdtempSync(info.outputPath('UnstoredFolder-'))
    const owned: string[] = []
    try {
      const templates = [44100, 48000, 88200, 96000].map((rate) => wave(rate, 4, 12424, 2))
      let bytes = 0
      const files = 256
      for (let i = 0; i < files; i++) {
        const path = join(folder, 'Native ' + i + '.wav')
        const contents = templates[i % templates.length]
        contents.writeInt16LE(i + 1, 44)
        writeFileSync(path, contents, { flag: 'wx' })
        bytes += contents.byteLength
        owned.push(path)
      }
      await start(page)
      const client = await page.context().newCDPSession(page)
      const footprint = async () => {
        await client.send('HeapProfiler.collectGarbage')
        const result = await client.send('Runtime.getHeapUsage')
        return { heap: result.usedSize, buffers: result.backingStorageSize }
      }
      const baseline = await footprint()
      const at = performance.now()
      await field(page, 'Index folder files').setInputFiles(folder, { timeout: 60000 })
      await expect(report(page)).toContainText(
        'Indexed ' + files + ' · ' + files + ' connected · 0 duplicates',
        { timeout: 60000 },
      )
      const elapsedMs = Math.round(performance.now() - at)
      const connected = await footprint()
      const summary = await report(page).textContent()
      const persisted = await inspect(page)
      expect(persisted.count).toBe(files)
      expect(persisted.invalid + persisted.absolute).toBe(0)
      expect(connected.buffers - baseline.buffers).toBeLessThan(bytes * 0.025)
      await expect(page.locator('.asset')).toHaveCount(0)
      await expect(page.locator('.clip')).toHaveCount(0)
      await button(page, 'Clear folder index').click()
      await button(page, 'Confirm clear index').click()
      await expect(report(page)).toContainText('Folder index cleared')
      const cleared = await footprint()
      await button(page, 'Close').click()
      await expect(panel(page)).toHaveCount(0)
      const closed = await footprint()
      await client.detach()
      const metrics = {
        browser: info.project.name,
        files,
        bytes,
        elapsedMs,
        baseline,
        connected,
        cleared,
        closed,
        persisted,
        summary,
      }
      writeFileSync(
        'artifacts/media-library-large-' + info.project.name + '.json',
        JSON.stringify(metrics, null, 2),
      )
      console.log(JSON.stringify(metrics))
      expect(errors).toEqual([])
    } finally {
      await page.close()
      for (const path of owned) unlinkSync(path)
      rmdirSync(folder)
    }
  })
