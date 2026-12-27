import { test, expect } from '@playwright/test'
import { watch } from './support'
import { readFileSync } from 'node:fs'
import { readMidi } from '../../src/smf'
test('live typing on instrument records equal notes, sustains the mix and exports a timed SMF', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'AudioContext missing on Windows WebKit.')
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Add instrument track').click()
  await button('Typing piano').click()
  await button('Record MIDI').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  for (let i = 0; i < 2; i++) {
    await page.keyboard.down('a')
    await expect
      .poll(() =>
        page
          .locator('.master-meter .meter')
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
      )
      .toBeGreaterThan(0.2)
    await page.waitForTimeout(115)
    await page.keyboard.up('a')
    await page.waitForTimeout(100)
  }
  await button('Stop').click()
  await expect(page.locator('.roll-grid .note')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const pending = page.waitForEvent('download')
  await button('Export MIDI').click()
  const s = readMidi(readFileSync(await (await pending).path()))
  const c = s.tracks[0].clips[0]
  expect(c.kind).toBe('midi')
  if (c.kind === 'midi') {
    expect(c.notes).toHaveLength(2)
    expect(c.notes[0].duration).toBeGreaterThan(70)
    expect(c.notes[1].tick).toBeGreaterThan(c.notes[0].tick + c.notes[0].duration)
  }
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  expect(errors).toEqual([])
})
test('isolated browser with no MIDI API gives local fallback and keeps editing available', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined }))
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByRole('button', { name: 'Studio settings' }).click()
  await page.getByRole('button', { name: 'MIDI hardware' }).click()
  await expect(page.getByRole('dialog')).toContainText('Web MIDI is unavailable')
  await page.getByRole('button', { name: 'Close MIDI settings' }).click()
  await page.getByRole('button', { name: 'Add instrument track' }).click()
  await page.getByRole('button', { name: 'Add note at cursor' }).click()
  await expect(page.locator('.note')).toHaveCount(1)
  expect(errors).toEqual([])
})
