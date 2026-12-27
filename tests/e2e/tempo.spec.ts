import { expect, test, type Page } from '@playwright/test'
import { signalFile } from './signals'
import { watch } from './support'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { validateProject } from '../../src/storage/validate'
import AxeBuilder from '@axe-core/playwright'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const fill = async (page: Page, name: string, value: number) => {
  const input = page.getByRole('spinbutton', { name, exact: true })
  await input.fill(String(value))
  await input.press('Enter')
}
async function save(page: Page) {
  await btn(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  validateProject(project)
  return project
}
test('tempo lane inverts ramp drags and restores the exact map on Escape, Undo and reload', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles(signalFile('Drift check.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Tempo and regions lane').click()
  const graph = page.locator('.tempo-plot')
  await expect(graph.locator('svg')).toBeVisible()
  const dimensions = await graph.evaluate((el) => {
    const svg = el.querySelector('svg')!
    return [
      el.clientWidth,
      el.clientHeight,
      svg.getBoundingClientRect().width,
      svg.getBoundingClientRect().height,
    ]
  })
  expect(dimensions.slice(2)).toEqual(dimensions.slice(0, 2))
  await graph.dblclick({ position: { x: 260, y: 57 } })
  await expect(page.locator('.tempo-node')).toHaveCount(2)
  await fill(page, 'Selected tempo BPM', 85)
  await fill(page, 'Selected tempo tick', 3840)
  const one = page.getByRole('button', { name: /^Tempo point 1 · [\d.]+ BPM$/ }),
    two = page.getByRole('button', { name: /^Tempo point 2 · [\d.]+ BPM$/ })
  await one.click()
  await btn(page, 'Ramp tempo to next point').click()
  const first = await save(page)
  expect(head(first).song.tempo).toEqual([
    { tick: 0, bpm: 120, ramp: true },
    { tick: 3840, bpm: 85 },
  ])
  await two.click()
  const spot = (await two.boundingBox())!
  const drag = async (cancel: boolean) => {
    await page.mouse.move(spot.x + 10, spot.y + 10)
    await page.mouse.down()
    await page.mouse.move(spot.x + 103, spot.y - 5, { steps: 9 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await drag(true)
  await expect(page.getByLabel('Selected tempo BPM')).toHaveValue('85')
  await expect(page.getByLabel('Selected tempo tick')).toHaveValue('3840')
  await drag(false)
  const changed = await save(page)
  expect(head(changed).parent).toBe(first.head)
  expect(head(changed).song.tempo[1].tick).toBeGreaterThan(3840)
  expect(head(changed).song.tempo[1].bpm).toBeGreaterThan(85)
  await btn(page, 'Undo').click()
  await expect(page.getByLabel('Selected tempo BPM')).toHaveValue('85')
  await btn(page, 'Redo').click()
  const next = Number(await page.getByLabel('Selected tempo BPM').inputValue())
  await two.focus()
  await two.press('ArrowDown')
  expect(Number(await page.getByLabel('Selected tempo BPM').inputValue())).toBeCloseTo(next - 1, 2)
  await btn(page, 'Undo').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(two).toBeVisible()
  expect(head(await save(page)).song.tempo).toEqual(head(changed).song.tempo)
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 192000 frames/)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-tempo-lane.png' })
  if (info.project.name === 'chrome') {
    const report = await new AxeBuilder({ page })
      .include('.tempo-view')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  if (browserName !== 'webkit') {
    await btn(page, 'Play').click()
    await expect.poll(async () => Number(await page.locator('#live-bpm').textContent())).toBeLessThan(119.5)
    await expect.poll(async () => Number(await page.locator('#live-bpm').textContent())).toBeGreaterThan(70)
    await btn(page, 'Stop').click()
  }
  expect(errors).toEqual([])
})
