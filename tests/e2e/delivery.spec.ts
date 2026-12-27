import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js'
import { decodeDownload, signalFile } from './signals'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'
import { waveHeader, inspectPcm } from '../../src/media/pcm'

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}
function choose(page: Page, name: string, value: string) {
  return page.getByRole('combobox', { name, exact: true }).selectOption(value)
}
async function number(page: Page, name: string, value: number) {
  const field = page.getByRole('spinbutton', { name, exact: true })
  await field.fill(String(value))
  await field.press('Tab')
  await expect(field).toHaveValue(String(value))
}
async function start(page: Page, both = false) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const files = both ? ['Drift check.wav', 'Pulse stereo.flac'] : ['Pulse stereo.flac']
  await page.locator('input[type=file]').setInputFiles(files.map(signalFile))
  await expect(page.locator('.clip')).toHaveCount(files.length)
  return errors
}
async function save(page: Page, action: string, output: string) {
  const waiting = page.waitForEvent('download')
  await button(page, action).click()
  const file = await waiting
  await file.saveAs(output)
  await expect(page.getByRole('dialog', { name: 'Render report' })).toBeVisible()
  return file.suggestedFilename()
}
async function zipFiles(path: string, info: TestInfo) {
  const archive = new ZipReader(new BlobReader(new Blob([Uint8Array.from(readFileSync(path))])), {
    useWebWorkers: false,
  })
  const names: string[] = []
  const results: string[] = []
  try {
    for (const entry of await archive.getEntries()) {
      if (entry.directory) continue
      expect(entry.filename).not.toMatch(/[\\/]/)
      const file = info.outputPath('entry-' + results.length + '.' + entry.filename.split('.').at(-1))
      const data = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
      writeFileSync(file, data)
      names.push(entry.filename)
      results.push(file)
    }
  } finally {
    await archive.close()
  }
  return { names, results }
}

test('export exact BWF selection, independent FLAC and gapless MP3, report and repeat', async ({
  page,
}, info) => {
  const errors = await start(page)
  await button(page, 'Export').click()
  await expect(page.getByRole('dialog', { name: 'Export audio' })).toBeVisible()
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-panel.png' })
  await choose(page, 'Range', 'selection')
  await number(page, 'Start frame', 9999)
  await number(page, 'End frame', 71234)
  await expect(page.getByLabel('Include effect tails')).not.toBeChecked()
  await page.getByLabel('BWF time reference').check()
  await page.getByLabel('File name').fill('Native take')
  await page.getByText('Processing, metadata and presets').click()
  await page.getByLabel('Artist', { exact: true }).fill('mixelry')
  await page.getByLabel('Title', { exact: true }).fill('Signal')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-settings.png' })
  await accessibleMedia(page, info)
  const wave = info.outputPath('region.wav')
  expect(await save(page, 'Render mix', wave)).toBe('Native take.wav')
  const output = decodeDownload(wave)
  expect(output.frames).toBe(61235)
  expect(output.metadata.codec_name).toBe('pcm_s24le')
  const source = decodeDownload(signalFile('Pulse stereo.flac'))
  expect(Buffer.from(output.samples.buffer, output.samples.byteOffset, output.samples.byteLength)).toEqual(
    Buffer.from(source.samples.buffer, source.samples.byteOffset + 9999 * 8, 61235 * 8),
  )
  const tags = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', wave], {
      encoding: 'utf8',
    }),
  ).format.tags
  expect(tags.time_reference).toBe('9999')
  expect(tags.artist).toBe('mixelry')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-report.png' })
  await accessibleMedia(page, info)
  const reportPath = info.outputPath('report.json')
  await save(page, 'Download report', reportPath)
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  expect(report.files[0].report.frames).toBe(61235)
  expect(report.files[0].report.lufs).toBeLessThan(0)
  await button(page, 'Change settings').click()
  await choose(page, 'Format', 'flac')
  const flac = info.outputPath('region.flac')
  expect(await save(page, 'Render mix', flac)).toBe('Native take.flac')
  const lossless = decodeDownload(flac)
  expect(lossless.frames).toBe(61235)
  expect(lossless.metadata.codec_name).toBe('flac')
  expect(lossless.metadata.bits_per_raw_sample).toBe('24')
  expect(
    Buffer.from(lossless.samples.buffer, lossless.samples.byteOffset, lossless.samples.byteLength),
  ).toEqual(Buffer.from(output.samples.buffer, output.samples.byteOffset, output.samples.byteLength))
  await button(page, 'Change settings').click()
  await choose(page, 'Format', 'mp3')
  await choose(page, 'Bitrate', '320')
  const mp3 = info.outputPath('region.mp3')
  await save(page, 'Render mix', mp3)
  const lossy = decodeDownload(mp3)
  expect(lossy.frames).toBe(61235)
  expect(lossy.metadata.codec_name).toBe('mp3')
  expect(lossy.metadata.channels).toBe(2)
  for (let c = 0; c < 2; c++) {
    let a = 0,
      b = 0,
      cross = 0
    for (let i = c; i < lossy.samples.length; i += 2) {
      const x = output.samples[i],
        y = lossy.samples[i]
      a += x * x
      b += y * y
      cross += x * y
    }
    expect(cross / Math.sqrt(a * b)).toBeGreaterThan(0.9)
  }
  await button(page, 'Done').click()
  await button(page, 'Export').click()
  await expect(page.getByRole('dialog', { name: 'Export audio' })).toBeVisible()
  await button(page, 'Close').click()
  expect(errors).toEqual([])
})

