import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { TempoMap } from '../../src/engine/time'
import { Renderer } from '../../src/engine/render'
import { pack, unpack } from '../../src/storage/archive'
import { conditionalSceneFixture } from '../scene-fixtures'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const select = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function number(page: Page, name: string, value: number) {
  const field = page.getByRole('spinbutton', { name, exact: true })
  await field.fill(String(value))
  await field.press('Enter')
}
async function setup(page: Page, clear = false) {
  const errors = watch(page)
  const f = await conditionalSceneFixture()
  if (clear) for (const c of f.verse.cells) delete c.followRule
  const file = await pack(f.project, new Map([[f.asset.id, f.blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Conditional.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Performance').click()
  await page.getByTitle('Select Verse · Left', { exact: true }).click()
  return { f, errors }
}
async function copy(page: Page) {
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Save portable project').click()
  const done = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const path = await (await done).path()
  return (await unpack(new Blob([new Uint8Array(readFileSync(path))]))).project
}
test('target and weighted choices can be copied to aligned scene slots and restored from project history', async ({
  page,
}, info) => {
  const { f, errors } = await setup(page, true)
  await select(page, 'Follow action').selectOption('target')
  await select(page, 'Target scene').selectOption({ label: 'Break' })
  await select(page, 'Follow action').selectOption('weighted')
  await select(page, 'Action B').selectOption({ label: 'Verse' })
  await number(page, 'Chance of A', 0)
  await number(page, 'Cell cycles', 4)
  await btn(page, 'Copy follow to scene').click()
  await page.getByTitle('Select Verse · Right', { exact: true }).click()
  await expect(select(page, 'Follow action')).toHaveValue('weighted')
  await expect(select(page, 'Action A')).toHaveValue('to:' + f.breakdown.id)
  await expect(page.getByRole('spinbutton', { name: 'Chance of A' })).toHaveValue('0')
  await accessibleMedia(page, info, '.follow-editor')
  await page.screenshot({ path: info.outputPath('rules.png') })
  const result = await copy(page)
  const cells = head(result).song.liveSets![0].scenes[0].cells
  expect(cells.every((c) => c.followRule?.weight === 0 && c.cycles === 4)).toBeTruthy()
  expect(cells[1].followRule).toEqual(cells[0].followRule)
  expect(errors).toEqual([])
})
test('a manual follow override wins at the exact ramp beat and both captured tracks replay it after reload', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This host lacks a live worklet in WebKit.')
  const { f, errors } = await setup(page)
  const map = new TempoMap(f.song.tempo),
    at = map.tickToFrame(15360),
    end = map.tickToFrame(19200)
  await btn(page, 'Capture launches').click()
  await btn(page, 'Launch Verse').click()
  const banner = page.locator('.follow-pending [role=status]')
  await expect(banner).toContainText('A → Fill')
  await expect(banner).toContainText(at + ' fr')
  await select(page, 'Override follow destination').selectOption({ label: 'Break' })
  await btn(page, 'Override follow').click()
  await expect(btn(page, 'Cancel launch')).toBeVisible()
  await expect(page.locator('.follow-pending')).toContainText('Manual launch queued')
  await page.screenshot({ path: info.outputPath('pending.png') })
  await expect(btn(page, 'Launch Break · Left')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(page, 'Launch Break · Right')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(page, 'Launch Fill · Left')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
  await btn(page, 'Stop').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  const project = await copy(page)
  const song = head(project).song
  expect(head(project).label).toBe('Capture performance')
  const left = new Float32Array(end + 128),
    right = left.slice()
  new Renderer(song, f.sources).render(left, right)
  for (const [i, t] of song.tracks.entries()) {
    expect(t.clips.map((c) => c.start)).toEqual([0, 3840, 7680, 11520, 15360].map((t) => map.tickToFrame(t)))
    expect(t.clips.at(-1)?.name).toBe('Break probe')
    const data = i ? right : left
    expect(data[at - 1]).toBe(0.125)
    expect(data[at]).toBe(0.375)
    expect(data[end - 1]).toBe(0.375)
    expect(data[end]).toBe(0)
  }
  expect(errors).toEqual([])
})
test('removing a destination stops the chain and transport stop cancels pending work', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'This host lacks a live worklet in WebKit.')
  const { errors } = await setup(page)
  await btn(page, 'Launch Verse').click()
  await expect(page.locator('.follow-pending')).toContainText('A → Fill')
  await page.getByTitle('Select Fill · Left', { exact: true }).click()
  await btn(page, 'Remove scene').click()
  await btn(page, 'Remove this scene').click()
  await expect(page.locator('.follow-pending')).toContainText('Missing target')
  await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
  await btn(page, 'Stop').click()
  await expect(page.locator('.follow-pending')).toHaveCount(0)
  await btn(page, 'Launch Verse').click()
  await expect(page.locator('.live-slot.sounding')).toHaveCount(2)
  await btn(page, 'Override follow').click()
  await expect(btn(page, 'Cancel launch')).toBeVisible()
  await btn(page, 'Stop').click()
  await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
  await expect(btn(page, 'Cancel launch')).toHaveCount(0)
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  expect(errors).toEqual([])
})
for (const retry of [true, false])
  test(
    (retry ? 'undo and retry' : 'confirmed discard') +
      ' after a destination becomes locked preserves the other track',
    async ({ page, browserName }) => {
      test.skip(browserName === 'webkit', 'This host lacks a live worklet in WebKit.')
      const { errors } = await setup(page)
      await btn(page, 'Capture launches').click()
      await btn(page, 'Launch Verse').click()
      await expect(page.locator('.live-slot.sounding')).toHaveCount(2)
      await page.keyboard.press('Control+k')
      await page.getByLabel('Search commands').fill('Lock track')
      await page.getByLabel('Search commands').press('Enter')
      await expect(page.locator('.live-row')).toHaveCount(1)
      await btn(page, 'Stop').click()
      await expect(btn(page, 'Retry capture')).toBeVisible()
      await expect(page.locator('.clip')).toHaveCount(0)
      await btn(page, 'Discard capture').click()
      await btn(page, 'Keep capture').click()
      await expect(btn(page, 'Retry capture')).toBeVisible()
      if (retry) {
        await btn(page, 'Undo').click()
        await expect(page.locator('.live-row')).toHaveCount(2)
        await btn(page, 'Retry capture').click()
        await expect(page.locator('.clip').first()).toBeVisible()
      } else {
        await btn(page, 'Discard capture').click()
        await btn(page, 'Discard unsaved capture').click()
        await expect(page.locator('.clip')).toHaveCount(0)
      }
      await expect(btn(page, 'Retry capture')).toHaveCount(0)
      const project = await copy(page)
      expect(
        head(project).song.tracks.every((t) => (retry ? t.clips.length > 0 : t.clips.length === 0)),
      ).toBeTruthy()
      expect(errors).toEqual([])
    },
  )
