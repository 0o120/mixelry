import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { hashBlob } from '../../src/storage/hash'
import { pack, unpack } from '../../src/storage/archive'
import { validateProject } from '../../src/storage/validate'
import { recover, assemble } from '../../src/portable-print/package'
import { renderPrints } from '../../src/portable-print/render'
import { renderFile } from '../../src/media/render'
import { decodePcm } from '../../src/media/pcm'
import { fixture } from '../portable-print-fixture'
import { watch } from './support'
import { wave } from './signals'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const input = (page: Page) => page.getByLabel('Choose audio or project files', { exact: true })
const editor = (page: Page) => page.getByRole('dialog', { name: 'Portable prints' })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
async function open(page: Page, blob: Blob) {
  await input(page).setInputFiles({
    name: 'Portable.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await blob.arrayBuffer()),
  })
  await expect(page.locator('.busy')).toHaveCount(0)
  await saved(page)
}
async function begin(page: Page, blob: Blob) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await open(page, blob)
}
async function show(page: Page) {
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('Portable prints')
  await page.keyboard.press('Enter')
  await expect(editor(page)).toBeVisible()
}
async function download(page: Page, name: string) {
  const pending = page.waitForEvent('download', { timeout: 30000 })
  await button(page, name).click()
  return new Blob([Uint8Array.from(readFileSync(await (await pending).path()))])
}
async function snapshot(page: Page) {
  await button(page, 'Save portable project').click()
  const archive = await download(page, 'Download full history')
  await page.keyboard.press('Escape')
  return unpack(archive)
}
test('sender auditions and switches prints without editing, opens the verified bundle and keeps all source handles', async ({
  page,
}, info) => {
  const errors = watch(page)
  const original = await fixture(4)
  await begin(page, await pack(original.project, original.blobs, true))
  const source = await snapshot(page)
  await show(page)
  const live = await page.evaluate(
    () => typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function',
  )
  if (info.project.name !== 'webkit') expect(live).toBeTruthy()
  await expect(editor(page)).toContainText('5 of 5')
  await page.screenshot({ path: info.outputPath('prepare.png') })
  await button(page, 'Render portable prints').click()
  await expect(editor(page).locator('.pp-wave canvas')).toHaveCount(2, { timeout: 25000 })
  await expect(editor(page)).toContainText('6 · 48 kHz')
  await page.screenshot({ path: info.outputPath('audition.png') })
  const report = await (await download(page, 'Download processing report')).text()
  expect(report).toContain('Key from Detector')
  expect(report).toContain('Converted at playback')
  expect(report).toContain('Active voice')
  const selected = await download(page, 'Download channel WAV')
  if (live) {
    await button(page, 'B · Print · Audition channel print').click()
    await expect(button(page, 'B · Print · Audition channel print')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'A · Mix · Audition full mix').click()
    await expect(button(page, 'A · Mix · Audition full mix')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop print audition').click()
  } else {
    await expect(button(page, 'B · Print · Audition channel print')).toBeDisabled()
    await expect(editor(page)).toContainText('Live playback needs Web Audio')
  }
  await expect(button(page, 'Stop print audition')).toBeDisabled()
  const bytes = await download(page, 'Download portable prints')
  const restored = await unpack(bytes)
  const bundle = recover(restored.project, restored.blobs).bundle!
  expect(bundle).toBeTruthy()
  expect(restored.project.revisions).toHaveLength(2)
  expect(bundle.source.song).toEqual(original.song)
  expect(bundle.rendered.portablePrint.outputs[1].assetId).toBe(await hashBlob(selected))
  expect(restored.blobs.has(original.hidden.asset.id)).toBe(true)
  expect(restored.blobs.has(original.old.asset.id)).toBe(false)
  const baseline = await renderFile(original.song, original.sources, {
    format: 'wav',
    rate: 48000,
    bits: 32,
    embedMarkers: false,
  })
  const printed = (await decodePcm(restored.blobs.get(bundle.rendered.portablePrint.outputs[0].assetId)!)).pcm
  const reference = (await decodePcm(baseline.blob)).pcm
  expect(printed.channels[0].length).toBe(reference.channels[0].length)
  for (const [i, ch] of reference.channels.entries()) {
    let max = 0
    for (let j = 0; j < ch.length; j++) max = Math.max(max, Math.abs(ch[j] - printed.channels[i][j]))
    expect(max).toBeLessThan(2e-6)
  }
  if (live) await button(page, 'A · Mix · Audition full mix').click()
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
  expect((await snapshot(page)).project).toEqual(source.project)
  await open(page, bytes)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(6)
  await show(page)
  await expect(button(page, 'Review editable source')).toBeEnabled()
  await expect(button(page, 'B · Print · Audition channel print')).toBeEnabled({ enabled: live })
  await page.getByLabel('Choose channel print').selectOption('3')
  await expect(editor(page)).toContainText('Return · Post-fader')
  expect(errors).toEqual([])
})
test('recipient device failure stays dormant, new dry routes are muted, undo works and a restored copy leaves later edits intact', async ({
  page,
}, info) => {
  const errors = watch(page)
  const original = await fixture()
  const bundle = assemble(original.project, original.blobs, await renderPrints(original.request))
  // Simulate the collaborator having no compatible version of two devices.
  Object.assign(bundle.source.song.tracks[0].effects[1], {
    type: 'future-detector',
    opaque: { uri: 'https://example.invalid/never.js', data: 'intact' },
  })
  bundle.source.song.tracks[4].instrument!.stateVersion = 59
  validateProject(bundle.project)
  await begin(page, await pack(bundle.project, bundle.blobs, true))
  await expect(button(page, 'Unavailable processors · 2')).toHaveCount(0)
  await input(page).setInputFiles({
    name: 'Recipient.wav',
    mimeType: 'audio/wav',
    buffer: wave(48000, 0.3, 741),
  })
  await saved(page)
  const before = await snapshot(page)
  expect(head(before.project).song.tracks).toHaveLength(7)
  await show(page)
  await expect(editor(page)).toContainText('2 unavailable or unsupported')
  const report = await (await download(page, 'Download processing report')).text()
  expect(report).toContain('future-detector')
  expect(report).not.toContain('never.js')
  await button(page, 'Review editable source').click()
  await page.getByLabel('Copy Test microphone', { exact: true }).check()
  await expect(editor(page)).toContainText('4 new muted channels')
  await page.screenshot({ path: info.outputPath('recovery.png') })
  await page.setViewportSize({ width: 390, height: 740 })
  await page.screenshot({ path: info.outputPath('narrow.png') })
  expect(await editor(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy()
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Add muted copies').click()
  await saved(page)
  const added = await snapshot(page)
  const channels = head(added.project).song.tracks
  expect(channels).toHaveLength(11)
  expect(channels.slice(0, 7)).toEqual(head(before.project).song.tracks)
  expect(channels.slice(7).every((t) => t.muted && !t.solo)).toBe(true)
  expect(channels[7].effects.every((e) => !e.enabled)).toBe(true)
  expect(channels[7].effects[1].sidechain).toBe(channels[8].id)
  expect(channels[7].output).toBe(channels[10].id)
  expect(channels[7].effects[1]).toMatchObject({ opaque: { data: 'intact' } })
  await button(page, 'Undo').click()
  await saved(page)
  expect(head((await snapshot(page)).project).song).toEqual(head(before.project).song)
  await show(page)
  const full = await unpack(await download(page, 'Save full history'))
  expect(head(full.project).song).toEqual(head(before.project).song)
  expect(recover(full.project, full.blobs).bundle?.source.song).toEqual(bundle.source.song)
  await expect(editor(page)).toHaveCount(0)
  await show(page)
  await button(page, 'Review editable source').click()
  await button(page, 'Open source copy').click()
  await expect(button(page, 'Unavailable processors · 2')).toBeVisible()
  await saved(page)
  const restored = await snapshot(page)
  expect(restored.project.id).not.toBe(before.project.id)
  expect(head(restored.project).song).toEqual(bundle.source.song)
  await button(page, 'Unavailable processors · 2').click()
  await page.getByLabel('Replacement for future-detector').selectOption('eq')
  await button(page, 'Replace future-detector').click()
  await button(page, 'Close').click()
  expect(head((await snapshot(page)).project).song.tracks[0].effects[1].type).toBe('eq')
  await button(page, 'Project menu').click()
  await button(page, 'Open Device audit · Prints').click()
  await expect(page.getByLabel('Project name', { exact: true })).toHaveValue('Device audit · Prints')
  await saved(page)
  const returned = await snapshot(page)
  expect(returned.project.id).toBe(before.project.id)
  expect(head(returned.project).song).toEqual(head(before.project).song)
  expect(errors).toEqual([])
})
test('sender must accept missing effects and silent voices before printing, including a silent master', async ({
  page,
}) => {
  const errors = watch(page)
  const original = await fixture(1, true)
  original.song.master.muted = true
  await begin(page, await pack(original.project, original.blobs, true))
  await show(page)
  const start = button(page, 'Render portable prints')
  await expect(start).toBeDisabled()
  await expect(editor(page)).toContainText('unknown-probe')
  await expect(editor(page)).toContainText('Silent voice')
  await page.getByLabel('Print the current sound with these bypasses or silent voices').check()
  await button(page, 'Print full mix only').click()
  await start.click()
  await expect(button(page, 'Download portable prints')).toBeDisabled()
  await page.getByLabel(/Keep this mix with no signal/).check()
  const restored = await unpack(await download(page, 'Download portable prints'))
  const pair = recover(restored.project, restored.blobs).bundle!
  expect(pair.rendered.portablePrint.acknowledged).toBe(true)
  expect(pair.rendered.portablePrint.outputs).toHaveLength(1)
  expect(pair.rendered.portablePrint.outputs[0].peak).toBe(0)
  expect(pair.source.song).toEqual(original.song)
  expect(errors).toEqual([])
})
test('cancel stops a long worker job before publication and a fresh short job can start', async ({
  page,
}) => {
  const errors = watch(page)
  const initial = await fixture()
  initial.voice.clips[0].start = 48000 * 180
  await begin(page, await pack(initial.project, initial.blobs, true))
  const before = await snapshot(page)
  await show(page)
  await button(page, 'Print full mix only').click()
  await button(page, 'Render portable prints').click()
  await button(page, 'Cancel portable prints').click()
  await expect(editor(page)).toContainText('Cancelled.')
  await expect(button(page, 'Download portable prints')).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect((await snapshot(page)).project).toEqual(before.project)
  const next = await fixture(0.5)
  await open(page, await pack(next.project, next.blobs, true))
  await show(page)
  await button(page, 'Render portable prints').click()
  await expect(button(page, 'Download portable prints')).toBeEnabled()
  expect(errors).toEqual([])
})

test('every entry path exposes the same print settings and never resets the active project', async ({
  page,
}) => {
  const errors = watch(page)
  const original = await fixture(0.6)
  await begin(page, await pack(original.project, original.blobs, true))
  const before = await snapshot(page)
  async function confirm() {
    await expect(editor(page)).toBeVisible()
    await expect(button(page, 'Render portable prints')).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(editor(page)).toHaveCount(0)
  }
  await button(page, 'Save portable project').click()
  await button(page, 'Portable prints').click()
  await confirm()
  await button(page, 'Processor upgrades · 1').click()
  await button(page, 'Portable prints').click()
  await confirm()
  await button(page, 'Studio tools').click()
  await page.getByRole('searchbox', { name: 'Find a tool' }).fill('portable prints')
  await page
    .getByRole('group', { name: 'Tools', exact: true })
    .getByRole('button', { name: /Portable prints/ })
    .click()
  await confirm()
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('DAWproject exchange')
  await page.keyboard.press('Enter')
  await button(page, 'Export DAWproject').click()
  await button(page, 'Open portable prints').click()
  await confirm()
  expect((await snapshot(page)).project).toEqual(before.project)
  expect(errors).toEqual([])
})