test('processed stereo stems include a shared return once, preserve tails and null at unity', async ({
  page,
}, info) => {
  const errors = await start(page, true)
  await button(page, 'Toggle inspector').click()
  await button(page, 'Send to shared delay').click()
  await button(page, 'Export').click()
  await choose(page, 'Bit depth', '32')
  const full = info.outputPath('full.wav')
  await save(page, 'Render mix', full)
  const reference = decodeDownload(full)
  expect(reference.frames).toBeGreaterThan(4 * 48000)
  await expect(page.getByRole('alert')).toContainText(/preserves headroom|True peak/)
  await button(page, 'Change settings').click()
  await choose(page, 'Deliver', 'buses')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-stems.png' })
  const path = info.outputPath('stems.zip')
  expect(await save(page, 'Render stems', path)).toMatch(/stems\.zip$/)
  const { names, results } = await zipFiles(path, info)
  expect(names).toHaveLength(4)
  expect(names.filter((name) => name.includes('Delay'))).toHaveLength(1)
  expect(names.at(-1)).toBe('Render report.json')
  const mix = new Float64Array(reference.samples.length)
  for (const file of results.slice(0, 3)) {
    const stem = decodeDownload(file)
    expect(stem.frames).toBe(reference.frames)
    expect(stem.metadata.codec_name).toBe('pcm_f32le')
    for (let j = 0; j < mix.length; j++) mix[j] += stem.samples[j]
  }
  let maxError = 0
  for (let j = 0; j < mix.length; j++) maxError = Math.max(maxError, Math.abs(mix[j] - reference.samples[j]))
  expect(maxError).toBeLessThan(2e-7)
  await button(page, 'Change settings').click()
  await choose(page, 'Deliver', 'dry')
  const dry = info.outputPath('dry.zip')
  await save(page, 'Render stems', dry)
  const files = await zipFiles(dry, info)
  expect(files.names).toHaveLength(3)
  expect(files.names.filter((name) => name.includes('Delay'))).toHaveLength(0)
  await button(page, 'Close').click()
  await button(page, 'Export').click()
  await expect(page.getByRole('dialog', { name: 'Export audio' })).toBeVisible()
  expect(errors).toEqual([])
})

