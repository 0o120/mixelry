import { test, expect, type Page } from '@playwright/test'
import { head } from '../../src/domain'
import { unpackProject } from '../../src/storage'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { wave, decodeDownload } from './signals'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true })
const clip = (p: Page) => p.locator('.clip').first()
const pct = 'Time stretch (%)'
const done = async (p: Page) => {
  await expect(p.locator('.clip.rendering')).toHaveCount(0)
  await expect(p.locator('.save-status')).toHaveText('Saved in this browser')
}
async function fixture(p: Page) {
  const errors = watch(p)
  const buffer = wave(48000, 2)
  for (let i = 0; i < 96000; i++) {
    const x = Math.round(5000 * Math.sin((2 * Math.PI * 440 * i) / 48000))
    buffer.writeInt16LE(2 * x, 44 + i * 4)
    buffer.writeInt16LE(-x, 46 + i * 4)
  }
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await field(p, 'Choose audio or project files').setInputFiles({
    name: 'Voice check.wav',
    buffer,
    mimeType: 'audio/wav',
  })
  await expect(clip(p)).toBeVisible()
  await done(p)
  await field(p, 'Snap').selectOption('960')
  await btn(p, 'Zoom out').click()
  await btn(p, 'Clip editor').click()
  await expect(field(p, pct)).toHaveValue('100')
  return { errors, buffer }
}
async function input(p: Page, name: string, value: number) {
  const x = field(p, name)
  await x.fill(String(value))
  await x.press('Enter')
  await done(p)
}
async function stretch(p: Page, by: number, hint: string) {
  const r = (await clip(p).boundingBox())!,
    x = r.x + r.width - 3,
    y = r.y + r.height * 0.62
  await p.keyboard.down('Control')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + by * r.width, y, { steps: 5 })
  await expect(p.locator('.stretch-hint')).toContainText(hint)
  await p.mouse.up()
  await p.keyboard.up('Control')
  await done(p)
}
async function audio(p: Page, expectedFrames: number, freq: number) {
  await btn(p, 'Export').click()
  await field(p, 'Bit depth').selectOption('32')
  const download = p.waitForEvent('download')
  await btn(p, 'Render mix').click()
  const { samples, frames } = decodeDownload(await (await download).path())
  await btn(p, 'Done').click()
  expect(frames).toBe(expectedFrames)
  const crosses: number[] = []
  let rms = 0,
    side = 0
  for (let i = 6000; i < frames - 6000; i++) {
    const a = samples[i * 2 - 2],
      b = samples[i * 2]
    if (a < 0 && b >= 0) crosses.push(i - b / (b - a))
    rms += b * b
    side += (b + 2 * samples[i * 2 + 1]) ** 2
  }
  const hz = (48000 * (crosses.length - 1)) / (crosses.at(-1)! - crosses[0])
  console.log(frames, 'frames, measured', hz, 'expected', freq, 'Hz')
  expect(rms).toBeGreaterThan(200)
  expect(side / rms).toBeLessThan(1e-5)
  expect(Math.abs(hz - freq)).toBeLessThan(0.75)
  return samples
}
test('Ctrl edge, typed time and Shift+E agree after repeated stretches, reload and one-click lossless reset', async ({
  page: p,
}, info) => {
  const { errors, buffer } = await fixture(p)
  await stretch(p, 0.5, '150%')
  await expect(field(p, pct)).toHaveValue('150')
  await expect(field(p, 'Effective speed')).toHaveText('0.667×')
  await expect(field(p, 'Varispeed')).toHaveValue('1')
  await expect(field(p, 'Pitch shift')).toHaveValue('0')
  await expect(field(p, 'Preserve pitch')).toBeChecked()
  await p.screenshot({ path: info.outputPath('stretch.png') })
  await audio(p, 144000, 440)
  await stretch(p, -1 / 6, '125%')
  await expect(field(p, pct)).toHaveValue('125')
  await p.keyboard.press('Shift+e')
  await expect(field(p, 'New clip length')).toHaveValue('125')
  await field(p, 'New clip length').fill('150')
  await btn(p, 'Apply stretch').click()
  await done(p)
  await expect(field(p, 'Clip length')).toHaveValue('144000')
  await input(p, pct, 200)
  await expect(field(p, 'Clip length')).toHaveValue('192000')
  await p.reload()
  await clip(p).locator('.clip-title').click()
  await btn(p, 'Clip editor').click()
  await expect(field(p, pct)).toHaveValue('200')
  await btn(p, 'Reset to original').click()
  await done(p)
  await expect(field(p, pct)).toHaveValue('100')
  await expect(btn(p, 'Reset to original')).toBeDisabled()
  const samples = await audio(p, 96000, 440)
  let peak = 0
  for (let i = 0; i < samples.length; i++)
    peak = Math.max(peak, Math.abs(samples[i] - buffer.readInt16LE(44 + i * 2) / 32768))
  expect(peak).toBe(0)
  await p.keyboard.press('Control+z')
  await expect(field(p, pct)).toHaveValue('200')
  await p.keyboard.press('Control+y')
  await expect(field(p, pct)).toHaveValue('100')
  expect(errors).toEqual([])
})
test('preserve pitch off, independent pitch, varispeed, persistence and reset produce the indicated sounds', async ({
  page: p,
}, info) => {
  const { errors } = await fixture(p)
  await input(p, pct, 150)
  await field(p, 'Preserve pitch').uncheck()
  await done(p)
  await expect(field(p, pct)).toHaveValue('150')
  await expect(field(p, 'Varispeed')).toHaveValue('1')
  await expect(field(p, 'Total pitch')).toHaveText('-7.02 st')
  await audio(p, 144000, 440 / 1.5)
  await stretch(p, -1 / 6, '125%')
  await audio(p, 120000, 352)
  await field(p, 'Preserve pitch').check()
  await done(p)
  await input(p, 'Pitch shift', 12)
  await audio(p, 120000, 880)
  await input(p, 'Varispeed', 0.75)
  await expect(field(p, 'Effective speed')).toHaveText('0.600×')
  await audio(p, 160000, 660)
  await input(p, pct, 150)
  await audio(p, 192000, 660)
  await p.screenshot({ path: info.outputPath('pitch.png') })
  await p.reload()
  await clip(p).locator('.clip-title').click()
  await btn(p, 'Clip editor').click()
  await expect(field(p, 'Pitch shift')).toHaveValue('12')
  await expect(field(p, 'Varispeed')).toHaveValue('0.75')
  await expect(field(p, pct)).toHaveValue('150')
  await btn(p, 'Reset to original').click()
  await done(p)
  await audio(p, 96000, 440)
  expect(errors).toEqual([])
})
test('Warp and pitch shares clip controls, preserves its curve and can reset from a compact layout', async ({
  page: p,
}, info) => {
  const { errors } = await fixture(p)
  await btn(p, 'Warp and tune').click()
  await input(p, 'Stretched length', 120000)
  await input(p, 'Pitch shift', 3.5)
  await btn(p, 'Render stretch').click()
  await done(p)
  await btn(p, 'Audio clip').click()
  await expect(field(p, 'Pitch shift')).toHaveValue('3.5')
  await expect(field(p, pct)).toHaveValue('125')
  await btn(p, 'Warp and tune').click()
  await expect(field(p, 'Pitch shift')).toHaveValue('3.5')
  await btn(p, 'Add pitch at playhead').click()
  await btn(p, 'Render stretch').click()
  await done(p)
  await btn(p, 'Audio clip').click()
  await expect(btn(p, 'Edit pitch points')).toBeVisible()
  await input(p, pct, 150)
  await btn(p, 'Edit pitch points').click()
  await expect(btn(p, 'Remove pitch at 0')).toBeVisible()
  await btn(p, 'Audio clip').click()
  await p.setViewportSize({ width: 920, height: 740 })
  await expect(btn(p, 'Reset to original')).toBeInViewport()
  await p.screenshot({ path: info.outputPath('compact.png') })
  await p.setViewportSize({ width: 414, height: 840 })
  await btn(p, 'Reset to original').scrollIntoViewIfNeeded()
  await expect(btn(p, 'Reset to original')).toBeInViewport()
  const group = p.getByRole('group', { name: 'Time and pitch', exact: true })
  expect(await group.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await p.screenshot({ path: info.outputPath('mobile.png') })
  await btn(p, 'Reset to original').click()
  await done(p)
  await expect(field(p, pct)).toHaveValue('100')
  await expect(field(p, 'Pitch shift')).toHaveValue('0')
  expect(errors).toEqual([])
})

test('reset on a split clip restores the matching native interval and leaves its neighbor untouched', async ({
  page: p,
}) => {
  const { errors } = await fixture(p)
  await input(p, pct, 150)
  await p.locator('.position').click()
  const pos = field(p, 'Playhead frame')
  await pos.fill('48000')
  await pos.press('Tab')
  await btn(p, 'Close').click()
  await p.keyboard.press('s')
  await expect(p.locator('.clip')).toHaveCount(2)
  await p.locator('.clip').last().locator('.clip-title').click()
  await expect(field(p, pct)).toHaveValue('150')
  await btn(p, 'Reset to original').click()
  await done(p)
  await expect(field(p, 'Clip start')).toHaveValue('48000')
  await expect(field(p, 'Clip length')).toHaveValue('64000')
  await expect(field(p, 'Source offset')).toHaveValue('32000')
  await btn(p, 'Save portable project').click()
  const job = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const { project } = await unpackProject(new Blob([new Uint8Array(readFileSync(await (await job).path()))]))
  const [l, r] = head(project).song.tracks[0].clips
  expect(l).toMatchObject({
    start: 0,
    length: 48000,
    stretchSource: { length: 96000, renderedLength: 144000 },
  })
  expect(r).toMatchObject({ start: 48000, offset: 32000, length: 64000, speed: 1 })
  expect(r).not.toHaveProperty('stretchSource')
  expect(errors).toEqual([])
})
