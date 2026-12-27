import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { signalFile } from './signals'
import { watch } from './support'
import { head } from '../../src/domain'
import { Envelope } from '../../src/engine/math'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const box = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function enter(p: Page, name: string, value: number | string) {
  const input = p.getByLabel(name, { exact: true })
  await input.fill(String(value))
  await input.press('Enter')
}
async function archive(p: Page) {
  await btn(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  validateProject(project)
  return project
}
async function start(p: Page, browserName: string, files = ['Drift check.wav']) {
  test.skip(
    browserName === 'webkit',
    'The Windows WebKit build has no Web Audio context for the writing clock.',
  )
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[aria-label="Choose audio or project files"]').setInputFiles(files.map(signalFile))
  await expect(p.locator('.clip')).toHaveCount(files.length)
  return errors
}
test('clip punch writes just one time selection and retains off/read state through local save', async ({
  page,
  browserName,
}) => {
  const errors = await start(page, browserName)
  await page.locator('.position').click()
  await enter(page, 'Selection start', 24001)
  await enter(page, 'Selection end', 53001)
  await btn(page, 'Close').click()
  await btn(page, 'Automation').click()
  await box(page, 'Automation parameter').selectOption('clipGain')
  await box(page, 'Automation mode').selectOption('write')
  await page.getByLabel('Write only inside time selection').check()
  await page.getByRole('slider', { name: 'Write value' }).press('Home')
  await btn(page, 'Play').click()
  await expect(box(page, 'Automation mode')).toHaveValue('read')
  await btn(page, 'Stop').click()
  const p = await archive(page)
  const track = head(p).song.tracks[0],
    curve = track.clips[0].automation![0]
  expect(track.automation).toHaveLength(0)
  expect(curve.param).toBe('gainDb')
  const env = new Envelope(curve.points)
  for (const frame of [0, 24000, 53001, 70000]) expect(env.at(frame)).toBe(0)
  for (const frame of [24001, 30000, 53000]) expect(env.at(frame)).toBe(-60)
  await box(page, 'Automation mode').selectOption('off')
  await expect(btn(page, 'Read automation')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Automation').click()
  await box(page, 'Automation parameter').selectOption('clipGain')
  await expect(box(page, 'Automation mode')).toHaveValue('off')
  await box(page, 'Automation mode').selectOption('read')
  await expect(btn(page, 'Read automation')).toHaveAttribute('aria-pressed', 'true')
  expect(head(await archive(page)).song.tracks[0].clips[0].automation![0].points).toEqual(curve.points)
  expect(errors).toEqual([])
})
test('latch stops at the first loop boundary without overwriting the next pass', async ({
  page,
  browserName,
}) => {
  const errors = await start(page, browserName)
  await page.locator('.position').click()
  await enter(page, 'Loop end', 48000)
  await enter(page, 'Playhead frame', 8000)
  await btn(page, 'Close').click()
  await btn(page, 'Loop').click()
  await btn(page, 'Automation · Drift check').click()
  await box(page, 'Automation mode').selectOption('latch')
  await btn(page, 'Play').click()
  const slider = page.getByRole('slider', { name: 'Write value' })
  await slider.press('Home')
  await expect(box(page, 'Automation mode')).toHaveValue('read')
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await btn(page, 'Stop').click()
  const source = await archive(page)
  const curve = head(source).song.tracks[0].automation[0]
  const env = new Envelope(curve.points)
  expect(env.at(47999)).toBe(-60)
  expect(env.at(48000)).toBe(0)
  expect(env.at(0)).toBe(0)
  expect(source.revisions.filter((r) => r.label.includes('latch'))).toHaveLength(1)
  expect(errors).toEqual([])
})
test('one trim gesture changes two independent group envelopes relative to their own bases', async ({
  page,
  browserName,
}) => {
  const errors = await start(page, browserName, ['Drift check.wav', 'Pulse stereo.flac'])
  for (const name of ['Drift check', 'Pulse stereo']) {
    await btn(page, 'Track options · ' + name).click()
    await page.getByRole('menuitem', { name: 'Track settings' }).click()
    await enter(page, 'Edit group', 'Pair')
    await btn(page, 'Done').click()
  }
  await btn(page, 'Effects · Pulse stereo').click()
  await enter(page, 'Gain Pulse stereo value', -8)
  await btn(page, 'Close inspector').click()
  await btn(page, 'Automation · Drift check').click()
  await box(page, 'Automation mode').selectOption('trim')
  await page.getByLabel('Trim entire edit group').check()
  await btn(page, 'Play').click()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  const slider = page.getByRole('slider', { name: 'Write value' })
  const r = (await slider.boundingBox())!
  await page.mouse.move(r.x + r.width * 0.36, r.y + r.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.5, { steps: 10 })
  await page.mouse.up()
  await btn(page, 'Stop').click()
  const p = await archive(page)
  const [a, b] = head(p).song.tracks.map((t) => t.automation[0].points)
  const first = new Envelope(a),
    second = new Envelope(b)
  expect(a.some((x) => x.value < -5)).toBeTruthy()
  for (const { frame } of a) expect(first.at(frame) - second.at(frame)).toBeCloseTo(8, 5)
  await btn(page, 'Undo').click()
  expect(head(await archive(page)).song.tracks.every((t) => !t.automation.length)).toBeTruthy()
  expect(errors).toEqual([])
})
