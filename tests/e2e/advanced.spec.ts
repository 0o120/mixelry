import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { readMidi } from '../../src/smf'
import { watch } from './support'
import { signalFile, decodeDownload } from './signals'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const choice = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function input(page: Page, label: string, n: number) {
  const field = page.getByRole('spinbutton', { name: label, exact: true })
  await field.fill(String(n))
  await field.press('Enter')
}
async function start(page: Page, file = true) {
  const issues = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  if (file) {
    await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
    await expect(page.locator('.clip')).toHaveCount(1)
  }
  return issues
}
async function wave(page: Page, location: string) {
  await button(page, 'Export').click()
  await choice(page, 'Bit depth').selectOption('32')
  const wait = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  await (await wait).saveAs(location)
  await button(page, 'Done').click()
  return decodeDownload(location)
}
test('cue sends, reference switching, loudness match and rack bypass leave the exported program unchanged', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'webkit', 'No Web Audio on Windows WebKit')
  const issues = await start(page)
  await button(page, 'Effects · Pulse stereo').click()
  await choice(page, 'Add effect').selectOption('eq')
  await input(page, 'Gain value', -7)
  const before = await wave(page, info.outputPath('before.wav'))
  await page.getByText('Compare inserts', { exact: true }).click()
  await button(page, 'B · Bypassed').click()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await button(page, 'A · Current').click()
  await button(page, 'End audition').click()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await button(page, 'Close inspector').click()
  await button(page, 'Mixer').click()
  await button(page, 'Cue mix').click()
  await button(page, 'Create cue').click()
  await page.getByRole('checkbox', { name: 'Master', exact: true }).uncheck()
  await page.getByRole('checkbox', { name: 'Pulse stereo', exact: true }).check()
  await input(page, 'Cue send Pulse stereo value', -12)
  await page.getByLabel('Cue click').check()
  await button(page, 'Listen to cue').click()
  await button(page, 'Play cue source').click()
  await expect
    .poll(() =>
      page
        .locator('.cue-meter .meter')
        .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
    )
    .toBeGreaterThan(0.1)
  await button(page, 'Play cue source').click()
  await button(page, 'Done').click()
  await button(page, 'Cue · return to main').click()
  await button(page, 'Analysis').click()
  await button(page, 'Reference analysis').click()
  await choice(page, 'Reference source').selectOption({ label: 'Pulse stereo.flac' })
  await button(page, 'Add reference').click()
  await button(page, 'Match LUFS').click()
  await expect(page.locator('.compare-reference')).toContainText('matched B true peak')
  await button(page, 'Keep trim').click()
  await button(page, 'B · Reference').click()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await button(page, 'A minus B').click()
  await expect(button(page, 'A minus B')).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-reference.png' })
  await button(page, 'End audition').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  const after = await wave(page, info.outputPath('after.wav'))
  expect(after.frames).toBe(before.frames)
  expect(after.samples.every((v, i) => v === before.samples[i])).toBe(true)
  expect(issues).toEqual([])
})
test('MIDI source echo, channel and transpose produce editable linked and printed notes, reject cycles', async ({
  page,
}) => {
  const issues = await start(page, false)
  await button(page, 'Add instrument track').click()
  await button(page, 'Add note at cursor').click()
  await button(page, 'Add instrument track').click()
  await button(page, 'Open instrument').click()
  await page.getByText('Linked MIDI and generators').click()
  await choice(page, 'MIDI source').selectOption({ label: 'Prism 1' })
  await input(page, 'Route transpose', 7)
  await choice(page, 'Note generator').selectOption('echo')
  await input(page, 'Echo repeats', 2)
  await button(page, 'Close').click()
  const pending = page.waitForEvent('download')
  await button(page, 'Export MIDI').click()
  const parsed = readMidi(readFileSync(await (await pending).path()))
  const generated = parsed.tracks[1].clips[0]
  expect(generated.kind === 'midi' ? generated.notes.map((n) => [n.pitch, n.tick]) : []).toEqual([
    [67, 0],
    [67, 240],
    [67, 480],
  ])
  await page.locator('.clip').first().dblclick()
  await button(page, 'Open instrument').click()
  await page.getByText('Linked MIDI and generators').click()
  await choice(page, 'MIDI source').selectOption({ label: 'Prism 2' })
  await expect(page.getByRole('dialog')).toContainText('Cannot route this instrument back into its source')
  await expect(choice(page, 'MIDI source')).toHaveValue('')
  await button(page, 'Close').click()
  await button(page, 'Dismiss').click()
  await page.locator('.clip').last().dblclick()
  await button(page, 'Open instrument').click()
  await button(page, 'Print linked MIDI').click()
  await expect(page.locator('.roll-grid .note')).toHaveCount(3)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(3)
  expect(issues).toEqual([])
})
test('user templates, meter changes and a bounded one-shot selection play without changing loop mode', async ({
  page,
  browserName,
}) => {
  const errors = await start(page)
  await button(page, 'Track options · Pulse stereo').click()
  await page.getByRole('menuitem', { name: 'Track settings' }).click()
  await page.getByLabel('Folder', { exact: true }).fill('Guide')
  await page.getByLabel('Track notes').fill('Local notes')
  await page.getByText('Reusable track setup').click()
  await button(page, 'Save track template').click()
  await button(page, 'Done').click()
  await page.locator('.position').click()
  await input(page, 'At tick', 1920)
  await input(page, 'Tempo point BPM', 90)
  await button(page, 'Set tempo point').click()
  await page.getByLabel('Ramp to next').check()
  await input(page, 'Beats per measure', 7)
  await page.getByLabel('Beat unit').selectOption('8')
  await button(page, 'Set meter').click()
  await input(page, 'Selection start', 1234)
  await input(page, 'Selection end', 22222)
  await button(page, 'Loop selection').click()
  if (browserName !== 'webkit') {
    await button(page, 'Play range').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
    await expect(page.locator('#clock')).toHaveText('00:00.462')
    await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  } else await button(page, 'Close').click()
  await button(page, 'Project menu').click()
  await button(page, 'New project').click()
  await button(page, 'Save template from current project').click()
  await page.getByLabel('New project name').fill('A studio')
  await button(page, 'Create project').click()
  await expect(page.getByLabel('Project name', { exact: true })).toHaveValue('A studio')
  await expect(page.locator('.clip')).toHaveCount(0)
  await expect(page.locator('.track-head')).toHaveCount(1)
  await button(page, 'Track options · Pulse stereo').click()
  await page.getByRole('menuitem', { name: 'Track settings' }).click()
  await page.getByText('Reusable track setup').click()
  await button(page, 'Add Pulse stereo template').click()
  await expect(page.locator('.track-head')).toHaveCount(2)
  expect(errors).toEqual([])
})
