import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { signalFile } from './signals'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { validateProject } from '../../src/storage/validate'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const combo = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function version(p: Page, label: string) {
  await btn(p, 'Versions').click()
  await p.getByLabel('Version name', { exact: true }).fill(label)
  await btn(p, 'Save version').click()
  await expect(p.locator('.revision.chosen')).toContainText(label + ' · current')
  await btn(p, 'Close').click()
}
async function project(p: Page) {
  await btn(p, 'Save portable project').click()
  const download = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await download).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  validateProject(project)
  return project
}
test('overlay, blind comparison, lane-only restore and a fork retain all the original parents', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Drift check.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Automation · Drift check').click()
  const graph = page.locator('.automation-graph')
  const rect = (await graph.boundingBox())!
  for (const x of [0.12, 0.42])
    await page.mouse.click(rect.x + rect.width * x, rect.y + rect.height * (0.4 + x))
  await expect(page.locator('.auto-point')).toHaveCount(2)
  await version(page, 'Reference state')
  await btn(page, 'Select all points').click()
  await btn(page, 'Delete automation points').click()
  await expect(page.locator('.auto-point')).toHaveCount(0)
  await combo(page, 'Automation parameter').selectOption('pan')
  await btn(page, 'Add point at playhead').click()
  await expect(page.locator('.auto-point')).toHaveCount(1)
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Mute Drift check').click()
  await version(page, 'Muted variation')
  await btn(page, 'Versions').click()
  const select = () =>
    page
      .locator('.revision')
      .filter({ has: page.getByText('Reference state', { exact: true }) })
      .click()
  await select()
  await page.getByText('Compare timelines', { exact: true }).click()
  await expect(page.getByRole('img', { name: /Drift check · 1 current, 1 saved clips/ })).toBeVisible()
  const frame = page.getByLabel('Compare from frame')
  await frame.fill('11111')
  await frame.press('Enter')
  await expect(page.getByRole('slider', { name: 'Comparison cursor' })).toHaveValue('11111')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-versions-map.png' })
  if (browserName !== 'webkit') {
    await btn(page, 'Blind comparison').click()
    await expect(btn(page, 'Listen X')).toHaveAttribute('aria-pressed', 'true')
    await expect(btn(page, 'Listen B · Saved')).toHaveCount(0)
    await btn(page, 'Play comparison').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await btn(page, 'Listen Y').click()
    await expect(btn(page, 'Listen Y')).toHaveAttribute('aria-pressed', 'true')
    await btn(page, 'Play comparison').click()
    await btn(page, 'Reveal blind comparison').click()
    await expect(page.getByRole('dialog').getByRole('status')).toContainText(
      /X was the (current mix|saved version)/,
    )
    await btn(page, 'End preview').click()
  }
  await page.getByText('Restore one part', { exact: true }).click()
  await combo(page, 'Restore scope').selectOption('lane')
  await combo(page, 'Saved automation lane').selectOption('gainDb')
  await btn(page, 'Restore part').click()
  await expect(btn(page, 'Mute Drift check')).toHaveAttribute('aria-pressed', 'true')
  const p = await project(page)
  const lanes = head(p).song.tracks[0].automation
  expect(lanes.find((t) => t.param === 'gainDb')?.points).toHaveLength(2)
  expect(lanes.find((t) => t.param === 'pan')?.points).toHaveLength(1)
  const oldTip = p.head
  const base = p.revisions.find((r) => r.snapshot === 'Reference state')!
  await btn(page, 'Versions').click()
  await select()
  await page.getByText('Branch from this version', { exact: true }).click()
  const name = page.getByLabel('New branch name')
  await name.fill('main')
  await expect(btn(page, 'Create branch from selected version')).toBeDisabled()
  await name.fill('First alternate')
  await btn(page, 'Create branch from selected version').click()
  await expect(btn(page, 'Mute Drift check')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  const copied = await project(page)
  expect(head(copied).branch).toBe('First alternate')
  expect(head(copied).parent).toBe(base.id)
  expect(head(copied).song).toEqual(base.song)
  expect(copied.revisions.find((r) => r.id === oldTip)).toEqual(head(p))
  expect(errors).toEqual([])
})