test('marker sections and CUE sidecar use the same song frame, including split point', async ({
  page,
}, info) => {
  const errors = await start(page)
  await page.locator('.position').click()
  await number(page, 'Playhead frame', 48000)
  await button(page, 'Close').click()
  await button(page, 'Markers').click()
  await button(page, 'Add marker').click()
  await button(page, 'Export').click()
  await choose(page, 'Deliver', 'markers')
  await choose(page, 'Bit depth', '16')
  const path = info.outputPath('sections.zip')
  await save(page, 'Render sections', path)
  const { names, results } = await zipFiles(path, info)
  expect(names).toHaveLength(3)
  const first = decodeDownload(results[0]),
    second = decodeDownload(results[1])
  expect(first.frames).toBe(48000)
  expect(second.frames).toBe(96000)
  const reference = decodeDownload(signalFile('Pulse stereo.flac'))
  expect(second.samples[0]).toBe(reference.samples[96000])
  await button(page, 'Change settings').click()
  await choose(page, 'Deliver', 'mix')
  await page.getByText('Processing, metadata and presets').click()
  await page.getByLabel('Bundle WAV and CUE in ZIP').check()
  const bundle = info.outputPath('cue.zip')
  await save(page, 'Render mix', bundle)
  const cue = await zipFiles(bundle, info)
  expect(cue.names[1]).toMatch(/\.cue$/)
  expect(readFileSync(cue.results[1], 'utf8')).toContain('INDEX 01 00:01:00')
  expect(errors).toEqual([])
})

test('cancel a real bounce and retry on a compact display from saved settings', async ({ page }, info) => {
  const errors = await start(page)
  await page.setViewportSize({ width: 820, height: 620 })
  await button(page, 'Export').click()
  await choose(page, 'Range', 'selection')
  await number(page, 'End frame', 48000 * 600)
  await choose(page, 'Bit depth', '16')
  await page.getByText('Processing, metadata and presets').click()
  await page.getByLabel('Preset name').fill('Test output')
  await button(page, 'Save preset').click()
  await expect(page.getByText('Preset saved in this browser.')).toBeVisible()
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-tablet.png' })
  let downloads = 0
  page.on('download', () => downloads++)
  await button(page, 'Render mix').click()
  await button(page, 'Cancel').click()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.locator('.toast')).toContainText('Cancelled')
  expect(downloads).toBe(0)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.setViewportSize({ width: 480, height: 720 })
  await button(page, 'Export').click()
  await choose(page, 'Preset', 'Test output')
  await expect(page.getByLabel('Bit depth')).toHaveValue('16')
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-small.png' })
  const path = info.outputPath('retry.wav')
  await save(page, 'Render mix', path)
  expect(decodeDownload(path).frames).toBe(144000)
  expect(downloads).toBe(1)
  expect(errors).toEqual([])
})

test('measure before writing, apply loudness target, retain album and artwork in real FLAC', async ({
  page,
}, info) => {
  const errors = await start(page, true)
  await button(page, 'Export').click()
  await button(page, 'Analyze mix').click()
  await expect(page.locator('.delivery-meter')).toContainText('dBTP')
  await button(page, 'Set ceiling to minus 1 dBTP').click()
  await expect(page.getByLabel('True-peak ceiling')).toBeChecked()
  await choose(page, 'Peak control', 'limit')
  await number(page, 'Limiter release', 100)
  await button(page, 'Analyze mix').click()
  await expect(page.locator('.delivery-meter')).toContainText('Max limiting')
  await choose(page, 'Level adjustment', 'loudness')
  await number(page, 'Target LUFS', -23)
  await choose(page, 'Format', 'flac')
  await button(page, 'Analyze mix').click()
  await expect(page.locator('.delivery-meter')).toContainText('-23.0 LUFS')
  await page.getByText('Processing, metadata and presets').click()
  await page.getByLabel('Album', { exact: true }).fill('Local verification')
  await page.getByLabel('Track number').fill('3')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 8
    const g = canvas.getContext('2d')!
    g.fillStyle = '#204260'
    g.fillRect(0, 0, 8, 8)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByLabel('Cover art', { exact: true }).setInputFiles({
    name: 'solid.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  const path = info.outputPath('album.flac')
  await save(page, 'Render mix', path)
  const probe = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], {
      encoding: 'utf8',
    }),
  )
  expect(probe.format.tags.ALBUM).toBe('Local verification')
  expect(probe.format.tags.track).toBe('3')
  expect(probe.streams[1].codec_name).toBe('png')
  expect(probe.streams[1].disposition.attached_pic).toBe(1)
  expect(decodeDownload(path).frames).toBe(192000)
  expect(errors).toEqual([])
})

