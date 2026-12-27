import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { waveHeader } from '../../src/media/pcm'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
function calibration() {
  const rate = 48000,
    frames = rate * 7
  const header = waveHeader({ rate, frames, channels: 2, bits: 32 })
  const bytes = Buffer.alloc(frames * 8)
  for (let i = 0; i < frames; i++) {
    const amplitude = i < 2.5 * rate ? 1.125 : 0.125
    const v = Math.sin((2 * Math.PI * 1000 * i) / rate) * amplitude
    bytes.writeFloatLE(v, i * 8)
    bytes.writeFloatLE(-v, i * 8 + 4)
  }
  return { name: 'Calibration.wav', mimeType: 'audio/wav', buffer: Buffer.concat([header, bytes]) }
}
async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[aria-label="Choose audio or project files"]').setInputFiles(calibration())
  await expect(p.locator('.clip')).toHaveCount(1)
  return errors
}
test('live loudness reset excludes the earlier overload, full calibration remains separate from audition', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'Windows WebKit offers offline measurement only.')
  const errors = await start(page)
  await button(page, 'Analysis').click()
  await button(page, 'Master analysis').click()
  await button(page, 'Play').click()
  const reading = (key: string) => page.locator('.live-levels span').filter({ hasText: key }).locator('b')
  await expect(reading('True peak')).toHaveText(/1\.0 dBTP/)
  await expect(reading('Integrated')).toHaveText(/\d/)
  await expect(page.locator('.master-meter .meter')).toHaveAttribute('aria-pressed', 'true')
  await expect(reading('Above unity')).not.toHaveText('0')
  await button(page, 'Stop').click()
  await button(page, 'Reset live loudness').click()
  await expect(reading('Integrated')).toHaveText('—')
  await expect(reading('True peak')).toHaveText('— dBTP')
  await page.locator('.master-meter .meter').click()
  await expect(page.locator('.master-meter .meter')).toHaveAttribute('aria-pressed', 'false')
  await page.locator('.position').click()
  const frame = page.getByLabel('Playhead frame')
  await frame.fill('144000')
  await frame.press('Enter')
  await button(page, 'Close').click()
  await button(page, 'Play').click()
  await expect(reading('True peak')).toHaveText(/-18\.1 dBTP/)
  await expect(reading('RMS')).toHaveText(/-21\.1 dBFS/)
  await button(page, 'Reset live loudness').click()
  await expect(reading('Momentary')).toHaveText(/-\d/)
  await expect(reading('Above unity')).toHaveText('0')
  await expect(page.locator('.master-analysis output')).toContainText('Correlation -1.00')
  await expect(page.locator('.master-meter .meter')).toHaveAttribute('aria-pressed', 'false')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-live-loudness.png' })
  await button(page, 'Stop').click()
  await button(page, 'Measure full mix').click()
  await expect(page.locator('.readings')).toContainText('1.0 dBTP')
  await expect(reading('True peak')).toContainText('-18.1')
  expect(errors).toEqual([])
})
test('mixer peak hold and clip flags can be cleared while the pre/post meter is selected', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'This test checks the live master bus.')
  const errors = await start(page)
  await button(page, 'Mixer').click()
  const fader = page.getByLabel('Fader dB Calibration')
  await fader.fill('-12')
  await fader.press('Enter')
  await button(page, 'Play').click()
  const channel = page.locator('.console-channel:not(.master)')
  await expect(channel.locator('.peak')).toHaveText('-11.0')
  await expect(channel.locator('.meter')).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Post-fader meters').click()
  await expect(channel.locator('.peak')).toHaveText('1.0')
  await expect(channel.locator('.meter')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Stop').click()
  await button(page, 'Reset all peak holds').click()
  await expect(channel.locator('.peak')).toHaveText('−∞')
  await expect(channel.locator('.meter')).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Pre-fader meters').click()
  await expect(channel.locator('.peak')).toHaveText('−∞')
  expect(errors).toEqual([])
})
