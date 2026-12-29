import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { wave } from './signals'
import { accessibleMedia } from '../../scripts/media-a11y'

const rate = 48000
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true })

async function open(p: Page, buffer: Buffer) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await field(p, 'Choose audio or project files').setInputFiles({
    name: 'Calibration.wav',
    mimeType: 'audio/wav',
    buffer,
  })
  await expect(p.locator('.clip')).toHaveCount(1)
  await button(p, 'Analysis').click()
  await button(p, 'Beats analysis').click()
  await button(p, 'Detect beats').click()
  await expect(p.locator('.beat-results')).toBeVisible({ timeout: 20000 })
  return errors
}
test('stereo beat consensus, timing precision and manual channel override leave the project tempo alone', async ({
  page: p,
}, info) => {
  const frames = 48 * rate
  const data = wave(rate, 48)
  data.fill(0, 44)
  const bpm = 94.73,
    beat = (60 * rate) / bpm
  for (let i = 0; ; i++) {
    const at = Math.round(8640 + i * beat)
    if (at >= frames) break
    data.writeInt16LE(14000, 44 + 4 * (i ? at : at + 2100))
    data.writeInt16LE(24500, 46 + 4 * at)
    const other = Math.round(at + beat / 2)
    if (other < frames) {
      data.writeInt16LE(2350, 44 + 4 * other)
      data.writeInt16LE(24200, 46 + 4 * other)
    }
  }
  const errors = await open(p, data)
  const result = p.locator('.beat-results')
  await expect(result).toContainText('2/2 sections')
  await expect(result).toContainText('Steady')
  await expect(field(p, 'Suggested tempo')).toHaveValue(String(bpm))
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  expect(Math.abs(Number(await field(p, 'First beat').inputValue()) - 8640)).toBeLessThan(60)
  await p.screenshot({ path: info.outputPath('stereo.png') })
  await accessibleMedia(p, info, '.musical')
  await result.locator('button').filter({ hasText: '2×' }).click()
  await expect(field(p, 'Suggested tempo')).toHaveValue('189.46')
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  await field(p, 'Analysis channel').selectOption('1')
  await expect(result).toHaveCount(0)
  await button(p, 'Detect beats').click()
  await expect(field(p, 'Suggested tempo')).toHaveValue('189.46')
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  expect(errors).toEqual([])
})
test('uncertain tempo choices remain previews until explicitly selected and applied', async ({
  page: p,
}, info) => {
  const data = wave(rate, 12, 22, 1)
  data.fill(0, 44)
  let seed = 1907
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  for (let t = 0.18; t < 12; t += 0.6)
    data.writeInt16LE(Math.round(0.8 * 32768), 44 + Math.round(t * rate) * 2)
  for (let i = 0; i < 150; i++) {
    const j = Math.floor(random() * rate * 12)
    data.writeInt16LE(Math.round((0.45 + 0.5 * random()) * 32768), 44 + 2 * j)
  }
  const errors = await open(p, data)
  const result = p.locator('.beat-results')
  await expect(result).toContainText('Low confidence')
  await expect(field(p, 'Suggested tempo')).toHaveValue('120')
  await expect(result.locator('[aria-pressed=true]')).toHaveCount(0)
  await p.setViewportSize({ width: 910, height: 738 })
  await p.screenshot({ path: info.outputPath('review.png') })
  await accessibleMedia(p, info, '.musical')
  await result.getByRole('button').first().click()
  await expect(result).toContainText('Check by ear')
  expect(Math.abs(Number(await field(p, 'Suggested tempo').inputValue()) - 100)).toBeLessThan(0.1)
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  await button(p, 'Set project BPM').click()
  await expect(field(p, 'Tempo BPM')).toHaveValue(await field(p, 'Suggested tempo').inputValue())
  await p.keyboard.press('Control+z')
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  expect(errors).toEqual([])
})
test('a quiet source stays manual and a measured accelerando has variable grid spacing', async ({
  page: p,
}, info) => {
  const data = wave(rate, 12, 99, 1)
  data.fill(0, 44)
  for (let i = 0; i < 23; i++)
    data.writeInt16LE(i % 4 ? 18000 : 27000, 44 + 2 * (4100 + 24000 * i - 90 * i * i))
  const errors = await open(p, data)
  await expect(p.locator('.beat-results')).toContainText('Drift')
  await p.screenshot({ path: info.outputPath('drift.png') })
  const note = field(p, 'Beat number')
  await note.fill('18')
  await note.press('Enter')
  await expect(field(p, 'Beat anchor')).toHaveValue(String(4100 + 17 * 24000 - 90 * 17 * 17))
  const silent = wave(rate, 4, 132, 1)
  silent.fill(0, 44)
  await field(p, 'Choose audio or project files').setInputFiles({
    name: 'Silence.wav',
    mimeType: 'audio/wav',
    buffer: silent,
  })
  await expect(p.locator('.clip')).toHaveCount(2)
  await p.locator('.clip-title').last().click()
  await button(p, 'Detect beats').click()
  await expect(p.locator('.beat-results')).toContainText('No steady pulse')
  await expect(p.locator('.beat-results button')).toHaveCount(0)
  await expect(field(p, 'Suggested tempo')).toHaveValue('120')
  expect(errors).toEqual([])
})
