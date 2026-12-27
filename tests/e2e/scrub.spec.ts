import { test, expect, type Page } from '@playwright/test'
import { signalFile } from './signals'
import { watch } from './support'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const state = (p: Page) => p.locator('#transport-state')
async function load(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Drift check.wav'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Fit song').click()
  return errors
}
async function position(page: Page) {
  await page.locator('.position').click()
  const frame = Number(await page.getByLabel('Playhead frame', { exact: true }).inputValue())
  await btn(page, 'Close').click()
  return frame
}
test('signed navigation meters actual preview and preserves pre-drag cursor on escape', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No AudioContext on this Windows WebKit build.')
  const errors = await load(page)
  await page.keyboard.press('k')
  await expect(state(page)).toHaveText('Jogging')
  const level = () =>
    page
      .locator('.audible-status .meter')
      .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a')))
  await expect.poll(level).toBeGreaterThan(0.12)
  await expect(state(page)).toHaveText('Stopped')
  expect(await position(page)).toBe(48000)
  await page.keyboard.press('Shift+j')
  await expect(page.locator('#clock')).toHaveText('00:00.900')
  expect(await position(page)).toBe(43200)
  await btn(page, 'Scrub audio').click()
  const ruler = page.getByRole('slider', { name: 'Timeline ruler' })
  const r = (await ruler.boundingBox())!,
    y = r.y + 20
  await page.mouse.move(r.x + r.width * 0.8, y)
  await page.mouse.down()
  await expect(state(page)).toHaveText('Scrubbing')
  let peak = 0
  for (let i = 0; i < 12; i++) {
    await page.mouse.move(r.x + r.width * (0.8 - (i + 1) * 0.025), y)
    await page.waitForTimeout(16)
    peak = Math.max(peak, await level())
  }
  expect(peak).toBeGreaterThan(0.1)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-scrub.png' })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(state(page)).toHaveText('Stopped')
  expect(await position(page)).toBe(43200)
  await btn(page, 'Scrub audio').click()
  await page.keyboard.down('Alt')
  await page.mouse.move(r.x + 60, y)
  await page.mouse.down()
  await page.mouse.move(r.x + 180, y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect(state(page)).toHaveText('Stopped')
  const after = await position(page)
  expect(after).toBeGreaterThan(36000)
  expect(after).toBeLessThan(52000)
  expect(after % 6000).not.toBe(0)
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 192000 frames/)
  await page.keyboard.press('k')
  await expect(state(page)).toHaveText('Jogging')
  await page.keyboard.press('Escape')
  await expect(state(page)).toHaveText('Stopped')
  expect(await position(page)).toBe(after)
  expect(errors).toEqual([])
})

test('scrub during playback parks then returns the previous running mix, unavailable audio keeps silent navigation', async ({
  page,
  browserName,
}) => {
  const errors = await load(page)
  if (browserName === 'webkit') {
    await expect(btn(page, 'Scrub audio')).toHaveCount(0)
    await page.keyboard.press('k')
    await expect(page.locator('#clock')).toHaveText('00:01.000')
  } else {
    await btn(page, 'Play').click()
    await expect(state(page)).toHaveText('Playing')
    await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:00\.[1-9]/)
    const r = (await page.locator('.ruler').boundingBox())!
    await page.keyboard.down('Alt')
    await page.mouse.move(r.x + 0.65 * r.width, r.y + 18)
    await page.mouse.down()
    await expect(state(page)).toHaveText('Scrubbing')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.keyboard.up('Alt')
    await expect(state(page)).toHaveText('Playing')
    await btn(page, 'Stop').click()
    expect(await position(page)).toBeLessThan(110000)
  }
  expect(errors).toEqual([])
})
