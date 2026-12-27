import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { decodeDownload, wave } from './signals'
import AxeBuilder from '@axe-core/playwright'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const edit = async (p: Page, label: string, value: number) => {
  const n = p.getByRole('spinbutton', { name: label, exact: true })
  await n.fill(String(value))
  await n.press('Enter')
}
test('four-band tone editor, live pre-fader peak, reversible gestures and locked settings survive render', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const buffer = wave(48000, 3)
  for (let i = 0; i < 144000; i++) {
    const x = Math.round(4096 * Math.sin((i * 2 * Math.PI * 1125) / 48000))
    buffer.writeInt16LE(x, 44 + 4 * i)
    buffer.writeInt16LE(-x, 46 + 4 * i)
  }
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles({ name: 'Meter.wav', mimeType: 'audio/wav', buffer })
  await btn(page, 'Effects · Meter').click()
  await btn(page, 'Channel EQ').click()
  await btn(page, 'Add four flat bands').click()
  const dots = page.locator('.band-dot')
  await expect(dots).toHaveCount(4)
  const first = dots.first()
  const rect = (await first.boundingBox())!
  await page.mouse.move(rect.x + 10, rect.y + 10)
  await page.mouse.down()
  await page.mouse.move(rect.x + 60, rect.y - 10, { steps: 4 })
  await page.mouse.up()
  await expect(first).not.toHaveAccessibleName(/90 Hz/)
  await btn(page, 'Undo EQ edit').click()
  await expect(first).toHaveAccessibleName(/90 Hz/)
  await edit(page, 'Band Frequency value', 1125)
  await edit(page, 'Band Gain value', 6)
  await edit(page, 'Band Q value', 1.2)
  await btn(page, 'Add Low shelf band').click()
  await btn(page, 'Add High shelf band').click()
  await expect(dots).toHaveCount(6)
  await btn(page, 'Add Notch band').click()
  await expect(dots).toHaveCount(7)
  await btn(page, 'Remove EQ band').click()
  await expect(dots).toHaveCount(6)
  await first.click()
  await btn(page, 'Lock EQ band').click()
  await expect(page.getByRole('spinbutton', { name: 'Band Gain value' })).toBeDisabled()
  if (browserName !== 'webkit') {
    await btn(page, 'Play EQ preview').click()
    const peak = page.locator('.channel-signal')
    await expect(peak).toContainText('1125 Hz')
    await expect(peak).toContainText(/-12\.1 dBFS/)
    await page.screenshot({ path: 'artifacts/' + info.project.name + '-equalizer.png' })
    await btn(page, 'Play EQ preview').click()
  }
  if (info.project.name === 'chrome') {
    const result = await new AxeBuilder({ page })
      .include('.eq-editor')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  await btn(page, 'Close').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Effects · Meter').click()
  await btn(page, 'Channel EQ').click()
  await first.click()
  await expect(btn(page, 'Lock EQ band')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('spinbutton', { name: 'Band Frequency value' })).toHaveValue('1125')
  await btn(page, 'Close').click()
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const file = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const dest = info.outputPath('tone.wav')
  await (await file).saveAs(dest)
  const extended = decodeDownload(dest)
  // Five 20 ms minimum tails, plus the 110 Hz unity shelf. For this
  // conjugate pole pair log(r) = -atanh(sin(w)/(2 Q)). Allow 120 dB
  // amplitude decay, independently of the engine coefficient generator.
  const decay = Math.ceil(
    (6 * Math.log(10)) / Math.atanh(Math.sin((2 * Math.PI * 110) / 48000) / (2 * 0.707)),
  )
  expect(decay).toBe(1357)
  expect(extended.frames).toBe(144000 + 5 * 960 + decay)
  expect(extended.samples.subarray(288000, 288128).some((v) => Math.abs(v) > 1e-5)).toBeTruthy()
  expect(extended.samples.subarray(-1024).every((v) => Math.abs(v) < 1e-7)).toBeTruthy()
  await btn(page, 'Done').click()
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  await page.getByLabel('Include effect tails').uncheck()
  const trimmed = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const exact = info.outputPath('tone-trim.wav')
  await (await trimmed).saveAs(exact)
  const { samples, frames } = decodeDownload(exact)
  expect(samples.every((v, i) => v === extended.samples[i])).toBeTruthy()
  let power = 0,
    peakSum = 0
  for (let i = 48000; i < 96000; i++) {
    power += samples[i * 2] ** 2
    peakSum = Math.max(peakSum, Math.abs(samples[i * 2] + samples[i * 2 + 1]))
  }
  expect(frames).toBe(144000)
  expect(Math.abs(20 * Math.log10(Math.sqrt((2 * power) / 48000) / 0.125) - 6)).toBeLessThan(0.001)
  expect(peakSum).toBeLessThan(1e-7)
  expect(errors).toEqual([])
})
