import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { audioClip, head, newProject, newTrack, songTemplate } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import { hashBlob } from '../../src/storage/hash'
import { decodeDownload, wave } from './signals'
import { watch } from './support'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const volume = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: name + ' · Volume', exact: true })
async function set(page: Page, name: string, value: number) {
  const control = page.getByRole('spinbutton', { name, exact: true })
  await control.fill('' + value)
  await control.press('Tab')
}
async function documentOf(page: Page) {
  await btn(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const { project } = await unpack(new Blob([Uint8Array.from(readFileSync(await (await wait).path()))]))
  return head(project)
}
async function load(page: Page) {
  const errors = watch(page)
  const x = wave(48000, 3, 54)
  const file = new Blob([Uint8Array.from(x)])
  const asset = {
    id: await hashBlob(file),
    size: x.length,
    rate: 48000,
    channels: 2,
    codec: 'float',
    frames: 144000,
    name: 'Calibration.wav',
  }
  const song = songTemplate('Mixer checks'),
    t = newTrack('audio', 'Pulse'),
    safe = newTrack('audio', 'Safe'),
    bus = newTrack('bus', 'Group')
  t.clips = [audioClip(asset)]
  t.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -8, curve: 0 },
        { frame: 4800, value: -8, curve: 0 },
        { frame: 9600, value: 0, curve: 0 },
      ],
    },
  ]
  t.output = bus.id
  safe.locked = true
  bus.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -4, curve: 0 },
        { frame: 4800, value: -4, curve: 0 },
        { frame: 9600, value: 0, curve: 0 },
      ],
    },
  ]
  song.tracks = [t, bus, safe]
  const p = newProject(song)
  p.assets[asset.id] = asset
  const raw = await pack(p, new Map([[asset.id, file]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Snapshot.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await raw.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Mixer').click()
  await btn(page, 'Mixer snapshots').click()
  return { x, errors, t, bus }
}
test('a saved multichannel snapshot previews without a write, punches the requested frames, and keeps the original on undo', async ({
  page,
  browserName,
}, info) => {
  const { x, errors, t, bus } = await load(page)
  await btn(page, 'Clear selection').click()
  await volume(page, 'Pulse').check()
  await volume(page, 'Group').check()
  await expect(volume(page, 'Safe')).toBeDisabled()
  await page.getByLabel('Snapshot name').fill('Quiet room')
  await set(page, 'Capture frame', 2000)
  await btn(page, 'Capture snapshot').click()
  await expect(btn(page, 'Write automation')).toBeEnabled()
  await btn(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.keyboard.press('Control+k')
  await page.getByLabel('Search commands').fill('Mixer snapshots')
  await page.getByLabel('Search commands').press('Enter')
  await expect(page.getByRole('combobox', { name: 'Mixer state' })).toContainText('Quiet room')
  await set(page, 'First frame', 24000)
  await set(page, 'End frame · exclusive', 106000)
  await set(page, 'Ramp in (ms)', 10)
  await set(page, 'Ramp out (ms)', 20)
  await page.screenshot({ path: info.outputPath('review.png') })
  if (browserName !== 'webkit') {
    await btn(page, 'Play original').click()
    await expect(btn(page, 'Stop preview')).toBeVisible()
    await btn(page, 'Play punch').click()
    await expect(btn(page, 'Play punch')).toHaveAttribute('aria-pressed', 'true')
    await btn(page, 'Stop preview').click()
  }
  await btn(page, 'Write automation').click()
  const updated = await documentOf(page)
  expect(updated.label).toBe('Punch Quiet room')
  expect(updated.song.mixerSnapshots![0].values).toHaveLength(2)
  expect(updated.song.tracks[2].automation).toEqual([])
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const wait = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const file = info.outputPath('snapshot.wav')
  await (await wait).saveAs(file)
  const { samples, frames } = decodeDownload(file)
  expect(frames).toBe(144000)
  let largest = 0
  for (let i = 0; i < frames; i++) {
    const scale =
      i < 9600
        ? Math.min(1, (9600 - i) / 4800)
        : i < 24000 || i >= 106000
          ? 0
          : Math.min(1, (i - 24000) / 480, (105999 - i) / 960)
    const gain = 10 ** ((-12 * scale) / 20)
    for (let j = 0; j < 2; j++) {
      const source = x.readInt16LE(44 + i * 4 + j * 2) / 32768
      largest = Math.max(largest, Math.abs(source * gain - samples[i * 2 + j]))
    }
  }
  console.log({ frames, largest })
  expect(largest).toBeLessThan(2e-6)
  await btn(page, 'Done').click()
  await btn(page, 'Undo').click()
  const original = await documentOf(page)
  expect(original.id).toBe(updated.parent)
  expect(original.song.tracks[0].automation).toEqual(t.automation)
  expect(original.song.tracks[1].automation).toEqual(bus.automation)
  expect(original.label).toBe('Capture Quiet room')
  expect(errors).toEqual([])
})
test('compact snapshots expose current targets, honor disabled controls and keep cancellation non-destructive', async ({
  page,
}, info) => {
  const { errors, t } = await load(page)
  await page.setViewportSize({ width: 390, height: 736 })
  await volume(page, 'Group').check()
  await btn(page, 'Capture snapshot').click()
  await expect(btn(page, 'Write automation')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('compact.png') })
  const dialog = page.locator('.dialog-content')
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const checks = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(checks.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  await btn(page, 'Clear selection').click()
  await expect(btn(page, 'Write automation')).toBeDisabled()
  await btn(page, 'Close').click()
  const result = await documentOf(page)
  expect(result.song.tracks[0].automation).toEqual(t.automation)
  expect(errors).toEqual([])
})