test('source-clock opt-in copies native BWF credits and validates the date before export', async ({
  page,
}, info) => {
  const faults = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const broadcast = {
    description: 'Quiet reference',
    originator: 'Studio',
    originatorReference: 'REF-2',
    originationDate: '2024-02-29',
    originationTime: '14:04:27',
  }
  const header = waveHeader({
    rate: 96000,
    bits: 16,
    frames: 9600,
    channels: 1,
    broadcast,
    timeReference: 9600001,
  })
  const buffer = Buffer.concat([header, Buffer.alloc(9600 * 2)])
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'Clock.wav', mimeType: 'audio/wav', buffer })
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Export').click()
  await choose(page, 'Sample rate', '96000')
  await page.getByLabel('BWF time reference').check()
  await page.getByText('Processing, metadata and presets').click()
  await page.getByText('Broadcast Wave metadata').click()
  await expect(page.getByLabel('Broadcast originator')).toHaveValue('')
  await button(page, 'Copy source timing and credits').click()
  await expect(page.getByLabel('Broadcast origin', { exact: true })).toHaveValue('4800000.5')
  await expect(page.getByLabel('Broadcast originator')).toHaveValue('Studio')
  await expect(page.getByLabel('Broadcast reference')).toHaveValue('REF-2')
  await page.getByLabel('Broadcast date').fill('2023-02-29')
  await expect(button(page, 'Render mix')).toBeDisabled()
  await page.getByLabel('Broadcast date').fill('2024-02-29')
  await accessibleMedia(page, info)
  const path = info.outputPath('native-bwf.wav')
  await save(page, 'Render mix', path)
  const file = await inspectPcm(readFileSync(path))
  expect(file.metadata).toMatchObject({ ...broadcast, timeReference: '9600001' })
  const tags = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path], {
      encoding: 'utf8',
    }),
  ).format.tags
  expect(tags.time_reference).toBe('9600001')
  expect(tags.originator_reference).toBe('REF-2')
  expect(faults).toEqual([])
})

type PickerAudit = {
  mode: 'hold' | 'fail' | 'save'
  writes: number
  blocked: boolean
  committed: number
  aborted: number
  active: number
  peak: number
  target?: FileSystemFileHandle
  file?: File
}

/** Picker returns a real isolated origin file. Only the host's chooser
 * and deliberate failure/backpressure are simulated, never the renderer. */
