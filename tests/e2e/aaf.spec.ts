import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { BlobReader, ZipReader, BlobWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Project } from '../../src/model'
import { decodePcm, inspectPcm } from '../../src/media/pcm'
import { watch } from './support'
import { wave } from './signals'

const folder = process.env.MX_AAF_FIXTURES
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const editor = (p: Page) => p.getByRole('dialog', { name: 'Import AAF audio' })
const input = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })
const ready = (p: Page) => button(p, 'Verify AAF audio')
const field = (p: Page) => p.getByRole('combobox', { name: /^Local media 1/ })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const local = (buffer: Buffer, name = 'field.wav') => ({ name, mimeType: 'audio/wav', buffer })
const document = (buffer: Buffer) => ({ name: 'Test.aaf', mimeType: 'application/octet-stream', buffer })
async function begin(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
}
async function browse(page: Page) {
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('Import AAF')
  await page.keyboard.press('Enter')
  await expect(editor(page)).toBeVisible()
}
async function download(page: Page, action: string) {
  const pending = page.waitForEvent('download', { timeout: 30000 })
  await button(page, action).click()
  return readFileSync(await (await pending).path())
}
async function snapshot(page: Page) {
  await button(page, 'Save portable project').click()
  const bytes = await download(page, 'Download full history')
  await page.keyboard.press('Escape')
  const raw = bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))
  const project = (JSON.parse(raw) as { project: Project }).project
  return { project, song: project.revisions.find((r) => r.id === project.head)!.song, raw }
}
test('an invalid AAF stays in the review panel without changing the current session', async ({ page }) => {
  const errors = watch(page)
  await begin(page)
  await input(page).setInputFiles(local(wave(48000, 0.5), 'Local.wav'))
  await saved(page)
  const before = await snapshot(page)
  await browse(page)
  await page.getByLabel('Choose AAF document').setInputFiles(document(Buffer.alloc(1024)))
  await expect(editor(page).getByRole('alert')).toContainText('compound file')
  await expect(button(page, 'Open as new project')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const after = await snapshot(page)
  expect(after.project.id).toBe(before.project.id)
  expect(after.project.head).toBe(before.project.head)
  expect(after.song).toEqual(before.song)
  expect(errors).toEqual([])
})

if (folder) {
  const linked = readFileSync(join(folder, 'field.wav'))
  const embedded = readFileSync(join(folder, 'stem.wav'))
  const source = (sector: number) => document(readFileSync(join(folder, 'generated-' + sector + '.aaf')))
  test('AAF resolves embedded PCM and explicit local media, retains handles, verifies BWF placement and reloads', async ({
    page,
  }, info) => {
    const errors = watch(page)
    await begin(page)
    await input(page).setInputFiles([source(4096), local(linked)])
    await expect(ready(page)).toBeEnabled()
    await expect(editor(page)).toContainText('01:00:00:00')
    await expect(editor(page)).toContainText('1 of 1 linked')
    await expect(field(page)).toHaveValue(sha(linked))
    await page.screenshot({ path: info.outputPath('links.png') })
    await ready(page).click()
    await expect(button(page, 'Open as new project')).toBeEnabled()
    const report = (await download(page, 'Download placement report')).toString('utf8')
    expect(report).toContain('01:00:00:00')
    expect(report).toContain('source 17640')
    expect(report).toContain('head 12000')
    expect(report).toContain('fades 1200 / 2400')
    expect(report).not.toMatch(/file:|never|resolved|https?:\/\//)
    const archive = await download(page, 'Download aligned WAVs')
    const zip = new ZipReader(new BlobReader(new Blob([Uint8Array.from(archive)])), { useWebWorkers: false })
    let count = 0
    try {
      for (const entry of await zip.getEntries()) {
        if (entry.directory || !entry.filename.endsWith('.wav')) continue
        const data = await entry.getData(new BlobWriter(), { checkSignature: true })
        const wav = await inspectPcm(data)
        expect(wav.frames).toBe(57600)
        expect(wav.rate).toBe(48000)
        expect(wav.channels).toBe(2)
        expect(wav.metadata.timeReference).toBe('172800000')
        if (entry.filename.includes('Mic one')) {
          const result = await decodePcm(data)
          expect(result.pcm.channels[0][9000]).toBeCloseTo(embedded.readInt16LE(44 + 2 * 15000) / 65536, 7)
          expect(result.pcm.channels[1][9000]).toBe(result.pcm.channels[0][9000])
        }
        count++
      }
    } finally {
      await zip.close()
    }
    expect(count).toBe(2)
    await button(page, 'Open as new project').click()
    await saved(page)
    const { project, song, raw } = await snapshot(page)
    expect(raw).not.toMatch(/file:|never|resolved/)
    expect(song.markers[0]).toMatchObject({ name: 'AAF start · 01:00:00:00', frame: 0 })
    expect(song.tracks).toHaveLength(2)
    expect(song.tracks[0].clips).toHaveLength(2)
    expect(song.tracks[0].clips[0]).toMatchObject({
      start: 6000,
      length: 24000,
      offset: 12000,
      fadeIn: 1200,
      fadeOut: 2400,
    })
    expect(song.tracks[0].clips[0].gainDb).toBeCloseTo(-6.020599913, 8)
    expect(song.tracks[0].clips[1]).toMatchObject({
      start: 27600,
      length: 24000,
      offset: 48000,
      fadeIn: 2400,
      fadeOut: 3600,
    })
    expect(song.tracks[1].clips[0]).toMatchObject({ start: 9600, length: 48000, offset: 17640 })
    expect(Object.keys(project.assets).sort()).toEqual([sha(embedded), sha(linked)].sort())
    await page.reload()
    await expect(page.locator('.clip')).toHaveCount(3)
    expect(errors).toEqual([])
  })
  test('missing and ambiguous originals require a local choice before selective AAF merge and undo', async ({
    page,
  }, info) => {
    const errors = watch(page)
    await begin(page)
    await input(page).setInputFiles(local(wave(48000, 0.5), 'Before.wav'))
    await saved(page)
    await browse(page)
    await page.getByLabel('Choose AAF document').setInputFiles(source(512))
    await expect(ready(page)).toBeDisabled()
    const files = page.getByLabel('Linked AAF audio files')
    const alternate = Buffer.from(linked)
    alternate[44] ^= 3
    await files.setInputFiles([local(linked), local(alternate), local(embedded, 'Different.wav')])
    await expect(field(page).locator('option')).toHaveCount(4)
    await expect(field(page)).toHaveValue('')
    await expect(ready(page)).toBeDisabled()
    await expect(field(page).locator('option').filter({ hasText: 'Different.wav' })).toBeDisabled()
    await field(page).selectOption(sha(linked))
    await expect(ready(page)).toBeEnabled()
    await page.setViewportSize({ width: 390, height: 740 })
    await page.screenshot({ path: info.outputPath('ambiguous.png') })
    expect(await editor(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await page.setViewportSize({ width: 1366, height: 768 })
    await ready(page).click()
    await button(page, 'Import selected tracks').click()
    await page.getByLabel('Import Room', { exact: true }).check()
    await button(page, 'Import selected tracks').click()
    await saved(page)
    const imported = await snapshot(page)
    expect(imported.song.tracks.map((t) => t.name)).toEqual(['Before', 'Room'])
    expect(imported.song.tracks[1].clips[0]).toMatchObject({
      start: 9600,
      length: 48000,
      offset: 17640,
      assetId: sha(linked),
    })
    await button(page, 'Undo').click()
    await expect(page.locator('.clip')).toHaveCount(1)
    expect(errors).toEqual([])
  })
  test('absolute source timecode places a separate project without changing source offsets', async ({
    page,
  }) => {
    await begin(page)
    await input(page).setInputFiles([source(512), local(linked)])
    await expect(ready(page)).toBeEnabled()
    await page.getByLabel('Place sequence at source timecode').check()
    await ready(page).click()
    await button(page, 'Open as new project').click()
    await saved(page)
    const { song } = await snapshot(page)
    expect(song.markers[0].frame).toBe(172800000)
    expect(song.tracks[0].clips[0]).toMatchObject({ start: 172806000, offset: 12000 })
    expect(song.tracks[1].clips[0]).toMatchObject({ start: 172809600, offset: 17640 })
  })

  test('AAF warns at a precise transition, resolves drop-frame pre-roll and imports editable gain automation', async ({
    page,
  }, info) => {
    const errors = watch(page)
    await page.route(/^https?:\/\/example\.invalid\//, (r) => r.abort())
    await begin(page)
    const source = document(readFileSync(join(folder, 'transition.aaf')))
    await input(page).setInputFiles([source, local(linked)])
    await expect(ready(page)).toBeEnabled()
    const notices = editor(page).getByRole('region', { name: 'AAF notices' })
    await expect(notices).toContainText('Mic one · 00:00.450')
    await expect(notices).toContainText('linear crossfade')
    await expect(notices).toContainText('editable dB points')
    await expect(editor(page)).toContainText('01:00:00;00')
    await page.screenshot({ path: info.outputPath('timing.png') })
    await ready(page).click()
    const text = (await download(page, 'Download placement report')).toString('utf8')
    expect(text).toContain('gain points')
    expect(text).toContain('head 12120')
    expect(text).not.toMatch(/example\.invalid|private|https?:|never/)
    await button(page, 'Open as new project').click()
    await saved(page)
    const { song } = await snapshot(page)
    expect(song.markers[0]).toMatchObject({ name: 'AAF start · 01:00:00;00', frame: 2000 })
    const first = song.tracks[0].clips[0]
    expect(first).toMatchObject({ start: 0, offset: 12120, fadeOut: 2400 })
    expect(first.automation?.[0].points.find((p) => p.frame === 12000)?.value).toBeCloseTo(
      20 * Math.log10(0.75),
      8,
    )
    expect(song.tracks[1].clips[0]).toMatchObject({ start: 11600, offset: 17640 })
    expect(errors).toEqual([])
  })
}

const independent = process.env.MX_AAF_INDEPENDENT
if (independent)
  test('a second writer at 30000/1001 resolves stereo lanes once and renders without crosstalk', async ({
    page,
  }) => {
    const errors = watch(page)
    const external: string[] = []
    page.on('request', (r) => {
      if (
        /^https?:/.test(r.url()) &&
        new URL(r.url()).hostname !== '127.0.0.1' &&
        new URL(r.url()).hostname !== 'localhost'
      )
        external.push(r.url())
    })
    await begin(page)
    const field = readFileSync(join(independent, 'field.wav'))
    const stem = readFileSync(join(independent, 'stem.wav'))
    await input(page).setInputFiles([
      document(readFileSync(join(independent, 'independent-recut.aaf'))),
      local(field),
      local(stem, 'stem.wav'),
    ])
    await expect(ready(page)).toBeEnabled()
    await expect(editor(page)).toContainText('2 of 2 linked')
    await expect(editor(page)).toContainText('01:00:00;00')
    await expect(editor(page)).toContainText('panned left and right')
    await ready(page).click()
    const report = (await download(page, 'Download placement report')).toString('utf8')
    expect(report).toContain('source 11771.76')
    expect(report).toContain('pan left')
    expect(report).toContain('pan right')
    const source = await download(page, 'Download aligned WAVs')
    const zip = new ZipReader(new BlobReader(new Blob([Uint8Array.from(source)])), { useWebWorkers: false })
    let count = 0
    try {
      for (const entry of await zip.getEntries()) {
        if (entry.directory || !entry.filename.endsWith('.wav')) continue
        const data = await entry.getData(new BlobWriter(), { checkSignature: true })
        const layout = await inspectPcm(data)
        expect(layout.frames).toBe(57658)
        expect(layout.metadata.timeReference).toBe(String(Math.round((107892 * 1001 * 48000) / 30000)))
        const signal = (await decodePcm(data)).pcm.channels
        if (entry.filename.includes('Room')) {
          const side = entry.filename.includes('Room L') ? 0 : 1
          expect(signal[side].some((v) => Math.abs(v) > 0.01)).toBe(true)
          expect(signal[1 - side].every((v) => v === 0)).toBe(true)
        }
        count++
      }
    } finally {
      await zip.close()
    }
    expect(count).toBe(3)
    await button(page, 'Open as new project').click()
    await saved(page)
    const { song, project } = await snapshot(page)
    expect(Object.keys(project.assets).sort()).toEqual([sha(stem), sha(field)].sort())
    for (const i of [0, 1]) {
      expect(song.tracks[i].pan).toBe(i === 0 ? -1 : 1)
      expect(song.tracks[i].clips[0]).toMatchObject({
        start: 4805,
        length: 17617,
        channel: i,
        assetId: sha(field),
      })
      expect(song.tracks[i].clips[1]).toMatchObject({
        start: 25626,
        length: 32032,
        channel: i,
        assetId: sha(field),
      })
    }
    expect(external).toEqual([])
    expect(errors).toEqual([])
  })