test('direct save backpressure, cancellation, failed write rollback and streamed WAV and FLAC stem ZIPs', async ({
  page,
}, info) => {
  test.skip(
    !['chrome', 'msedge', 'chromium'].includes(info.project.name),
    'Native writer fixture uses Chromium OPFS handles.',
  )
  await page.addInitScript(() => {
    const audit: PickerAudit = {
      mode: 'hold',
      writes: 0,
      blocked: false,
      committed: 0,
      aborted: 0,
      active: 0,
      peak: 0,
    }
    Object.assign(window, { pickerAudit: audit })
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => {
        if (!audit.target) {
          const root = await navigator.storage.getDirectory()
          const target = await root.getFileHandle('mixelry-delivery-test-only', { create: true })
          const seed = await target.createWritable()
          await seed.write('earlier contents')
          await seed.close()
          audit.target = target
        }
        const target = audit.target
        audit.writes = 0
        audit.peak = 0
        audit.blocked = false
        return {
          getFile: () => target.getFile(),
          async createWritable() {
            const native = await target.createWritable()
            let release: (() => void) | undefined
            return {
              async write(data: FileSystemWriteChunkType) {
                audit.active++
                audit.peak = Math.max(audit.peak, audit.active)
                try {
                  if (++audit.writes === 2) {
                    if (audit.mode === 'fail') throw new Error('Synthetic destination limit')
                    if (audit.mode === 'hold') {
                      audit.blocked = true
                      await new Promise<void>((resolve) => {
                        release = resolve
                      })
                      audit.blocked = false
                      throw new DOMException('Cancelled', 'AbortError')
                    }
                  }
                  await native.write(data)
                } finally {
                  audit.active--
                }
              },
              async abort() {
                release?.()
                audit.aborted++
                await native.abort()
              },
              async close() {
                await native.close()
                audit.file = await target.getFile()
                audit.committed++
              },
            }
          },
        }
      },
    })
  })
  const errors = await start(page, true)
  const state = () =>
    page.evaluate(async () => {
      const { aborted, committed, writes, blocked, peak, active, target } = (
        window as unknown as { pickerAudit: PickerAudit }
      ).pickerAudit
      return {
        aborted,
        committed,
        writes,
        blocked,
        peak,
        active,
        initial: target ? (await target.getFile()).size : 0,
      }
    })
  const mode = (next: PickerAudit['mode']) =>
    page.evaluate((value) => {
      ;(window as unknown as { pickerAudit: PickerAudit }).pickerAudit.mode = value
    }, next)
  const submit = () => button(page, 'Save as').click()
  const rollback = async () => {
    await expect.poll(async () => (await state()).blocked).toBe(true)
    await button(page, 'Cancel').click()
    await expect(page.locator('.busy')).toHaveCount(0)
    await expect(page.locator('.toast')).toContainText('Cancelled')
    expect(await state()).toMatchObject({ committed: 0, initial: 16, peak: 1, active: 0 })
  }
  await button(page, 'Export').click()
  await submit()
  await rollback()
  expect((await state()).aborted).toBe(1)
  await button(page, 'Export').click()
  await choose(page, 'Deliver', 'buses')
  await submit()
  await rollback()
  expect((await state()).aborted).toBe(2)
  await mode('fail')
  await button(page, 'Export').click()
  await choose(page, 'Deliver', 'mix')
  await submit()
  await expect(page.locator('.toast')).toContainText('Synthetic destination limit')
  expect(await state()).toMatchObject({ committed: 0, aborted: 3, initial: 16 })
  await button(page, 'Dismiss').click()
  await mode('save')
  await button(page, 'Export').click()
  await choose(page, 'Deliver', 'buses')
  for (const format of ['wav', 'flac']) {
    await choose(page, 'Format', format)
    await submit()
    await expect(page.getByRole('dialog', { name: 'Render report' })).toContainText('Saved')
    expect(await state()).toMatchObject({ committed: format === 'wav' ? 1 : 2, peak: 1, active: 0 })
    const event = page.waitForEvent('download')
    await page.evaluate(() => {
      const { file } = (window as unknown as { pickerAudit: PickerAudit }).pickerAudit
      const el = document.createElement('a')
      el.href = URL.createObjectURL(file!)
      el.download = 'selected.zip'
      document.body.append(el)
      el.click()
      el.remove()
    })
    const path = info.outputPath('saved-' + format + '.zip')
    await (await event).saveAs(path)
    const { results, names } = await zipFiles(path, info)
    expect(names).toHaveLength(3)
    expect(names.at(-1)).toBe('Render report.json')
    const metadata = JSON.parse(readFileSync(results[2], 'utf8'))
    expect(metadata.saved).toBe(true)
    for (let i = 0; i < 2; i++) {
      const result = decodeDownload(results[i])
      expect(result.frames).toBe(192000)
      expect(result.metadata.codec_name).toBe(format === 'wav' ? 'pcm_s24le' : 'flac')
      expect(readFileSync(results[i]).byteLength).toBe(metadata.files[i].bytes)
    }
    if (format === 'wav') await button(page, 'Change settings').click()
  }
  expect(
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const app = await root.getDirectoryHandle('mixelry')
      const cache = await app.getDirectoryHandle('cache')
      const scratch = await cache.getDirectoryHandle('delivery-v1')
      const pending = []
      for await (const key of scratch.keys()) pending.push(key)
      return pending
    }),
  ).toEqual([])
  expect(errors).toEqual([])
})
